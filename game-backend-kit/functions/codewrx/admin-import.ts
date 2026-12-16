/**
 * `POST /admin/import` (D18, D50): brings one game of a Discord Game Server export file into a game of this
 * backend, through `codewrx_private.import_game_data` (one transaction: all of it or nothing).
 *
 * Body: `{ gameId, file, sourceGameId?, boardKinds?, dryRun? }`. `file` is the export file as the game server wrote
 * it (`{ format: 'discord-game-server-export', version: 1, exportedAt, serverVersion, games }`); `sourceGameId`
 * picks its game (else the file's only game, else the game with this `gameId`). `boardKinds` answers, per board id,
 * whether a board that took both game-sent and confirmed scores becomes `casual` or `competitive`. `dryRun` answers
 * the same report and writes nothing. The file is read, passed on and dropped: nothing keeps a copy.
 *
 * Answers `{ ok: true, report }` (`import_game_data`'s report, plus `sourceGameId`). Refusals: `invalid_request`,
 * `file_too_large` (over 50 MB), `invalid_file` (damaged, or not an export file), `newer_file` (a version after 1),
 * `game_not_in_file` (400), `not_found` (no such game here, 404), `board_kind_required` (409).
 */
import { answerOk, HTTP_STATUS, refuse, type RouteAnswer } from './answers';
import { callKitService, gameIdOf, refuseKitCode } from './admin-products';
import type { FunctionEnvironment } from './environment';

/** The largest export file the panel brings over, in bytes (50 MB). */
export const MAXIMUM_IMPORT_FILE_BYTES = 50 * 1024 * 1024;

/** The request around the file (`gameId`, `boardKinds` …) may add this much. */
const ENVELOPE_BYTES = 64 * 1024;

/** The export file's format name and the one version this kit reads (D50). */
const EXPORT_FORMAT = 'discord-game-server-export';
const EXPORT_VERSION = 1;

/** A board id as the game server writes it. */
const SOURCE_BOARD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The answers a board kind question takes. */
const BOARD_KINDS = new Set(['casual', 'competitive']);

/** The status of each refusal this route adds to the database's. */
const IMPORT_REFUSAL_STATUS: Record<string, number> = {
  invalid_file: HTTP_STATUS.badRequest,
  newer_file: HTTP_STATUS.badRequest,
  game_not_in_file: HTTP_STATUS.badRequest,
  board_kind_required: 409,
  file_too_large: 413,
};

/**
 * Handles `POST /admin/import`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns The report, or a refusal.
 */
export async function importGameData(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readImportBody(request);

  if (body === 'too_large') {
    return refuseImport('file_too_large');
  }

  const gameId = gameIdOf(body);
  const boardKinds = boardKindsOf(body?.boardKinds);
  const dryRun = body?.dryRun === undefined ? false : body.dryRun;

  if (!body || !gameId || boardKinds === null || typeof dryRun !== 'boolean') {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const picked = pickGame(body.file, body.sourceGameId, gameId);

  if (typeof picked === 'string') {
    return refuseImport(picked);
  }

  const imported = await callKitService<Record<string, unknown>>(environment, 'import_game_data', {
    game_id: gameId,
    payload: { format: EXPORT_FORMAT, version: EXPORT_VERSION, game: picked.game },
    board_kinds: boardKinds,
    dry_run: dryRun,
  });

  if (!imported.ok) {
    return refuseImport(imported.code);
  }

  return answerOk({ report: { ...imported.data, sourceGameId: picked.sourceGameId } });
}

/**
 * The request body, read up to the size limit.
 *
 * @param request - The request.
 * @returns The JSON object, `too_large`, or `null` when it is not a JSON object.
 */
async function readImportBody(request: Request): Promise<Record<string, unknown> | 'too_large' | null> {
  const limit = MAXIMUM_IMPORT_FILE_BYTES + ENVELOPE_BYTES;
  const declared = Number(request.headers.get('content-length') ?? '0');

  if (declared > limit) {
    return 'too_large';
  }

  const text = await request.text().catch(() => '');

  if (text.length > limit) {
    return 'too_large';
  }

  try {
    const value: unknown = JSON.parse(text);

    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The board kind answers: `{ <board id>: 'casual' | 'competitive' }`.
 *
 * @param value - The body's `boardKinds`.
 * @returns The answers (empty when none were sent), or `null` when one is not allowed.
 */
function boardKindsOf(value: unknown): Record<string, string> | null {
  if (value === undefined || value === null) {
    return {};
  }

  if (typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const answers: Record<string, string> = {};

  for (const [boardId, kind] of Object.entries(value)) {
    if (!SOURCE_BOARD_ID_PATTERN.test(boardId) || typeof kind !== 'string' || !BOARD_KINDS.has(kind)) {
      return null;
    }

    answers[boardId] = kind;
  }

  return answers;
}

/**
 * The game of the file to bring over.
 *
 * @param file - The export file.
 * @param sourceGameId - The game the panel picked, if any.
 * @param gameId - This backend's game (used when the file has a game of the same id).
 * @returns The game and its id in the file, or a refusal reason.
 */
function pickGame(
  file: unknown,
  sourceGameId: unknown,
  gameId: string,
): { game: Record<string, unknown>; sourceGameId: string } | string {
  if (typeof file !== 'object' || file === null || Array.isArray(file)) {
    return 'invalid_file';
  }

  const { format, version, games } = file as Record<string, unknown>;

  if (format !== EXPORT_FORMAT) {
    return 'invalid_file';
  }

  if (typeof version === 'number' && version > EXPORT_VERSION) {
    return 'newer_file';
  }

  if (version !== EXPORT_VERSION || !Array.isArray(games)) {
    return 'invalid_file';
  }

  const fileGames = games.filter(
    (game): game is Record<string, unknown> =>
      typeof game === 'object' && game !== null && typeof (game as Record<string, unknown>).gameId === 'string',
  );

  if (fileGames.length !== games.length) {
    return 'invalid_file';
  }

  const wanted = typeof sourceGameId === 'string' && sourceGameId.length > 0 ? sourceGameId : null;
  const game = wanted
    ? fileGames.find((candidate) => candidate.gameId === wanted)
    : fileGames.length === 1
      ? fileGames[0]
      : fileGames.find((candidate) => candidate.gameId === gameId);

  return game ? { game, sourceGameId: String(game.gameId) } : 'game_not_in_file';
}

/**
 * The refusal of an import reason, with its status.
 *
 * @param code - The reason.
 * @returns The answer.
 */
function refuseImport(code: string): RouteAnswer {
  const status = IMPORT_REFUSAL_STATUS[code];

  return status ? refuse(status, code) : refuseKitCode(code);
}
