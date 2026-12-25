/**
 * One project's leaderboards, their scores and the game's score key (supabase-game-backend T22, D19, D47).
 *
 *   GET  /api/projects/:id/backend/leaderboards?gameId=<id>                                  → LeaderboardsList
 *   POST { action: 'save', gameId, create, board: BoardForm }                                → BoardView
 *   POST { action: 'import', gameId, boards: BoardForm[] }                                    → BoardsImportAnswer
 *   POST { action: 'visibility', gameId, boardId, visibility: 'shown' | 'hidden' | 'archived' } → BoardView
 *   POST { action: 'new-season', gameId, boardId }                                           → { season }
 *   POST { action: 'entries', gameId, boardId, season?, page? }                               → BoardEntriesPage
 *   POST { action: 'remove-score', gameId, scoreId, reason? }                                 → { removed }
 *   POST { action: 'hide-player' | 'unhide-player', gameId, discordId }                       → { hidden }
 *   POST { action: 'score-key', gameId }                                                      → { scoreKey }
 *
 * GET and `entries` are views; every other POST is a change (a signed-in owner, Supabase access and an active plan).
 * Everything runs through the kit's service functions in the project's own Supabase (`codewrx_private.board_*`,
 * `score_remove`, `player_hide`, `player_unhide`, `score_key_create`), on the game ID from the project's settings,
 * and nothing of it is kept here (D16). The Management API hides the kit's own refusals, so this route checks every
 * field itself first and reads a board through the game's own rows, so one game can never touch another's.
 *
 * The score key is answered once, by `score-key`, and never again: Supabase keeps only its SHA-256. Making a new
 * one replaces the old one, which stops working at once.
 *
 * A new board may not take the ID of one of the game's simple leaderboards, which live in CODEWRX Player Services
 * (400 `board_id_taken`, codewrx-player-services D22). The owner route of the simple boards
 * (`api.projects.$projectId.player-services.ts`) reuses this file's form checks and view builders.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  BackendRefusal,
  backendErrorResponse,
  requireBackendRef,
  requireBackendRequest,
  sqlLiteral,
  withAccessCookie,
  type BackendRequest,
} from '~/lib/.server/game-backend/backend-request';
import {
  BOARD_ENTRIES_PAGE_SIZE,
  BOARD_CHOICES,
  requireBoardForm,
  requireBoardId,
  requireChoice,
  boardViewOf,
  boardEntryOf,
  countOf,
} from '~/lib/.server/game-backend/board-form';
import { listSimpleBoardIds, refuseSimpleBoardId } from '~/lib/.server/player-services/boards';
import { MAXIMUM_IMPORTED_BOARDS } from '~/lib/game-backend/board-import';
import { isValidGameId } from '~/lib/game-backend/game-id';

/** The longest reason for removing a score, in characters (`score_remove`). */
const MAXIMUM_REMOVAL_REASON_LENGTH = 200;

/** The highest page or season number asked for; far beyond any real game, it keeps the numbers small. */
const MAXIMUM_PAGE = 100000;

/** A Discord account id: digits only, as the kit requires. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** The kit's service function that lists boards, as `to_regprocedure` names it. */
const BOARD_LIST_SIGNATURE = 'codewrx_private.board_list(text)';

/** Which way a board ranks: `high` puts the greatest score first, `low` the smallest (a lap time). */
export type BoardSortOrder = 'high' | 'low';

/** How a board's scores are shown: a plain number, or a time in milliseconds. */
export type BoardScoreFormat = 'number' | 'time';

/** Which score of a player a board keeps: the best, the latest, or the total of all. */
export type BoardKeep = 'best' | 'latest' | 'total';

/** When a board starts a new season. */
export type BoardReset = 'never' | 'daily' | 'weekly' | 'monthly' | 'manual';

/** Casual: the game posts scores itself. Competitive: only scores the game server confirms count (D19). */
export type BoardKind = 'casual' | 'competitive';

/** Shown boards are listed; hidden ones are being prepared; archived ones are finished and take no scores. */
export type BoardVisibility = 'shown' | 'hidden' | 'archived';

/** A board's settings as the panel's form sends them. `boardId` never changes once the board exists. */
export interface BoardForm {
  boardId: string;
  name: string;
  sortOrder: BoardSortOrder;
  scoreFormat: BoardScoreFormat;
  keep: BoardKeep;

  /** The lowest score the board takes, or `null` for no limit. */
  minimumScore: number | null;

  /** The highest score the board takes, or `null` for no limit. */
  maximumScore: number | null;
  reset: BoardReset;
  kind: BoardKind;
}

/** One board as the panel shows it. */
export interface BoardView extends BoardForm {
  visibility: BoardVisibility;

  /** The current season, from 1. */
  season: number;

  /** When the board was made (ISO), or `null` when unknown. */
  createdAt: string | null;

  /** How many live scores the current season holds. */
  entries: number;
}

/** The GET answer: every board of the game, and when its score key was made. */
export interface LeaderboardsList {
  boards: BoardView[];

  /** When the game's score key was made (ISO), or `null` when it has none. */
  scoreKeyCreatedAt: string | null;
}

/** The answer of `import`: what happened to each board sent. */
export interface BoardsImportAnswer {
  /** The IDs of the boards made, in the order sent. */
  created: string[];

  /** The IDs the game already had. Those boards were left as they are. */
  skipped: string[];
}

/** One score of a board, as the panel shows it. */
export interface BoardEntry {
  /** The score's row id, what `remove-score` names. */
  id: number;

  /** Its rank (ties share one), or `null` for a hidden player's score. */
  rank: number | null;
  discordId: string;
  displayName: string;
  score: number;

  /** Whether the game server confirmed it (a Competitive board's scores always are). */
  confirmed: boolean;

  /** When it was achieved (ISO). */
  achievedAt: string | null;

  /** Whether the player is hidden from every board of the game. */
  hidden: boolean;
}

/** The answer of `entries`: one page of a board's live scores in one season, best first, hidden players last. */
export interface BoardEntriesPage {
  boardId: string;
  season: number;
  entries: BoardEntry[];

  /** How many live scores the season holds, on every page. */
  total: number;

  /** The page answered, from 1. */
  page: number;
  pageSize: number;
}

/** The answer of `score-key`: the new key, the only time it is ever shown. */
export interface ScoreKeyAnswer {
  scoreKey: string;
}

/** The body of a POST. */
interface LeaderboardsActionBody {
  action?: unknown;
  gameId?: unknown;
  create?: unknown;
  board?: unknown;
  boards?: unknown;
  boardId?: unknown;
  visibility?: unknown;
  season?: unknown;
  page?: unknown;
  scoreId?: unknown;
  reason?: unknown;
  discordId?: unknown;
}

/** A cell of a kit answer, before it is checked. */
type KitRecord = Record<string, unknown>;

/**
 * GET: every board of the game, read live, and when its score key was made.
 */
export async function loader(args: LoaderFunctionArgs) {
  try {
    const backend = await requireBackendRequest(args, 'view');
    const gameId = requireGameId(new URL(args.request.url).searchParams.get('gameId'));

    return withAccessCookie(json(await readBoardList(backend, gameId)), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * POST: one of the actions in the file header.
 */
export async function action(args: ActionFunctionArgs) {
  try {
    if (args.request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    const body = (await args.request.json().catch(() => ({}))) as LeaderboardsActionBody;

    // Reading a board's scores changes nothing, so it needs no more than the list does.
    const backend = await requireBackendRequest(args, body.action === 'entries' ? 'view' : 'change');
    const gameId = requireGameId(body.gameId);

    await requireLeaderboardsInstalled(backend, gameId);

    // One board ID lives in one place (codewrx-player-services D22): a new custom board may not take a simple one's.
    if (body.action === 'save' && body.create === true) {
      await refuseSimpleBoardId(backend.project.id, body.board, args.context);
    }

    return withAccessCookie(await answerAction(backend, gameId, body, args.context), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * Runs one POST action.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body.
 * @param context - The Remix load context.
 * @returns The JSON response.
 * @throws BackendRefusal (400 `action_unknown`, and each action's own).
 */
async function answerAction(
  backend: BackendRequest,
  gameId: string,
  body: LeaderboardsActionBody,
  context: unknown,
): Promise<Response> {
  switch (body.action) {
    case 'save':
      return json(await saveBoard(backend, gameId, body));
    case 'import':
      return json(
        await importBoards(backend, gameId, body.boards, await listSimpleBoardIds(backend.project.id, context)),
      );
    case 'visibility':
      return json(await setBoardVisibility(backend, gameId, body));
    case 'new-season':
      return json(await startNewSeason(backend, gameId, body));
    case 'entries':
      return json(await readBoardEntries(backend, gameId, body));
    case 'remove-score':
      return json(await removeScore(backend, gameId, body));
    case 'hide-player':
      return json(await setPlayerHidden(backend, gameId, body.discordId, true));
    case 'unhide-player':
      return json(await setPlayerHidden(backend, gameId, body.discordId, false));
    case 'score-key':
      // The key is in this one answer only: no cache may keep it.
      return json(await makeScoreKey(backend, gameId), { headers: { 'Cache-Control': 'no-store' } });
    default:
      throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
  }
}

/**
 * Reads every board of the game and when its score key was made, live from the project's Supabase.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @returns The list.
 * @throws BackendRefusal (409 `game_missing`, 409 `leaderboards_not_installed`).
 */
async function readBoardList(backend: BackendRequest, gameId: string): Promise<LeaderboardsList> {
  await requireLeaderboardsInstalled(backend, gameId);

  const answer = await runKitCall(backend, `codewrx_private.board_list(${sqlLiteral(gameId)})`);
  const boards = Array.isArray(answer?.boards) ? (answer.boards as KitRecord[]) : [];

  return {
    boards: boards.map(boardViewOf),
    scoreKeyCreatedAt: typeof answer?.scoreKeyCreatedAt === 'string' ? answer.scoreKeyCreatedAt : null,
  };
}

/**
 * Refuses when the game is not in its Supabase project, or the backend there predates leaderboards.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @throws BackendRefusal (409 `game_missing`, 409 `leaderboards_not_installed`).
 */
async function requireLeaderboardsInstalled(backend: BackendRequest, gameId: string): Promise<void> {
  const [row] = await backend.api.runSql(
    requireBackendRef(backend.project),
    `select exists (select 1 from codewrx_private.games as game where game.game_id = ${sqlLiteral(gameId)}) as has_game,
            to_regprocedure(${sqlLiteral(BOARD_LIST_SIGNATURE)}) is not null as has_boards`,
  );

  if (row?.has_game !== true) {
    throw new BackendRefusal(
      409,
      'game_missing',
      'This game is not in its Supabase project yet. Run Set up again in the Supabase section.',
    );
  }

  if (row.has_boards !== true) {
    throw new BackendRefusal(
      409,
      'leaderboards_not_installed',
      'Leaderboards are not in this Supabase project yet. Update the backend in the Supabase section.',
    );
  }
}

/**
 * Creates a board, or edits one. A new board's ID must be free, and an edited board must still exist, so a stale
 * form can neither overwrite another board nor bring a deleted one back.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body: `create` and `board`.
 * @returns The board as saved.
 * @throws BackendRefusal (400 `board_invalid`, 409 `board_exists`, 404 `board_missing`).
 */
async function saveBoard(backend: BackendRequest, gameId: string, body: LeaderboardsActionBody): Promise<BoardView> {
  const form = requireBoardForm(body.board);
  const isNew = body.create === true;
  const exists = await boardExists(backend, gameId, form.boardId);

  if (isNew && exists) {
    throw new BackendRefusal(409, 'board_exists', `This game already has a board with the ID "${form.boardId}".`);
  }

  if (!isNew && !exists) {
    throw new BackendRefusal(404, 'board_missing', 'That board is not in this game any more.');
  }

  const answer = await runKitCall(
    backend,
    `codewrx_private.board_save(${sqlLiteral(gameId)}, ${sqlLiteral(JSON.stringify(form))}::jsonb)`,
  );

  return boardViewOf(answer ?? {});
}

/**
 * Makes every board of a list the game does not have yet. A board it has is left alone, so importing a file again
 * never changes a board or its scores. All of them are made in one statement: when one fails, none is made.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param boards - The body's `boards`.
 * @param simpleBoardIds - The IDs of the game's simple boards, which no custom board may take.
 * @returns The boards made and the ones left alone.
 * @throws BackendRefusal (400 `board_invalid`, 400 `board_id_taken`), naming the board.
 */
async function importBoards(
  backend: BackendRequest,
  gameId: string,
  boards: unknown,
  simpleBoardIds: readonly string[],
): Promise<BoardsImportAnswer> {
  if (!Array.isArray(boards) || boards.length === 0 || boards.length > MAXIMUM_IMPORTED_BOARDS) {
    throw new BackendRefusal(400, 'board_invalid', `Import 1 to ${MAXIMUM_IMPORTED_BOARDS} boards at a time.`);
  }

  const forms = boards.map(requireImportedBoard);
  const boardIds = forms.map((form) => form.boardId);
  const repeatedId = boardIds.find((boardId, index) => boardIds.indexOf(boardId) !== index);
  const takenId = boardIds.find((boardId) => simpleBoardIds.includes(boardId));

  if (repeatedId !== undefined) {
    throw new BackendRefusal(400, 'board_invalid', `The list has the ID "${repeatedId}" more than once.`);
  }

  if (takenId !== undefined) {
    throw new BackendRefusal(
      400,
      'board_id_taken',
      `A simple leaderboard of this game already uses the ID "${takenId}". Pick another ID.`,
    );
  }

  // One literal a board: a whole list would be longer than `sqlLiteral` allows.
  const listedRows = forms.map((form, index) => `(${index}, ${sqlLiteral(JSON.stringify(form))}::jsonb)`);
  const rows = await backend.api.runSql(
    requireBackendRef(backend.project),
    `select codewrx_private.board_save(${sqlLiteral(gameId)}, listed.board) ->> 'boardId' as board_id
       from (values ${listedRows.join(', ')}) as listed (place, board)
      where not exists (select 1 from codewrx_private.boards as existing
                         where existing.game_id = ${sqlLiteral(gameId)}
                           and existing.board_id = listed.board ->> 'boardId')
      order by listed.place`,
  );
  const createdIds = new Set(rows.map((row) => row.board_id));

  return {
    created: boardIds.filter((boardId) => createdIds.has(boardId)),
    skipped: boardIds.filter((boardId) => !createdIds.has(boardId)),
  };
}

/**
 * Checks one board of an import.
 * @param board - The board as sent.
 * @returns The board.
 * @throws BackendRefusal (400 `board_invalid`), naming the board.
 */
function requireImportedBoard(board: unknown): BoardForm {
  try {
    return requireBoardForm(board);
  } catch (error) {
    if (!(error instanceof BackendRefusal)) {
      throw error;
    }

    const boardId = (board as KitRecord | null)?.boardId;
    const label = typeof boardId === 'string' ? `"${boardId}": ` : '';

    throw new BackendRefusal(400, 'board_invalid', `${label}${error.message}`);
  }
}

/**
 * Shows, hides or archives a board.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body: `boardId` and `visibility`.
 * @returns The board as saved.
 * @throws BackendRefusal (400 `board_invalid`, 404 `board_missing`).
 */
async function setBoardVisibility(
  backend: BackendRequest,
  gameId: string,
  body: LeaderboardsActionBody,
): Promise<BoardView> {
  const boardId = requireBoardId(body.boardId);
  const visibility = requireChoice(body.visibility, BOARD_CHOICES.visibility, 'Choose shown, hidden or archived.');
  const answer = await runBoardCall(
    backend,
    gameId,
    boardId,
    `codewrx_private.board_set_visibility(board.game_id, board.board_id, ${sqlLiteral(visibility)})`,
  );

  return boardViewOf(answer);
}

/**
 * Ends a board's season now and starts the next one.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body: `boardId`.
 * @returns The new season.
 * @throws BackendRefusal (400 `board_invalid`, 404 `board_missing`).
 */
async function startNewSeason(
  backend: BackendRequest,
  gameId: string,
  body: LeaderboardsActionBody,
): Promise<{ season: number }> {
  const boardId = requireBoardId(body.boardId);
  const answer = await runBoardCall(
    backend,
    gameId,
    boardId,
    'codewrx_private.board_new_season(board.game_id, board.board_id)',
  );

  return { season: countOf(answer.season) };
}

/**
 * Reads one page of a board's live scores in one season (the current one unless named).
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body: `boardId`, and `season` and `page` when wanted.
 * @returns The page.
 * @throws BackendRefusal (400 `board_invalid`, 404 `board_missing`).
 */
async function readBoardEntries(
  backend: BackendRequest,
  gameId: string,
  body: LeaderboardsActionBody,
): Promise<BoardEntriesPage> {
  const boardId = requireBoardId(body.boardId);
  const season = pageOrSeasonFrom(body.season);
  const page = pageOrSeasonFrom(body.page) ?? 1;
  const answer = await runBoardCall(
    backend,
    gameId,
    boardId,
    `codewrx_private.board_entries(board.game_id, board.board_id, ${season ?? 'null'}, ${page})`,
  );
  const entries = Array.isArray(answer.entries) ? (answer.entries as KitRecord[]) : [];

  return {
    boardId,
    season: countOf(answer.season),
    entries: entries.map(boardEntryOf),
    total: countOf(answer.total),
    page,
    pageSize: BOARD_ENTRIES_PAGE_SIZE,
  };
}

/**
 * Removes one live score of this game. `score_remove` takes no game ID, so the score is found through this game's
 * own rows first: a score of another game on the same Supabase project is never touched.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body: `scoreId`, and `reason` when given.
 * @returns Whether it was removed.
 * @throws BackendRefusal (400 `score_invalid`, 404 `score_missing`).
 */
async function removeScore(
  backend: BackendRequest,
  gameId: string,
  body: LeaderboardsActionBody,
): Promise<{ removed: boolean }> {
  const scoreId = wholeNumberFrom(body.scoreId);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

  if (scoreId === null) {
    throw new BackendRefusal(400, 'score_invalid', 'That score is not known.');
  }

  if (reason.length > MAXIMUM_REMOVAL_REASON_LENGTH) {
    throw new BackendRefusal(
      400,
      'score_invalid',
      `Give a reason of at most ${MAXIMUM_REMOVAL_REASON_LENGTH} characters.`,
    );
  }

  // The id is a checked whole number, so it goes into the query as a number.
  const [row] = await backend.api.runSql(
    requireBackendRef(backend.project),
    `select codewrx_private.score_remove(entry.id, ${sqlLiteral(reason)}) as answer
       from codewrx_private.scores as entry
      where entry.id = ${scoreId} and entry.game_id = ${sqlLiteral(gameId)} and entry.removed_at is null`,
  );

  if (row === undefined) {
    throw new BackendRefusal(404, 'score_missing', "That score is not on this game's boards any more.");
  }

  return { removed: (readJsonCell(row.answer) as KitRecord | null)?.removed === true };
}

/**
 * Hides a player from every board of the game, or brings them back. Their scores are kept either way.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param discordId - The body's `discordId`.
 * @param isHidden - `true` to hide, `false` to bring back.
 * @returns Whether the player is now hidden.
 * @throws BackendRefusal (400 `player_invalid`).
 */
async function setPlayerHidden(
  backend: BackendRequest,
  gameId: string,
  discordId: unknown,
  isHidden: boolean,
): Promise<{ hidden: boolean }> {
  if (typeof discordId !== 'string' || !DISCORD_ID_PATTERN.test(discordId)) {
    throw new BackendRefusal(400, 'player_invalid', 'That player is not known.');
  }

  const functionName = isHidden ? 'player_hide' : 'player_unhide';

  await runKitCall(backend, `codewrx_private.${functionName}(${sqlLiteral(gameId)}, ${sqlLiteral(discordId)})`);

  return { hidden: isHidden };
}

/**
 * Makes the game's score key, replacing the old one. Only its SHA-256 stays in Supabase; the key itself is in
 * this answer and nowhere else, and is never logged.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @returns The new key.
 * @throws BackendRefusal (502 `score_key_failed`) when the kit answers no key.
 */
async function makeScoreKey(backend: BackendRequest, gameId: string): Promise<ScoreKeyAnswer> {
  const answer = await runKitCall(backend, `codewrx_private.score_key_create(${sqlLiteral(gameId)})`);

  if (typeof answer?.scoreKey !== 'string' || answer.scoreKey.length === 0) {
    throw new BackendRefusal(502, 'score_key_failed', 'Supabase made no score key. Please try again.');
  }

  return { scoreKey: answer.scoreKey };
}

/**
 * Whether the game has a board with this ID.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param boardId - The checked board ID.
 * @returns `true` when it has.
 */
async function boardExists(backend: BackendRequest, gameId: string, boardId: string): Promise<boolean> {
  const [row] = await backend.api.runSql(
    requireBackendRef(backend.project),
    `select exists (select 1 from codewrx_private.boards as board
                     where board.game_id = ${sqlLiteral(gameId)} and board.board_id = ${sqlLiteral(boardId)}) as found`,
  );

  return row?.found === true;
}

/**
 * Runs one kit call on a board of this game, found through the game's own rows (`board` in `call`), so a missing
 * board is a clear 404 rather than the kit's hidden refusal.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param boardId - The checked board ID.
 * @param call - The call, naming the board's columns as `board.game_id` and `board.board_id`.
 * @returns The call's JSON answer.
 * @throws BackendRefusal (404 `board_missing`).
 */
async function runBoardCall(
  backend: BackendRequest,
  gameId: string,
  boardId: string,
  call: string,
): Promise<KitRecord> {
  const [row] = await backend.api.runSql(
    requireBackendRef(backend.project),
    `select ${call} as answer from codewrx_private.boards as board
      where board.game_id = ${sqlLiteral(gameId)} and board.board_id = ${sqlLiteral(boardId)}`,
  );

  if (row === undefined) {
    throw new BackendRefusal(404, 'board_missing', 'That board is not in this game any more.');
  }

  return (readJsonCell(row.answer) as KitRecord | null) ?? {};
}

/**
 * Runs one kit call and reads its JSON answer.
 * @param backend - The guarded request.
 * @param call - The call, e.g. `codewrx_private.board_list('kart')`.
 * @returns The answer, or `null` when it is not JSON.
 */
async function runKitCall(backend: BackendRequest, call: string): Promise<KitRecord | null> {
  const [row] = await backend.api.runSql(requireBackendRef(backend.project), `select ${call} as answer`);

  return readJsonCell(row?.answer) as KitRecord | null;
}

/**
 * A whole number from 1, from a body field, e.g. a score's row id.
 * @param value - The field.
 * @returns The number, or `null` when it is none.
 */
function wholeNumberFrom(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return null;
  }

  return value;
}

/**
 * A page or season number from a body field: a whole number from 1, at most `MAXIMUM_PAGE`.
 * @param value - The field.
 * @returns The number, or `null` when it is none.
 */
function pageOrSeasonFrom(value: unknown): number | null {
  const number = wholeNumberFrom(value);

  return number === null ? null : Math.min(number, MAXIMUM_PAGE);
}

/**
 * Reads a `jsonb` cell: Supabase answers it as JSON, some drivers as text.
 * @param value - The cell.
 * @returns The value, or `null` when it is not JSON.
 */
function readJsonCell(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value ?? null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * The game ID a request names, checked.
 * @param gameId - The query's or body's `gameId`.
 * @returns The game ID.
 * @throws BackendRefusal (400 `game_id_invalid`).
 */
function requireGameId(gameId: unknown): string {
  if (typeof gameId !== 'string' || !isValidGameId(gameId)) {
    throw new BackendRefusal(400, 'game_id_invalid', 'This project has no valid game ID.');
  }

  return gameId;
}
