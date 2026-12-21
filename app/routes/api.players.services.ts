/**
 * What a game can use of CODEWRX Player Services (codewrx-player-services T4, D11).
 *
 *   POST /api/players/services { gameKey }
 *        → { ok: true, signIn: true, leaderboards: true }
 *        → { ok: false, reason }   invalid_request · not_set_up · not_found · backend_offline · rate_limited
 *
 * A game's page calls this from its own origin before it starts a sign-in, so every answer allows any origin.
 * It reads no cookie and sets none.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from '@remix-run/cloudflare';
import { preflightAnswer, publicRefusal } from '~/lib/.server/player-services/public-answers';
import { answerServicesCall } from '~/lib/.server/player-services/sign-in';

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
 * POST: answers what the game can use.
 *
 * @param args - The request and the Remix load context.
 * @returns The answer, or a refusal.
 */
export async function action(args: ActionFunctionArgs): Promise<Response> {
  if (args.request.method === 'OPTIONS') {
    return preflightAnswer();
  }

  if (args.request.method !== 'POST') {
    return publicRefusal('not_found');
  }

  return answerServicesCall(args.request, args.context, Date.now());
}
