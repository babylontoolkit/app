/**
 * A game's simple leaderboards (codewrx-player-services D8, D11).
 *
 *   POST /api/players/leaderboards { call: 'list', gameKey }                          → { ok, boards }
 *   POST /api/players/leaderboards { call: 'top', gameKey, boardId, limit?, season? } → { ok, entries }
 *   POST /api/players/leaderboards { call: 'post', gameKey, boardId, score, metadata? } + token → { ok, rank }
 *   POST /api/players/leaderboards { call: 'around', gameKey, boardId, window? } + token        → { ok, entries }
 *   POST /api/players/leaderboards { call: 'mine', gameKey, boardId } + token                   → { ok, entry }
 *
 * Called by the Discord Game Client from the game's own origin (the preview, a local server, codewrx.games or the
 * developer's site), so every answer allows any origin, is never cached, reads no cookie and sets none. The token
 * is the one the game got when its player signed in, sent as `authorization: Bearer <token>`. A refusal is
 * `{ ok: false, reason }`.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from '@remix-run/cloudflare';
import { answerLeaderboardCall } from '~/lib/.server/player-services/boards';
import { isOverPublicLimit, preflightAnswer, publicRefusal } from '~/lib/.server/player-services/public-answers';
import type { UserRateLimitRule } from '~/lib/.server/security/user-rate-limit';

/** How many leaderboard calls one address may make: 240 a minute. */
const LEADERBOARD_CALL_LIMIT: UserRateLimitRule = { windowMs: 60000, max: 240 };

/** What the limit counts, so leaderboard calls never share a count with sign-in calls. */
const LEADERBOARD_LIMIT_BUCKET = 'leaderboards';

/**
 * GET and the browser's preflight: there is nothing to read here.
 * @returns 204 for `OPTIONS`, 404 `not_found` otherwise.
 */
export async function loader({ request }: LoaderFunctionArgs): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return preflightAnswer();
  }

  return publicRefusal('not_found');
}

/**
 * POST: one leaderboard call.
 * @returns The call's public answer; 404 `not_found` for another method, 429 `rate_limited` over the limit.
 */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return preflightAnswer();
  }

  if (request.method !== 'POST') {
    return publicRefusal('not_found');
  }

  const now = Date.now();

  if (await isOverPublicLimit(request, LEADERBOARD_LIMIT_BUCKET, LEADERBOARD_CALL_LIMIT, now)) {
    return publicRefusal('rate_limited');
  }

  return answerLeaderboardCall(request, context, now);
}
