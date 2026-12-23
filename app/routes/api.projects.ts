/**
 * Create a project (SPEC §4.5.5). There is no list: the dashboard reads the projects folder on the user's
 * computer (§4.5.4d).
 *
 * A create says what the project is made from: template, platform, and whether it is an import. Its name and
 * first request are not sent: they stay in the project's folder on the user's computer (§4.5.4d).
 *
 * A create on a platform whose game is a build of a companion project (Unity Engine → Unity, Unreal Engine →
 * Unreal) is refused with `409 {code:'BRIDGE_REQUIRED', reason}` while the Desktop Client
 * Bridge cannot build it (validate-desktop-client-bridge T5, plan assumption 7) — the server half of the App
 * Builder's creation gate, so a bypassed client cannot create one. The gate itself lives in
 * `~/lib/.server/bridge/creation-gate`.
 *
 * An import (`origin: 'import'` with the import template — a project that brings its own files, e.g. a legacy
 * BabylonJS folder) is not a new project and is not gated; it is RECORDED as an import on the row
 * (`origin`, migration 0032). `PATCH /api/projects/:id` asks the same gate before it relabels a starter
 * project to a gated platform, so a ThreeJS project cannot be turned into a gated one around this create
 * (bridge-consent-import-gate T3). Projects that already exist are otherwise never checked.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { getProjectStore } from '~/lib/.server/projects/store';
import { toWireProject } from '~/lib/.server/projects/wire';
import { errorResponse } from '~/lib/.server/http';
import { getMonitor, FUNNEL_EVENTS } from '~/lib/.server/monitoring';
import { denyWithoutPositiveBalance } from '~/lib/.server/billing/project-account';
import { debitProjectCreate, quoteProjectCreate } from '~/lib/.server/billing/project-create-service';
import { createScopedLogger } from '~/utils/logger';
import { bridgePlatformRefusal, bridgeRequiredResponse } from '~/lib/.server/bridge/creation-gate';
import { getObjectStore } from '~/lib/.server/storage';
import { isTemplatePinningEnabled, starterNotLoadedMessage } from '~/lib/.server/templates/config';
import { configuredDefaultPlatform, isStarterStored } from '~/lib/.server/templates/registry';
import { isGamePlatformId, platformOrDefault } from '~/lib/registry/platforms';
import { IMPORT_ORIGIN, IMPORT_TEMPLATE_ID } from '~/lib/registry/import-origin';
import type { GamePlatformId } from '~/types/game-registry';

const logger = createScopedLogger('api.projects');

/**
 * Resolve the platform a create should record: the body's own choice, or the new-project default
 * (the `DEFAULT_GAME_PLATFORM` env property, else BabylonJS)
 * when it sent none — a create is always a new project, so it reads the default, never the legacy platform.
 *
 * @param value - The body's `platform` field, untrusted.
 * @param context - The Remix load context the env is read from.
 * @returns The platform id, or `null` when the body named a platform that does not exist.
 */
function resolveCreatePlatform(value: unknown, context: unknown): GamePlatformId | null {
  if (value === undefined || value === null) {
    return configuredDefaultPlatform(context);
  }

  return isGamePlatformId(value) ? value : null;
}

/**
 * Whether a create body is an import: it says `origin: 'import'` AND registers with the import template. The
 * flag alone is not enough — a starter create that merely claims to be an import is still gated.
 * @param body - The create body, untrusted.
 * @returns True for an import the creation gate does not cover.
 */
function isImportCreate(body: { templateId?: string; origin?: unknown }): boolean {
  return body.origin === IMPORT_ORIGIN && body.templateId === IMPORT_TEMPLATE_ID;
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    /*
     * Remix sends every non-GET method here, so an unguarded `DELETE /api/projects` would fall into
     * the CREATE branch, fail on the missing body, and surface as a 500 — an alarming way to say
     * "that endpoint doesn't exist". Deleting a project is done through `/api/projects/:id`.
     */
    if (request.method !== 'POST') {
      return json(
        { error: true, message: `Cannot ${request.method} /api/projects.`, statusCode: 405, isRetryable: false },
        { status: 405, headers: { Allow: 'POST' } },
      );
    }

    const user = await requireVerifiedUser(request, context);
    const body = await request.json<{ templateId?: string; platform?: unknown; origin?: unknown }>();

    /*
     * The platform is validated BEFORE the quote, like any other malformed input: an unknown value is
     * the client's mistake, and refusing it here leaves no row, no VM and no charge behind. Silently
     * coercing it to the default would build the user a BabylonJS game they did not ask for.
     */
    const platform = resolveCreatePlatform(body.platform, context);

    if (!platform) {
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
     * The creation gate's server half (T5): refused before the quote, like any other refusal, so it leaves
     * no row, no VM and no charge behind. An import is not a new project and skips it — and is recorded as
     * one below, so the PATCH that later sets its detected platform is not gated either.
     */
    const isImport = isImportCreate(body);
    const bridgeReason = isImport ? null : await bridgePlatformRefusal(platform, user.id, context);

    if (bridgeReason) {
      return bridgeRequiredResponse(bridgeReason);
    }

    /*
     * No platform downloads its starter by itself, so one nobody has stored cannot become a project. Refused
     * before the quote: finding out at the template fetch would be after the user had paid.
     */
    const platformRow = platformOrDefault(platform);

    if (
      !isImport &&
      isTemplatePinningEnabled(context) &&
      !(await isStarterStored(getObjectStore(context), platformRow.starter_repo))
    ) {
      return json(
        { error: true, message: starterNotLoadedMessage(platformRow), statusCode: 409, isRetryable: false },
        { status: 409 },
      );
    }

    /*
     * The flat New Project charge (§4.4a, migration 0015) — the one thing permitted to stop a creation.
     *
     * Only a project made from a platform template pays it (owner, 2026-12-12). An import brings its own
     * files, so it is never quoted or charged; it only needs the positive balance checked below.
     *
     * Creation runs NO generation now: it clones the pinned starter, installs it and serves it. The
     * owner's rule is "nothing else should be able to stop the project from getting created", and this
     * gate honours it by running FIRST — before the project row, before a VM, before a template fetch.
     * A refusal therefore leaves nothing half-made, which is categorically different from a mid-creation
     * failure. `project_create` is absent from `mayGoNegative` for the same reason: a debit taken before
     * the spend it pays for refuses rather than overdraws.
     *
     * Quote first, debit after `store.create`: the refusal must leave no row behind, and the debit's
     * audit note is the project id, which does not exist until the row does.
     */
    const quote = isImport ? null : await quoteProjectCreate({ userId: user.id, context });

    if (quote && !quote.ok) {
      return json(
        { error: true, message: quote.message, statusCode: 402, isRetryable: false, balance: quote.balance },
        { status: 402 },
      );
    }

    // Every door needs a balance above zero, whatever it costs — so a price of 0 does not open it to an empty account.
    const denied = await denyWithoutPositiveBalance({ userId: user.id, context });

    if (denied) {
      return denied;
    }

    const store = getProjectStore(context);

    const project = await store.create({
      /*
       * `userId` comes from the SESSION, never from the body. This is the line that makes ownership
       * mean anything: a client-supplied owner would let anyone create a project in someone else's
       * account and then legitimately "own" it.
       */
      userId: user.id,

      templateId: body.templateId || 'blank-canvas',
      platform,

      // Written only here, and only for a real import (`isImportCreate`): a starter project records none.
      ...(isImport ? { origin: IMPORT_ORIGIN } : {}),
    });

    /*
     * The debit. A throw here means a concurrent creation drained the balance between the quote and now
     * — `project_create` may not overdraw, so the ledger refuses. Undo the row rather than keep an
     * unpaid project: an unpaid project is worse than a refused one, because nothing downstream will
     * ever notice it, whereas the user can simply click New Project again.
     */
    let balance: number | undefined;

    try {
      balance = await debitProjectCreate({
        userId: user.id,
        projectId: project.id,
        charge: quote?.charge ?? 0,
        context,
      });
    } catch (error) {
      /*
       * The rollback is reported by its RESULT, never assumed. A `catch` that swallows the failure and
       * then logs "rolled back" leaves an unpaid project row behind under a line asserting the opposite
       * — the false-claim-in-a-log class this codebase keeps rediscovering.
       */
      const rolledBack = await store
        .delete(project.id)
        .then(() => true)
        .catch(() => false);

      logger[rolledBack ? 'warn' : 'error'](
        rolledBack
          ? `Project ${project.id} rolled back — the creation charge could not be taken: ${(error as Error)?.message}`
          : `UNPAID PROJECT ${project.id}: the creation charge failed AND the rollback failed. ${
              (error as Error)?.message
            }`,
      );

      return json(
        {
          error: true,
          message: 'Your credit balance changed while this project was being created. Please try again.',
          statusCode: 402,
          isRetryable: true,
        },
        { status: 402 },
      );
    }

    // Funnel: a new project exists (§5A). "First playable" and "share" come later in the same story.
    getMonitor(context).track(FUNNEL_EVENTS.PROJECT_CREATED, {
      userId: user.id,
      templateId: project.templateId,
    });

    /*
     * `balance` rides back so the client can show the charge immediately. Omitted (not zero) when nothing
     * was charged — zero is a real balance, and reporting it would wipe the displayed number for every
     * unmetered/BYOK/free-price creation.
     */
    return json({ project: toWireProject(project), ...(balance !== undefined ? { balance } : {}) }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
