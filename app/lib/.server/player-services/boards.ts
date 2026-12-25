/**
 * A game's simple leaderboards, as the game itself calls them (codewrx-player-services D8, D13, D22).
 *
 * Every game that signs players in with CODEWRX has leaderboards without a Game Backend: up to five Casual boards
 * kept in the Player Services store, the first one (`high-scores`) made with the game. A game reads them with its
 * game key alone and posts to them with the token its signed-in player holds. Range, posting rate, the keep rule and
 * ranks are the kit's own code in the store; nothing of them is copied here. The store keeps only each board's top 10
 * (`MAXIMUM_SIMPLE_BOARD_ENTRIES`): a posted score that did not make it is answered `rank: null`.
 *
 * 🔴 A public call never makes a game: an unknown game key is `not_found`. And everything a call sends is checked
 * before the store is asked, so a malformed request costs the store nothing.
 */
import { readPlayerServicesConfig, type PlayerServicesConfig } from './config';
import { GAME_KEY_PATTERN, getPlayerServicesGameStore, type PlayerServicesGame } from './games';
import { readGameAccess } from './owner-gate';
import {
  bearerTokenOf,
  publicOk,
  publicRefusal,
  readPublicBody,
  sha256Hex,
  type PublicRefusalReason,
} from './public-answers';
import {
  listOwnerBoards,
  listPublicBoards,
  postSimpleScore,
  readOwnScore,
  readScoresAround,
  readSessionPlayer,
  readTopScores,
} from './store';
import type { StoreResult } from './store-client';
import { BackendRefusal } from '~/lib/.server/game-backend/backend-request';
import { MAXIMUM_SIMPLE_BOARD_ENTRIES } from '~/lib/game-backend/simple-boards';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('player-services.boards');

/** A board ID: lowercase letters and digits joined by single dashes, the kit's own rule. */
const BOARD_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The longest board ID, in characters. */
const MAXIMUM_BOARD_ID_LENGTH = 64;

/**
 * The most entries a `top` call may ask for, and the widest `window` an `around` call may ask for. Kept above what a
 * simple board holds, because the game client allows it for a Game Backend's boards too: such a call is answered with
 * the board's top 10, not refused.
 */
const MAXIMUM_ENTRY_COUNT = 100;

/** A refusal the store raised itself, in its own snake_case words (e.g. `score_out_of_range`). */
const STORE_REFUSAL_PATTERN = /^[a-z]+(?:_[a-z]+)*$/;

/** The store client's code for an answer that was not JSON: a fault on our side, never a game's mistake. */
const INVALID_ANSWER_CODE = 'invalid_answer';

/** The five things a game may ask of its simple leaderboards. */
type LeaderboardCallName = 'list' | 'top' | 'post' | 'around' | 'mine';

/** Every call name, for checking what a game sent. */
const LEADERBOARD_CALL_NAMES: readonly LeaderboardCallName[] = ['list', 'top', 'post', 'around', 'mine'];

/** A public call's game and settings, or why the call is refused. */
export type ResolvedGame =
  | { ok: true; game: PlayerServicesGame; config: PlayerServicesConfig }
  | { ok: false; reason: PublicRefusalReason };

/** One leaderboard call after its fields were checked. A value the game did not give is `null`. */
type LeaderboardCall =
  | { name: 'list' }
  | { name: 'top'; boardId: string; limit: number; season: number | null }
  | { name: 'post'; boardId: string; score: number; metadata: Record<string, unknown> | null }
  | { name: 'around'; boardId: string; window: number | null }
  | { name: 'mine'; boardId: string };

/** A leaderboard call that acts for the signed-in player, and so needs the game's token. */
type PlayerLeaderboardCall = Extract<LeaderboardCall, { name: 'post' | 'around' | 'mine' }>;

/**
 * Finds the game a public call names and checks that its Player Services run now.
 *
 * @param gameKey - The body's `gameKey`, unchecked.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The game with the settings, or the refusal: `invalid_request` for a malformed key, `not_set_up` when
 *   this server has no Player Services settings, `not_found` for an unknown key, `backend_offline` when the
 *   owner's plan ended.
 * @throws When the registry cannot be read.
 */
export async function resolvePublicGame(gameKey: unknown, context: unknown, now: number): Promise<ResolvedGame> {
  if (typeof gameKey !== 'string' || !GAME_KEY_PATTERN.test(gameKey)) {
    return { ok: false, reason: 'invalid_request' };
  }

  const config = readPlayerServicesConfig(context);

  if (config === null) {
    return { ok: false, reason: 'not_set_up' };
  }

  const game = await getPlayerServicesGameStore(context).getByKey(gameKey);

  if (game === null) {
    return { ok: false, reason: 'not_found' };
  }

  if ((await readGameAccess(game.ownerId, context, now)) !== 'open') {
    return { ok: false, reason: 'backend_offline' };
  }

  return { ok: true, game, config };
}

/**
 * Answers one call of `POST /api/players/leaderboards`: `list`, `top`, `post`, `around` or `mine`.
 *
 * @param request - The call. Its body is `{ call, gameKey, … }`; `post`, `around` and `mine` also carry the
 *   game's token as `authorization: Bearer <token>`.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The public answer. Never throws: a fault on our side is answered as 500 `server_error`.
 */
export async function answerLeaderboardCall(request: Request, context: unknown, now: number): Promise<Response> {
  try {
    const body = await readPublicBody(request);

    if (body === null) {
      return publicRefusal('invalid_request');
    }

    const resolved = await resolvePublicGame(body.gameKey, context, now);

    if (!resolved.ok) {
      return publicRefusal(resolved.reason);
    }

    const call = leaderboardCallOf(body);

    if (call === null) {
      return publicRefusal('invalid_request');
    }

    return await runLeaderboardCall(call, request, resolved.config, resolved.game.gameKey);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.error(`A leaderboard call failed: ${reason}`);

    return publicRefusal('server_error');
  }
}

/**
 * Refuses a new custom board whose ID one of the game's simple boards already uses, so one board ID lives in one
 * place (D22). The store being down never blocks a custom board: without a registry row, without settings or
 * without an answer from the store, nothing is refused.
 *
 * @param projectId - The project whose Game Backend the board is being added to.
 * @param board - The body's `board`, unchecked.
 * @param context - The Remix load context.
 * @throws BackendRefusal (400 `board_id_taken`) when a simple board of the project's game has the ID.
 */
export async function refuseSimpleBoardId(projectId: string, board: unknown, context: unknown): Promise<void> {
  const boardId = boardIdOfForm(board);

  if (boardId !== null && (await listSimpleBoardIds(projectId, context)).includes(boardId)) {
    throw new BackendRefusal(
      400,
      'board_id_taken',
      'A simple leaderboard of this game already uses this ID. Pick another ID.',
    );
  }
}

/**
 * Reads a leaderboard call out of a body, checking every field it carries.
 *
 * @param body - The call's JSON body.
 * @returns The call, or `null` when the call name is unknown or a field is malformed.
 */
function leaderboardCallOf(body: Record<string, unknown>): LeaderboardCall | null {
  const name = LEADERBOARD_CALL_NAMES.find((callName) => callName === body.call);

  if (name === undefined) {
    return null;
  }

  if (name === 'list') {
    return { name };
  }

  const boardId = body.boardId;

  if (typeof boardId !== 'string' || boardId.length > MAXIMUM_BOARD_ID_LENGTH || !BOARD_ID_PATTERN.test(boardId)) {
    return null;
  }

  switch (name) {
    case 'top':
      return topCallOf(boardId, body);
    case 'post':
      return postCallOf(boardId, body);
    case 'around':
      return aroundCallOf(boardId, body);
    default:
      return { name, boardId };
  }
}

/**
 * Checks the fields of a `top` call.
 *
 * @param boardId - The checked board ID.
 * @param body - The call's JSON body: `limit` (1–100) and `season` (from 1), each optional or `null`.
 * @returns The call, or `null` when a field is malformed.
 */
function topCallOf(boardId: string, body: Record<string, unknown>): LeaderboardCall | null {
  const limit = optionalWholeNumberOf(body.limit, MAXIMUM_ENTRY_COUNT);
  const season = optionalWholeNumberOf(body.season, Number.MAX_SAFE_INTEGER);

  if (limit === undefined || season === undefined) {
    return null;
  }

  const entryCount = Math.min(limit ?? MAXIMUM_SIMPLE_BOARD_ENTRIES, MAXIMUM_SIMPLE_BOARD_ENTRIES);

  return { name: 'top', boardId, limit: entryCount, season };
}

/**
 * Checks the fields of a `post` call.
 *
 * @param boardId - The checked board ID.
 * @param body - The call's JSON body: `score` (a finite number) and `metadata` (an object, optional or `null`).
 * @returns The call, or `null` when a field is malformed.
 */
function postCallOf(boardId: string, body: Record<string, unknown>): LeaderboardCall | null {
  const { score, metadata } = body;

  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return null;
  }

  if (metadata === undefined || metadata === null) {
    return { name: 'post', boardId, score, metadata: null };
  }

  return isPlainObject(metadata) ? { name: 'post', boardId, score, metadata } : null;
}

/**
 * Checks the fields of an `around` call.
 *
 * @param boardId - The checked board ID.
 * @param body - The call's JSON body: `window` (1–100), optional or `null`.
 * @returns The call, or `null` when the field is malformed.
 */
function aroundCallOf(boardId: string, body: Record<string, unknown>): LeaderboardCall | null {
  const window = optionalWholeNumberOf(body.window, MAXIMUM_ENTRY_COUNT);

  return window === undefined ? null : { name: 'around', boardId, window };
}

/**
 * Reads a number a game may leave out.
 *
 * @param value - The field as sent.
 * @param maximum - The largest value allowed.
 * @returns The whole number from 1 to `maximum`; `null` when the field is missing or `null`; `undefined` when it
 *   is anything else.
 */
function optionalWholeNumberOf(value: unknown, maximum: number): number | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }

  const isWholeNumberInRange = typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

  return isWholeNumberInRange && value <= maximum ? value : undefined;
}

/**
 * Whether a value is a plain JSON object (not an array, not `null`).
 *
 * @param value - The value.
 * @returns True for an object.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Runs one checked call against the store and builds its public answer.
 *
 * @param call - The checked call.
 * @param request - The call's request, for the token of a call that acts for a player.
 * @param config - The Player Services settings.
 * @param gameKey - The game.
 * @returns The public answer.
 */
async function runLeaderboardCall(
  call: LeaderboardCall,
  request: Request,
  config: PlayerServicesConfig,
  gameKey: string,
): Promise<Response> {
  if (call.name === 'list') {
    return storeAnswer(await listPublicBoards(config, gameKey), (boards) => ({ boards }));
  }

  if (call.name === 'top') {
    const { boardId, limit, season } = call;

    return storeAnswer(await readTopScores(config, { gameKey, boardId, limit, season }), (entries) => ({ entries }));
  }

  return runPlayerCall(call, request, config, gameKey);
}

/**
 * Runs a call that acts for the signed-in player: the game's token names them, and only for this game.
 *
 * @param call - The checked call.
 * @param request - The call's request, carrying the token.
 * @param config - The Player Services settings.
 * @param gameKey - The game.
 * @returns The public answer; `sign_in_required` without a token, or with one that is unknown, expired or
 *   another game's.
 */
async function runPlayerCall(
  call: PlayerLeaderboardCall,
  request: Request,
  config: PlayerServicesConfig,
  gameKey: string,
): Promise<Response> {
  const token = bearerTokenOf(request);

  if (token === null) {
    return publicRefusal('sign_in_required');
  }

  const session = await readSessionPlayer(config, await sha256Hex(token), gameKey);

  if (!session.ok) {
    return publicRefusal(publicReasonOf(session.code));
  }

  const playerBoard = { gameKey, discordId: session.data.discordId, boardId: call.boardId };

  switch (call.name) {
    case 'post': {
      const posted = await postSimpleScore(config, { ...playerBoard, score: call.score, metadata: call.metadata });

      return storeAnswer(posted, (answer) => ({ rank: isPlainObject(answer) ? (answer.rank ?? null) : null }));
    }
    case 'around':
      return storeAnswer(await readScoresAround(config, { ...playerBoard, window: call.window }), (entries) => ({
        entries,
      }));
    default:
      return storeAnswer(await readOwnScore(config, playerBoard), (entry) => ({ entry: entry ?? null }));
  }
}

/**
 * Turns a store result into a public answer.
 *
 * @param result - What the store answered.
 * @param fieldsOf - Builds the answer's fields from the store's data.
 * @returns 200 with the fields, or the refusal of the store's code.
 */
function storeAnswer(result: StoreResult<unknown>, fieldsOf: (data: unknown) => Record<string, unknown>): Response {
  return result.ok ? publicOk(fieldsOf(result.data)) : publicRefusal(publicReasonOf(result.code));
}

/**
 * The public reason of a store code. The store's own refusals (`rate_limited`, `score_out_of_range`, …) are
 * answered as written; anything else — a Postgres error code, an answer that was not JSON — is a fault on our
 * side, and no internal code reaches a game.
 *
 * @param code - The code of a failed store call.
 * @returns The reason to answer.
 */
function publicReasonOf(code: string): string {
  const isStoreRefusal = STORE_REFUSAL_PATTERN.test(code) && code !== INVALID_ANSWER_CODE;

  return isStoreRefusal ? code : 'server_error';
}

/**
 * The board ID a board form names.
 *
 * @param board - The body's `board`, unchecked.
 * @returns The ID, or `null` when the form names none.
 */
function boardIdOfForm(board: unknown): string | null {
  if (!isPlainObject(board) || typeof board.boardId !== 'string') {
    return null;
  }

  return board.boardId;
}

/**
 * The IDs of every simple board of a project's game: shown, hidden and archived.
 *
 * @param projectId - The project.
 * @param context - The Remix load context.
 * @returns The IDs; empty when this server has no Player Services settings, the project has no game yet, or the
 *   registry or the store could not be read.
 */
export async function listSimpleBoardIds(projectId: string, context: unknown): Promise<string[]> {
  const config = readPlayerServicesConfig(context);

  if (config === null) {
    return [];
  }

  let game: PlayerServicesGame | null;

  try {
    game = await getPlayerServicesGameStore(context).getByProject(projectId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(`Could not read the game of project ${projectId}: ${reason}`);

    return [];
  }

  if (game === null) {
    return [];
  }

  const listed = await listOwnerBoards(config, game.gameKey);

  if (!listed.ok || !isPlainObject(listed.data) || !Array.isArray(listed.data.boards)) {
    return [];
  }

  return listed.data.boards
    .map((simpleBoard: unknown) => (isPlainObject(simpleBoard) ? simpleBoard.boardId : null))
    .filter((boardId): boardId is string => typeof boardId === 'string');
}
