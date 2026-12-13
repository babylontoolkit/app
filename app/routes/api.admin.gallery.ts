/**
 * Gallery curation and game removal (SPEC §4.8, §4.10, §5).
 *
 *   GET  /api/admin/gallery                        → { submissions } waiting for a review
 *   GET  /api/admin/gallery?find=<link or id>      → { game } any published game, removed ones included; 404
 *   POST /api/admin/gallery  { shareId, decision } → { game } after `approve`, `reject` or `remove`
 *
 * Admin-only. **Nothing becomes publicly listed without this route**: an owner's submission only ever makes a
 * game `pending`. `reject` also takes a listed game out of the gallery and leaves it online. `remove` takes any
 * game down for good: its files go, its open reports close, and its owner cannot publish it again.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { decideOnGame, findGameForStaff, GalleryDecisionError, listSubmissions } from '~/lib/.server/share/gallery';
import { requireAdmin } from '~/lib/.server/supabase/auth';
import { GALLERY_DECISIONS, type GalleryDecision } from '~/types/gallery';

const MAX_SUBMISSIONS = 200;

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const searchText = new URL(request.url).searchParams.get('find');

    if (searchText === null) {
      return json({ submissions: await listSubmissions(MAX_SUBMISSIONS, context) });
    }

    const game = await findGameForStaff(searchText, context);

    return game
      ? json({ game })
      : json({ error: true, message: 'No published game has that link or ID.' }, { status: 404 });
  } catch (error) {
    return errorResponse(error);
  }
}

function isDecision(value: unknown): value is GalleryDecision {
  return GALLERY_DECISIONS.some((decision) => decision === value);
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const body = await request.json<{ shareId?: unknown; decision?: unknown } | null>().catch(() => null);

    if (typeof body?.shareId !== 'string' || !isDecision(body.decision)) {
      return json(
        { error: true, message: `Need a shareId and a decision (${GALLERY_DECISIONS.join('|')}).` },
        { status: 400 },
      );
    }

    return json({ game: await decideOnGame(body.shareId, body.decision, context) });
  } catch (error) {
    if (error instanceof GalleryDecisionError) {
      return json({ error: true, message: error.message, isRetryable: false }, { status: error.statusCode });
    }

    return errorResponse(error);
  }
}
