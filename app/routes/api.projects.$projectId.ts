/**
 * One project — read, update its platform or build plan, delete (SPEC §4.5.3, §4.5.5). Its name is in its
 * folder on the user's computer (§4.5.4d), so there is nothing to rename here.
 *
 * Every method here goes through `requireOwnedProject`. That is not boilerplate: `projectId` comes
 * straight out of the URL, so it is a value the caller chooses.
 *
 * A PATCH that relabels a starter project to a platform the Desktop Client Bridge must build (Unity
 * Engine, Unreal Engine) asks the same creation gate as `POST /api/projects` and is refused with
 * `409 BRIDGE_REQUIRED` while the bridge cannot serve it — otherwise a ThreeJS create plus a relabel would
 * walk around the gate (bridge-consent-import-gate T3). An import row (`origin: 'import'`) sets the platform it
 * detected once its files land and is never checked.
 *
 * A PUT registers a project again whose record a local App Builder lost (`projects/restore.ts`). It is the one method
 * that runs before the ownership check, because there is no record to check; with accounts it is always a 404.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireUser } from '~/lib/.server/supabase/auth';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { getProjectStore } from '~/lib/.server/projects/store';
import { toWireProject } from '~/lib/.server/projects/wire';
import { purgeProject } from '~/lib/.server/projects/purge';
import { restoreLocalProject, type RestoreFacts } from '~/lib/.server/projects/restore';
import type { CreationHandoff, Project } from '~/lib/.server/projects/types';
import { mergeCreationPlan, parseCreationPlan } from '~/lib/agent/creation-plan';
import { errorResponse } from '~/lib/.server/http';
import { isGamePlatformId } from '~/lib/registry/platforms';
import { IMPORT_ORIGIN } from '~/lib/registry/import-origin';
import { bridgePlatformRefusal, bridgeRequiredResponse } from '~/lib/.server/bridge/creation-gate';
import type { GamePlatformId } from '~/types/game-registry';

/**
 * Validate a first-build record sent by the browser. `null` CLEARS it, which is how a first build ends;
 * anything that is not an object also clears, because a corrupt record is a project that should stop
 * offering to build itself. Only the plan and the blank-canvas choice are kept: any text is dropped.
 *
 * A malformed PLAN is dropped rather than clearing the record: clearing would strand a half-built project
 * with no way to resume.
 */
function parseCreationHandoff(value: unknown): CreationHandoff | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const { plan, blankCanvas } = value as { plan?: unknown; blankCanvas?: unknown };

  const parsedPlan = parseCreationPlan(plan);

  return {
    /*
     * Strictly `true`, never truthy: this decides whether the platform runs a two-turn front-end and
     * art build on the user's credits, and it arrives in a browser body. Anything else means "phase
     * it", which is the behaviour every project had before this flag existed.
     */
    ...(blankCanvas === true ? { blankCanvas: true } : {}),
    ...(parsedPlan ? { plan: parsedPlan } : {}),
  };
}

/**
 * Whether a PATCH's platform must pass the creation gate: it names a platform different from the row's, and
 * the row is not an import. The same platform changes nothing, and an import brings its own files, so neither
 * is a new gated project; ThreeJS and BabylonJS are passed through and answered by the gate itself without a bridge read.
 * @param project - The stored row.
 * @param requestedPlatform - The body's validated platform.
 * @returns True when `bridgePlatformRefusal` must be asked.
 */
function relabelNeedsGate(project: Project, requestedPlatform: GamePlatformId): boolean {
  return requestedPlatform !== project.platform && project.origin !== IMPORT_ORIGIN;
}

/**
 * Fold an incoming handoff onto the one already stored.
 *
 * 🔴 **The plan's `next` may only move FORWARD** (`mergeCreationPlan`). The PATCH is a full replace,
 * so without this a second tab, a stale bundle or an out-of-order retry could rewind the counter and
 * re-run a phase that already ran — paying for it twice and overwriting files that were correct. It
 * belongs HERE rather than in `parseCreationHandoff` because only the route can read the existing
 * row, and it is the ledger's `seq` lesson applied to a counter that decides what gets rebuilt: a
 * read-then-write check is a race, so the merge IS the write.
 *
 * An explicit clear (`null` → `undefined`) is honoured untouched. That is how a completed plan ends,
 * and a merge that resurrected it would make the handoff unclearable.
 */
function mergeCreationHandoff(
  existing: CreationHandoff | undefined,
  incoming: CreationHandoff | undefined,
): CreationHandoff | undefined {
  if (!incoming || !existing) {
    return incoming;
  }

  const plan = mergeCreationPlan(existing.plan, incoming.plan);

  return { ...incoming, ...(plan ? { plan } : {}) };
}

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  try {
    const user = await requireUser(request, context);
    const project = await requireOwnedProject(user, params.projectId!, context);

    return json({ project: toWireProject(project) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  try {
    const user = await requireUser(request, context);

    if (request.method === 'PUT') {
      const facts = ((await request.json().catch(() => null)) ?? {}) as RestoreFacts;
      const restored = await restoreLocalProject(user, params.projectId!, facts, context);

      return json({ project: toWireProject(restored) });
    }

    const project = await requireOwnedProject(user, params.projectId!, context);
    const store = getProjectStore(context);

    if (request.method === 'DELETE') {
      // One reaper for this route and for account deletion: two lists of the same deletes would diverge.
      await purgeProject(project, { userId: user.id, context });

      return json({ ok: true });
    }

    /*
     * The build record and the game platform. A name or a Git link in the body is ignored: both are kept in
     * the project's folder, and Git requests carry the link themselves (`/api/projects/:id/github`).
     */
    const body = await request.json<{ creationHandoff?: unknown; platform?: unknown }>();

    /*
     * The game platform, for a project whose platform is only known after it exists — an imported repo,
     * registered before its clone fetched a file. Validated against the platform table AFTER the
     * ownership check (a stranger's id is a 404 either way), and an unknown value is refused whole
     * rather than stored: every later step reads this field to decide what the project is.
     */
    if ('platform' in body && !isGamePlatformId(body.platform)) {
      return json(
        {
          error: true,
          message: `Unknown game platform: ${String(body.platform)}.`,
          statusCode: 400,
          isRetryable: false,
        },
        { status: 400 },
      );
    }

    /*
     * The creation gate's PATCH wall: refused before `store.update`, so a refusal changes nothing — not the
     * platform, and not a build record riding in the same body.
     */
    if (isGamePlatformId(body.platform) && relabelNeedsGate(project, body.platform)) {
      const bridgeReason = await bridgePlatformRefusal(body.platform, user.id, context);

      if (bridgeReason) {
        return bridgeRequiredResponse(bridgeReason);
      }
    }

    const updated = await store.update(project.id, {
      ...(isGamePlatformId(body.platform) ? { platform: body.platform } : {}),
      ...('creationHandoff' in body
        ? { creationHandoff: mergeCreationHandoff(project.creationHandoff, parseCreationHandoff(body.creationHandoff)) }
        : {}),
    });

    return json({ project: toWireProject(updated) });
  } catch (error) {
    return errorResponse(error);
  }
}
