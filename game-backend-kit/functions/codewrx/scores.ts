/**
 * `POST /scores/relay` — the game server hands over a score it confirmed (D47): a player who was in the match,
 * or a dedicated session's own result. The only way a Competitive board gets a score.
 *
 * A game server 3.0 or later proves itself with its codewrx pass in `x-codewrx-server-pass` (codewrx-api-key D14):
 * signed by codewrx for the account that owns this backend, so it opens the route for every game of this backend.
 * It is checked before anything is read or written, and a pass that fails any check is 401 `invalidServerPass`.
 *
 * Older servers send the game's score key in `x-codewrx-score-key`, exactly as before. Only the key's SHA-256 is
 * stored (`codewrx_private.score_keys`), so the key is hashed here and compared by
 * `codewrx_private.score_key_matches`; a wrong key, or the key of another game, is refused before the score is
 * written. The key opens this route for its own game and nothing else.
 *
 * Like every player-facing route it needs the backend online (D58). No CORS: a browser never calls it.
 */
import { answerOk, HTTP_STATUS, readJsonObject, refuse, statusForDatabaseCode, type RouteAnswer } from './answers';
import type { FunctionEnvironment } from './environment';
import { verifyGameServerPass } from './pass';
import { callRpc } from './postgrest';

/** The header a game server older than 3.0 sends the score key in. */
export const SCORE_KEY_HEADER = 'x-codewrx-score-key';

/** The header a game server 3.0 or later sends its codewrx pass in (codewrx-api-key D14). */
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
 * Handles `POST /scores/relay` with `x-codewrx-server-pass` (or, from an older server, `x-codewrx-score-key`) and
 * the body `{ gameId, boardId, discordId, score, metadata?, dedupeId, achievedAt }`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, counted, rank }`; `counted: false` when the same `dedupeId` came before. Refusals:
 * `invalidServerPass` (401: a server pass that fails any check), `not_allowed` (401: neither header, or not this
 * game's score key), `invalid_request`, `not_found` (no such board, or it is archived), `score_out_of_range`,
 * `limit_reached`, `backend_offline` (503).
 */
export async function relayScore(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const serverPass = request.headers.get(SERVER_PASS_HEADER);
  const scoreKey = request.headers.get(SCORE_KEY_HEADER);

  if (serverPass) {
    if (!(await verifyGameServerPass(environment, serverPass))) {
      return refuse(HTTP_STATUS.unauthorized, INVALID_SERVER_PASS);
    }
  } else if (!scoreKey) {
    return refuse(HTTP_STATUS.unauthorized, 'not_allowed');
  }

  const online = await callRpc<null>(environment, 'codewrx_private', 'require_online', {}, environment.secretKey);

  if (!online.ok) {
    return refuse(statusForRelayCode(online.code), online.code);
  }

  const relayed = relayedScoreOf(await readJsonObject(request));

  if (!relayed) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  // A valid server pass already opens every game of this backend; only a score key is checked per game.
  const keyRefusal = serverPass ? null : await scoreKeyRefusal(environment, relayed.gameId, scoreKey ?? '');

  if (keyRefusal) {
    return keyRefusal;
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
 * Checks a score key against the game's stored hash (`codewrx_private.score_key_matches`).
 *
 * @param environment - The function's settings.
 * @param gameId - The game the score is for.
 * @param scoreKey - The key from `x-codewrx-score-key`. A secret: only its hash leaves this function.
 * @returns `null` when it is this game's key; otherwise the refusal to answer.
 */
async function scoreKeyRefusal(
  environment: FunctionEnvironment,
  gameId: string,
  scoreKey: string,
): Promise<RouteAnswer | null> {
  const keyMatches = await callRpc<boolean>(
    environment,
    'codewrx_private',
    'score_key_matches',
    { game_id: gameId, key_hash: await sha256Hex(scoreKey) },
    environment.secretKey,
  );

  if (!keyMatches.ok) {
    return refuse(statusForRelayCode(keyMatches.code), keyMatches.code);
  }

  return keyMatches.data === true ? null : refuse(HTTP_STATUS.unauthorized, 'not_allowed');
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

/**
 * The hex SHA-256 of a text's UTF-8 bytes — how `score_key_create` stores a score key.
 *
 * @param text - The text.
 * @returns 64 lowercase hex characters.
 */
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
