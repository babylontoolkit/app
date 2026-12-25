/**
 * `POST /scores/relay` — the game server hands over a score it confirmed (D47): a player who was in the match,
 * or a dedicated session's own result. The only way a Competitive board gets a score.
 *
 * The game server proves itself with its codewrx pass in `x-codewrx-server-pass` (codewrx-api-key D14):
 * signed by codewrx for the account that owns this backend, so it opens the route for every game of this backend.
 * It is checked before anything is read or written, and a pass that fails any check is 401 `invalidServerPass`.
 *
 * Like every player-facing route it needs the backend online (D58). No CORS: a browser never calls it.
 */
import { answerOk, HTTP_STATUS, readJsonObject, refuse, statusForDatabaseCode, type RouteAnswer } from './answers';
import type { FunctionEnvironment } from './environment';
import { verifyGameServerPass } from './pass';
import { callRpc } from './postgrest';

/** The header the game server sends its codewrx pass in (codewrx-api-key D14). */
export const SERVER_PASS_HEADER = 'x-codewrx-server-pass';

/** The refusal of a server pass that fails any check. */
const INVALID_SERVER_PASS = 'invalidServerPass';

/** What `codewrx_private.record_confirmed_score` answers. */
interface RecordedScore {
  /** `false` when the board already had this `dedupeId`: the result counted once, before. */
  counted: boolean;

  /** The player's rank now, or `null` (not counted, or the player is hidden). */
  rank: number | null;
}

/** The relay request's body, checked. */
interface RelayedScore {
  gameId: string;
  boardId: string;
  discordId: string;
  score: number;
  metadata: unknown;
  dedupeId: string;
  achievedAt: string | null;
}

/**
 * Refusals about the score itself, which sending again cannot fix: answered 4xx, so the game server's queue
 * drops them instead of retrying (it keeps an item only on 5xx or 429).
 */
const SCORE_REFUSAL_STATUS: Record<string, number> = {
  score_out_of_range: HTTP_STATUS.badRequest,
  limit_reached: HTTP_STATUS.badRequest,
};

/**
 * Handles `POST /scores/relay` with `x-codewrx-server-pass` and the body
 * `{ gameId, boardId, discordId, score, metadata?, dedupeId, achievedAt }`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, counted, rank }`; `counted: false` when the same `dedupeId` came before. Refusals:
 * `invalidServerPass` (401: a server pass that fails any check), `not_allowed` (401: no pass),
 * `invalid_request`, `not_found` (no such board, or it is archived), `score_out_of_range`,
 * `limit_reached`, `backend_offline` (503).
 */
export async function relayScore(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const serverPass = request.headers.get(SERVER_PASS_HEADER);

  if (!serverPass) {
    return refuse(HTTP_STATUS.unauthorized, 'not_allowed');
  }

  if (!(await verifyGameServerPass(environment, serverPass))) {
    return refuse(HTTP_STATUS.unauthorized, INVALID_SERVER_PASS);
  }

  const online = await callRpc<null>(environment, 'codewrx_private', 'require_online', {}, environment.secretKey);

  if (!online.ok) {
    return refuse(statusForRelayCode(online.code), online.code);
  }

  const relayed = relayedScoreOf(await readJsonObject(request));

  if (!relayed) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const recorded = await callRpc<RecordedScore>(
    environment,
    'codewrx_private',
    'record_confirmed_score',
    {
      game_id: relayed.gameId,
      board_id: relayed.boardId,
      discord_id: relayed.discordId,
      score: relayed.score,
      metadata: relayed.metadata,
      dedupe_id: relayed.dedupeId,
      achieved_at: relayed.achievedAt,
    },
    environment.secretKey,
  );

  if (!recorded.ok) {
    return refuse(statusForRelayCode(recorded.code), recorded.code);
  }

  return answerOk({ counted: recorded.data.counted, rank: recorded.data.rank });
}

/**
 * Checks the relay body's shape. The database checks the values themselves (ids, range, metadata size).
 *
 * @param body - The parsed body, or `null`.
 * @returns The score, or `null` when a field is missing or of the wrong type.
 */
function relayedScoreOf(body: Record<string, unknown> | null): RelayedScore | null {
  if (!body) {
    return null;
  }

  const { gameId, boardId, discordId, score, metadata, dedupeId, achievedAt } = body;
  const hasTextIds = [gameId, boardId, discordId, dedupeId].every((value) => typeof value === 'string');
  const hasScore = typeof score === 'number' && Number.isFinite(score);
  const hasTime = achievedAt == null || (typeof achievedAt === 'string' && !Number.isNaN(Date.parse(achievedAt)));

  if (!hasTextIds || !hasScore || !hasTime) {
    return null;
  }

  return {
    gameId: gameId as string,
    boardId: boardId as string,
    discordId: discordId as string,
    score,
    metadata: metadata ?? null,
    dedupeId: dedupeId as string,
    achievedAt: (achievedAt as string | null | undefined) ?? null,
  };
}

/**
 * The status a relay refusal is answered with: a refusal about the score is 400, the rest as every route.
 *
 * @param code - The code `callRpc` returned.
 * @returns The HTTP status.
 */
function statusForRelayCode(code: string): number {
  return SCORE_REFUSAL_STATUS[code] ?? statusForDatabaseCode(code);
}
