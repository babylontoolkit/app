/**
 * A player's session with one game (codewrx-player-services T4, D15, D17, D21).
 *
 *   POST /api/players/session { call: 'exchange', gameKey, code, verifier }
 *        → { ok: true, token, expiresAt, player: { playerId, displayName, avatarUrl } }
 *   POST /api/players/session { call: 'statement', gameKey, gameId }      authorization: Bearer <token>
 *        → { ok: true, statement }
 *   POST /api/players/session { call: 'sign-out', gameKey }               authorization: Bearer <token>
 *        → { ok: true }
 *   POST /api/players/session { call: 'delete-account', gameKey }         authorization: Bearer <token>
 *        → { ok: true }
 *        → { ok: false, reason }   invalid_request · not_set_up · not_found · backend_offline · code_invalid ·
 *                                  sign_in_required · rate_limited · server_error
 *
 * A game's page calls this from its own origin, so every answer allows any origin. The caller is known only by
 * the game's token; the route reads no cookie and sets none.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from '@remix-run/cloudflare';
import { preflightAnswer, publicRefusal } from '~/lib/.server/player-services/public-answers';
import { answerSessionCall } from '~/lib/.server/player-services/sign-in';

/**
 * OPTIONS: the browser's question before a cross-origin POST. Nothing is served to a GET.
 *
 * @param args - The request.
 * @returns 204 with the headers that allow the call, or `not_found`.
 */
export async function loader(args: LoaderFunctionArgs): Promise<Response> {
  if (args.request.method === 'OPTIONS') {
    return preflightAnswer();
  }

  return publicRefusal('not_found');
}

/**
 * POST: one of the calls in the file header.
 *
 * @param args - The request and the Remix load context.
 * @returns The call's answer, or a refusal.
 */
export async function action(args: ActionFunctionArgs): Promise<Response> {
  if (args.request.method === 'OPTIONS') {
    return preflightAnswer();
  }

  if (args.request.method !== 'POST') {
    return publicRefusal('not_found');
  }

  return answerSessionCall(args.request, args.context, Date.now());
}
