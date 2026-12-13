/**
 * The public gallery (SPEC §4.8, §5).
 *
 *   GET /api/gallery[?remix=1][&limit=48]  → { games } — approved games, newest first
 *
 * Unauthenticated by design: the gallery is the zero-cost "take a peek" funnel. Nothing a user submitted is
 * here until an admin approved it, and only public fields are returned: never the owner, never a project.
 * `remix=1` keeps the games that can be remixed, like the page's own filter.
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { listGallery } from '~/lib/.server/share/gallery';

const DEFAULT_LIMIT = 48;
const MAX_LIMIT = 96;

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = Math.min(Math.max(Number(searchParams.get('limit')) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const games = await listGallery({ limit, remixableOnly: searchParams.get('remix') === '1' }, context);

    return json({ games }, { headers: { 'cache-control': 'public, max-age=60' } });
  } catch (error) {
    return errorResponse(error);
  }
}
