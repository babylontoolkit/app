/**
 * The Media panel's catalogue (SPEC §4.16, `data-driven-media-model-catalogue` FR6, P6).
 *
 *   GET /api/media/catalogue  → the session gateway's `PanelCatalogue`: each tab's visible models, their
 *                               fields, choices and defaults, each tab's default model and whether
 *                               transparency is available
 *
 * Built from the ACTIVE catalogue (the promoted price list resolved with the gateway's test-render
 * records), so a promotion shows in the panel on its next open with no deploy. It carries NO prices: the
 * panel still quotes every combination through `POST /api/projects/$projectId/media`.
 *
 * `private, max-age=60` matches the price store's 60-second cache — a panel re-opened within a minute reuses
 * the answer, and nothing shared (a CDN) may keep one user's view.
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getMediaProvider } from '~/lib/.server/agent/config';
import { errorResponse } from '~/lib/.server/http';
import { loadActiveMediaCatalogue } from '~/lib/.server/media/active-catalogue';
import { requireUser } from '~/lib/.server/supabase/auth';
import type { MediaProviderName } from '~/lib/.server/media/provider';
import { buildPanelCatalogue, emptyPanelCatalogue, type PanelCatalogue } from '~/lib/media/panel-catalogue';

/** How long a browser may reuse the answer, matching the price store's cache. */
const CATALOGUE_CACHE_CONTROL = 'private, max-age=60';

/**
 * Serves the session gateway's panel catalogue to a signed-in user (401 for anyone else).
 * @param args - The Remix loader arguments.
 * @returns The panel catalogue as JSON, or the mapped error response.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    /*
     * Signed-in only — the catalogue is a product surface, not a public API. Not project-scoped.
     * `requireUser`, not `getUser`: `getUser` answers null for a stranger rather than refusing.
     */
    await requireUser(request, context);

    const provider = mediaGatewayOf(context);
    const panel: PanelCatalogue = provider
      ? buildPanelCatalogue(await loadActiveMediaCatalogue(provider, context))
      : emptyPanelCatalogue();

    return json(panel, { headers: { 'cache-control': CATALOGUE_CACHE_CONTROL } });
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * The deployment's media gateway, or `null` when it serves none.
 *
 * Guarded like `/api/me`: `getMediaProvider` throws on a mistyped `MEDIA_PROVIDER`, and the media routes
 * refuse in that state too — so the panel is told "no media" rather than shown an error.
 */
function mediaGatewayOf(context: unknown): MediaProviderName | null {
  try {
    return getMediaProvider(context);
  } catch {
    return null;
  }
}
