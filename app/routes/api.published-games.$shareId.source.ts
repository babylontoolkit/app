/**
 * The files of a game somebody is remixing (SPEC §4.8).
 *
 *   POST /api/published-games/:shareId/source  → { repositoryUrl, files }
 *
 * The share id is the only thing taken from the caller: the repository address is the one saved on the game.
 * It stores nothing. The browser writes the files into the visitor's projects folder and registers the copy
 * itself, like any import, so a refusal here leaves nothing behind.
 *
 * Free, for a verified account with credits.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { denyWithoutPositiveBalance } from '~/lib/.server/billing/project-account';
import { FUNNEL_EVENTS, getMonitor } from '~/lib/.server/monitoring';
import { gameErrorResponse } from '~/lib/.server/share/game-routes';
import { downloadRemixSource, findRemixableGame } from '~/lib/.server/share/remix-source';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';

export async function action({ request, params, context }: ActionFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);

    if (request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    const lookup = await findRemixableGame(params.shareId ?? '', context);

    if (lookup.status === 'unavailable') {
      const { reason, message } = lookup;

      return json({ error: true, reason, message }, { status: reason === 'no-repository' ? 409 : 404 });
    }

    const denied = await denyWithoutPositiveBalance({ userId: user.id, context });

    if (denied) {
      return denied;
    }

    const { repositoryUrl, userId: makerId } = lookup.game;
    const source = await downloadRemixSource({ userId: user.id, repositoryUrl }, context);

    getMonitor(context).track(FUNNEL_EVENTS.REMIX_CREATED, { userId: user.id, self: makerId === user.id });

    return json(source, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return gameErrorResponse(error);
  }
}
