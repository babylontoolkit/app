/**
 * Template mount endpoint (SPEC §4.4).
 *
 *   GET /api/github-template?repo=owner/repo&projectId=<id>[&fallback=1]  → TemplateFile[]
 *
 * The fetching itself lives in `templates/fetch.ts`; the decision of WHAT to serve lives in
 * `templates/pin.ts`. This route is the wiring between them, and its response header
 * (`X-Template-Source: pinned | live | last-known-good`) is how anyone answers "which bytes did this
 * project actually get".
 *
 * The default is now the PINNED snapshot, not live `main` (§4.4 pin-and-cache): a snapshot is fetched
 * once, stored under its commit SHA, and served from storage until an admin deliberately promotes a
 * newer one. Creation therefore has no runtime GitHub dependency, and a bad push to `main` cannot reach
 * users without someone choosing it.
 *
 * **Only the four game platform starters** (`game-registry.json` `platforms`): any other repo is a 400
 * before storage or GitHub is touched, and every snapshot is validated against ITS platform's
 * framework folder — a ThreeTemplate snapshot needs `src/three/`, never `src/babylon/`. Each repo
 * keeps its own pin, last-known-good copy and auto-pin, because every key below is repo-keyed.
 *
 * ⚠️ **Verified callers only** (SPEC §5, `spec/spend-holes.md`). `repo` is caller-chosen and the live
 * path spends on the PLATFORM GitHub token and writes up to three objects to our storage per request —
 * so anonymously it was an unbounded zipball-download + S3-write loop on the owner's bill. Its one
 * caller is project creation, which already requires an account.
 *
 * 🔴 **And only for a project that paid for it** (owner, 2026-12-12). The starters are private codewrx
 * repositories, so the caller names a project they own, created from this platform's template. An import or
 * a remix is free and gets no template; otherwise claiming to be an import would hand it out unpaid.
 */
import { json } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { isTemplateProject } from '~/lib/.server/billing/project-account';
import { getObjectStore } from '~/lib/.server/storage';
import { getTemplateGitHubToken, isTemplatePinningEnabled } from '~/lib/.server/templates/config';
import { fetchTemplateFiles, resolveTemplateRef } from '~/lib/.server/templates/fetch';
import { loadLastKnownGood, saveLastKnownGood, validateTemplateFiles } from '~/lib/.server/templates/last-known-good';
import { decideTemplateSource, loadSnapshot, readPin, saveSnapshot, writePin } from '~/lib/.server/templates/pin';
import { findPlatformByRepo, LEGACY_GAME_PLATFORM } from '~/lib/registry/platforms';

export async function loader({ request, context }: { request: Request; context: any }) {
  let user: Awaited<ReturnType<typeof requireVerifiedUser>>;

  try {
    user = await requireVerifiedUser(request, context);
  } catch (error) {
    return errorResponse(error);
  }

  const url = new URL(request.url);
  const requestedRepo = url.searchParams.get('repo');

  /**
   * `?fallback=1` — the client detected a broken mount and is asking for the last-known-good snapshot
   * instead. The server cannot see a runtime-broken WebContainer, so this is the only signal that bytes
   * which pass every structural check still do not work (SPEC §4.4).
   */
  const preferFallback = url.searchParams.get('fallback') === '1';

  if (!requestedRepo) {
    return json({ error: 'Repository name is required' }, { status: 400 });
  }

  const platform = findPlatformByRepo(requestedRepo);

  if (!platform) {
    return json({ error: `${requestedRepo} is not a game platform starter` }, { status: 400 });
  }

  const projectId = url.searchParams.get('projectId');

  if (!projectId) {
    return json({ error: 'A project is required to load its starter template' }, { status: 400 });
  }

  try {
    const project = await requireOwnedProject(user, projectId, context);

    if (!isTemplateProject(project) || (project.platform ?? LEGACY_GAME_PLATFORM) !== platform.id) {
      return json({ error: 'This project was not created from that starter template' }, { status: 403 });
    }
  } catch (error) {
    return errorResponse(error);
  }

  // The table's spelling, so a differently-cased request can never split one repo's pin in two.
  const repo = platform.starter_repo;

  const store = getObjectStore(context);
  const pinningEnabled = isTemplatePinningEnabled(context);
  const pin = pinningEnabled ? await readPin(store, repo) : null;

  /*
   * Resolve the pin BEFORE deciding: a pin whose snapshot has been deleted out from under it is not a
   * pin, and the decision core must be told that rather than discover it later.
   */
  const pinnedFiles = pin ? await loadSnapshot(store, repo, pin.sha) : null;

  const source = decideTemplateSource({
    pin,
    pinnedSnapshotExists: Boolean(pinnedFiles),
    preferFallback,
    pinningEnabled,
  });

  if (source.kind === 'pinned' && pinnedFiles) {
    return json(pinnedFiles, {
      headers: { 'X-Template-Source': 'pinned', 'X-Template-Sha': source.sha },
    });
  }

  if (source.kind === 'last-known-good') {
    const cached = await loadLastKnownGood(store, repo);

    if (cached) {
      console.warn(`Serving last-known-good template for ${repo} at client request (broken mount).`);
      return json(cached, { headers: { 'X-Template-Source': 'last-known-good' } });
    }

    // No snapshot to fall back to — fall through to a live fetch below rather than fail creation.
  }

  try {
    const githubToken = getTemplateGitHubToken(context);

    const resolved = await resolveTemplateRef(repo, undefined, githubToken);
    const files = await fetchTemplateFiles(repo, resolved.sha, { githubToken, context });

    /**
     * A fetch can "succeed" (HTTP 200) yet return something that will NOT mount — an empty/truncated
     * zip, or a missing vendored framework when submodule resolution fails. Treat that exactly like a
     * failed fetch: serve the last-known-good snapshot rather than mounting a dead project.
     */
    const check = validateTemplateFiles(files, platform);

    if (!check.ok) {
      const cached = await loadLastKnownGood(store, repo);

      if (cached) {
        console.warn(`Live template for ${repo} was unmountable (${check.reason}); serving last-known-good.`);
        return json(cached, { headers: { 'X-Template-Source': 'last-known-good' } });
      }

      throw new Error(`Template fetch produced an unmountable result (${check.reason}) and no snapshot exists.`);
    }

    /*
     * Persist. Both writes are best-effort: a store error must never fail an otherwise-good creation —
     * the user gets their project, and the next request simply fetches live again.
     */
    try {
      await saveLastKnownGood(store, repo, files);

      if (source.kind === 'live' && source.pinAfter) {
        /*
         * Bootstrap the pin (§4.4). From here on this repo mounts from storage until someone promotes,
         * so live `main` stops being able to reach users unreviewed. `pinnedBy: 'auto'` marks it as the
         * one pin nobody chose — an admin can see it was never actually reviewed.
         */
        await saveSnapshot(store, repo, resolved.sha, files);
        await writePin(store, {
          repo,
          sha: resolved.sha,
          ref: resolved.ref,
          pinnedAt: new Date().toISOString(),
          pinnedBy: 'auto',
          fileCount: files.length,
        });
        console.warn(`Pinned ${repo} to ${resolved.sha.slice(0, 8)} (${resolved.ref}) — first fetch.`);
      }
    } catch (storeError) {
      console.warn(`Failed to persist template snapshot for ${repo}:`, storeError);
    }

    return json(files, {
      headers: { 'X-Template-Source': 'live', 'X-Template-Sha': resolved.sha },
    });
  } catch (error) {
    console.error('Error processing GitHub template:', error);
    console.error('Repository:', repo);
    console.error('Error details:', error instanceof Error ? error.message : String(error));

    // Live fetch failed outright — serve the last-known-good snapshot instead of failing creation.
    const cached = await loadLastKnownGood(store, repo);

    if (cached) {
      console.warn(`Live template fetch for ${repo} failed; serving last-known-good snapshot.`);
      return json(cached, { headers: { 'X-Template-Source': 'last-known-good' } });
    }

    return json(
      {
        error: 'Failed to fetch template files',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
