/**
 * Template pin admin endpoints (SPEC §4.4 pin-and-cache).
 *
 *   GET  /api/admin/template[?platform=threejs] → the current pin + every snapshot available to roll back to
 *   GET  /api/admin/template?all=1             → the same, for every game platform (the admin panel's rows)
 *   POST /api/admin/template  promote          → fetch a ref, snapshot it, re-point the pin (the deliberate move)
 *   POST /api/admin/template  rollback         → re-point the pin at an existing snapshot (the undo)
 *
 * Each game platform's starter is pinned on its own: `platform` (default `babylonjs`) chooses the repo
 * from the platform table, so the admin can only ever promote one of the four starters, and a promoted
 * snapshot is validated against that platform's framework folder.
 *
 * This is the "deliberate admin action" half of §4.4. Promotion is the ONLY way a change to the starter
 * repo reaches new projects, and rollback is the way back when a promotion turns out badly.
 *
 * Admin-only (session `isAdmin`), matching the other §4.10 admin surfaces the settings tab drives —
 * including credit adjustment, which is a money path. An unauthenticated promote endpoint would let
 * anyone choose the code every new project starts from: a supply-chain hole, not merely an unmetered one.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { createScopedLogger } from '~/utils/logger';
import { requireAdmin } from '~/lib/.server/supabase/auth';
import { getObjectStore } from '~/lib/.server/storage';
import { errorResponse } from '~/lib/.server/http';
import { fetchTemplateFiles, resolveTemplateRef } from '~/lib/.server/templates/fetch';
import { validateTemplateFiles } from '~/lib/.server/templates/last-known-good';
import { getTemplateGitHubToken, isTemplatePinningEnabled } from '~/lib/.server/templates/config';
import { listSnapshots, loadSnapshot, readPin, saveSnapshot, writePin } from '~/lib/.server/templates/pin';
import { GAME_PLATFORMS, LEGACY_GAME_PLATFORM, findPlatform } from '~/lib/registry/platforms';
import type { GamePlatform } from '~/types/game-registry';

const logger = createScopedLogger('api.admin.template');

/** The object store the template route reads. */
type TemplateStore = ReturnType<typeof getObjectStore>;

/**
 * One platform's pin state: its starter repo, the current pin and every snapshot to roll back to.
 * @param platform - The platform row.
 * @param store - The object store.
 * @returns The panel row for that platform.
 */
async function describePlatformPin(platform: GamePlatform, store: TemplateStore) {
  const repo = platform.starter_repo;
  const [pin, snapshots] = await Promise.all([readPin(store, repo), listSnapshots(store, repo)]);

  return {
    platform: platform.id,
    label: platform.label,
    repo,
    pin,

    // Flagged so the UI can render "active" without re-deriving the rule.
    snapshots: snapshots.map((s) => ({ ...s, active: s.sha === pin?.sha })),
  };
}

/**
 * The platform a request names, defaulting to BabylonJS when it names none — an admin request without
 * a platform predates platforms and meant the AppTemplate (`LEGACY_GAME_PLATFORM`), whatever the
 * new-project default is.
 * @param platformId - The `platform` query or body value.
 * @returns The platform row, or null for a value that names no platform (the caller answers 400).
 */
function requestedPlatform(platformId: string | null | undefined): GamePlatform | null {
  return findPlatform(platformId || LEGACY_GAME_PLATFORM);
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const url = new URL(request.url);
    const store = getObjectStore(context);
    const shared = { pinningEnabled: isTemplatePinningEnabled(context), storage: store.backend };

    if (url.searchParams.get('all') === '1') {
      const platforms = await Promise.all(GAME_PLATFORMS.map((platform) => describePlatformPin(platform, store)));
      return json({ ...shared, platforms });
    }

    const platform = requestedPlatform(url.searchParams.get('platform'));

    if (!platform) {
      return json({ error: true, message: `Unknown game platform: ${url.searchParams.get('platform')}` }, 400);
    }

    return json({ ...shared, ...(await describePlatformPin(platform, store)) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const body = await request.json<{
      action: 'promote' | 'rollback';
      platform?: string;
      ref?: string;
      sha?: string;
    }>();
    const platform = requestedPlatform(body.platform);

    if (!platform) {
      return json({ error: true, message: `Unknown game platform: ${String(body.platform)}` }, 400);
    }

    return await handle(body, platform, getObjectStore(context), context);
  } catch (error) {
    return errorResponse(error);
  }
}

async function handle(
  body: { action: 'promote' | 'rollback'; ref?: string; sha?: string },
  platform: GamePlatform,
  store: TemplateStore,
  context: unknown,
): Promise<Response> {
  const repo = platform.starter_repo;

  try {
    if (body.action === 'promote') {
      const githubToken = getTemplateGitHubToken(context);

      /*
       * `ref` is optional: omitted promotes the default branch's HEAD; given, it promotes a tag, branch
       * or SHA by name. Either way it resolves to a concrete commit BEFORE anything is fetched — a
       * snapshot whose provenance is "whatever main was at some point" is not a pin.
       */
      const resolved = await resolveTemplateRef(repo, body.ref, githubToken);
      const files = await fetchTemplateFiles(repo, resolved.sha, { githubToken, context });

      /*
       * Validate BEFORE re-pointing the pin. Promoting an unmountable template would break every new
       * project — the exact failure the pin exists to prevent, delivered by the mechanism meant to
       * prevent it. The current pin stays untouched on a refusal.
       */
      const check = validateTemplateFiles(files, platform);

      if (!check.ok) {
        const current = await readPin(store, repo);
        logger.error(`Refused to promote ${repo}@${resolved.sha.slice(0, 8)}: ${check.reason}`);

        return json(
          {
            error: true,
            message: `Refused to promote: the template at ${resolved.ref} is unmountable (${check.reason}).`,
            pinUnchanged: current?.sha ?? null,
          },
          422,
        );
      }

      // Snapshots are immutable and SHA-addressed: re-promoting the same commit rewrites identical bytes.
      await saveSnapshot(store, repo, resolved.sha, files);

      const pin = {
        repo,
        sha: resolved.sha,
        ref: resolved.ref,
        pinnedAt: new Date().toISOString(),
        pinnedBy: 'promote' as const,
        fileCount: files.length,
      };
      await writePin(store, pin);

      logger.info(`Promoted ${repo} to ${resolved.sha.slice(0, 8)} (${resolved.ref}), ${files.length} files`);

      return json({ ok: true, pin });
    }

    if (body.action === 'rollback') {
      if (!body.sha) {
        return json({ error: true, message: 'sha is required to roll back' }, 400);
      }

      /*
       * Roll back only to bytes we still HAVE. Pointing the pin at a snapshot that is not in the store
       * would leave every new project falling through to a live fetch — silently undoing the pin at the
       * exact moment someone is using it to escape a bad live template.
       */
      const files = await loadSnapshot(store, repo, body.sha);

      if (!files) {
        return json({ error: true, message: `No snapshot for ${repo}@${body.sha}` }, 404);
      }

      const pin = {
        repo,
        sha: body.sha,
        ref: `rollback:${body.sha.slice(0, 8)}`,
        pinnedAt: new Date().toISOString(),
        pinnedBy: 'rollback' as const,
        fileCount: files.length,
      };
      await writePin(store, pin);

      logger.warn(`Rolled ${repo} back to ${body.sha.slice(0, 8)} (${files.length} files)`);

      return json({ ok: true, pin });
    }

    return json({ error: true, message: `Unknown action: ${String(body.action)}` }, 400);
  } catch (error) {
    logger.error(`Template ${body.action} failed: ${(error as Error).message}`);

    // The pin is untouched on any failure — that is the guarantee, not a consolation.
    const current = await readPin(store, repo).catch(() => null);

    return json({ error: true, message: (error as Error).message, pinUnchanged: current?.sha ?? null }, 500);
  }
}
