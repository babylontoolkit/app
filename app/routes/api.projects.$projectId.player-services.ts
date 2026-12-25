/**
 * One project's CODEWRX Player Services, for its owner (codewrx-player-services D8, D14, D19, D22;
 * game-services-gate D4, D5).
 *
 *   GET  /api/projects/:id/player-services                                    → PlayerServicesStatus
 *   POST { action: 'ensure', title? }                                         → PlayerServicesStatus
 *   POST { action: 'game-name', title }                                       → PlayerServicesStatus
 *   POST { action: 'addresses', addresses: string[] }                         → PlayerServicesStatus
 *   POST { action: 'game-services', enabled: boolean }                        → GameServicesAnswer
 *   POST { action: 'list' }                                                   → LeaderboardsList
 *   POST { action: 'save', create, board: BoardForm }                         → BoardView
 *   POST { action: 'visibility', boardId, visibility }                        → BoardView
 *   POST { action: 'entries', boardId, season, page }                         → BoardEntriesPage
 *   POST { action: 'hide-player' | 'unhide-player', discordId }               → { hidden }
 *   POST { action: 'remove-score', scoreId, reason }                          → { removed }
 *   POST { action: 'sync-boards', boards: unknown[], takenBoardIds: string[] } → SimpleBoardSyncAnswer
 *
 * Every route needs the signed-in, verified owner of the project (404 for anyone else) and nothing more: no
 * Supabase access, because the game's sign-in settings live in the platform's registry and its simple leaderboards
 * in the Player Services store, and no active plan, so a developer can always put their own game in order.
 *
 * The board actions carry the names and bodies of the Game Backend's leaderboards route
 * (`api.projects.$projectId.backend.leaderboards.ts`) and answer the same shapes, so the panel's cards work on
 * either home. A simple board is always Casual and never resets, a game has at most five that are not archived,
 * and seasons and score keys need a Game Backend.
 *
 * `game-services` records the project's gate as the App Builder read it from `src/config/game-backend.json`
 * (`"enabled"`): a game whose gate is off is left out of `GET /api/game-backend/projects`. It takes a strict boolean
 * and never makes the game in the store. `ensure` turns the gate back on. Browser sign-in is always CODEWRX, so
 * there is no sign-in choice to make here.
 *
 * `sync-boards` makes the game's simple boards match the `defaultLeaderboards` list of its settings file
 * (SIMPLE_LEADERBOARD.md): the browser sends the list as the file holds it, and the route checks it again, so a
 * stale or hand-made body can do no more than the panel could.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  BackendRefusal,
  backendErrorResponse,
  requireBackendProject,
  type BackendProject,
} from '~/lib/.server/game-backend/backend-request';
import { readPlayerServicesStatus } from '~/lib/.server/game-backend/status';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { readPlayerServicesConfig, type PlayerServicesConfig } from '~/lib/.server/player-services/config';
import {
  ensureGameOfProject,
  getPlayerServicesGameStore,
  recordGameServicesGate,
  type PlayerServicesGamePatch,
} from '~/lib/.server/player-services/games';
import { MAXIMUM_RETURN_ADDRESSES, returnOriginOf } from '~/lib/.server/player-services/return-addresses';
import {
  listOwnerBoards,
  readSimpleBoardEntries,
  removeSimpleScore,
  saveSimpleBoard,
  setSimpleBoardVisibility,
  setSimplePlayerHidden,
} from '~/lib/.server/player-services/store';
import type { StoreResult } from '~/lib/.server/player-services/store-client';
import type { PlayerServicesStatus } from '~/lib/game-backend/project-settings';
import {
  automaticBoardArchivedMessage,
  TOTAL_NEEDS_BACKEND_TEXT,
  boardIdOfStep,
  checkSimpleBoards,
  outcomeOfStep,
  planSimpleBoardSync,
  type SimpleBoardSyncOutcome,
  type SimpleBoardSyncResult,
  type SimpleBoardSyncStep,
} from '~/lib/game-backend/simple-boards';
import {
  BOARD_CHOICES,
  BOARD_ENTRIES_PAGE_SIZE,
  boardEntryOf,
  boardViewOf,
  requireBoardForm,
  requireBoardId,
} from '~/lib/.server/game-backend/board-form';
import type {
  BoardEntriesPage,
  BoardView,
  BoardVisibility,
  LeaderboardsList,
} from '~/routes/api.projects.$projectId.backend.leaderboards';

/** The longest name of a game on the sign-in question, in characters. */
const MAXIMUM_GAME_TITLE_LENGTH = 80;

/** The longest reason for removing a score, in characters (the kit's `score_remove`). */
const MAXIMUM_REMOVAL_REASON_LENGTH = 200;

/** The highest page or season number asked for; far beyond any real game, it keeps the numbers small. */
const MAXIMUM_PAGE = 100000;

/** A Discord account id: digits only, as the kit requires. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** What a store refusal of a board action says to the developer, by the store's code. */
const STORE_REFUSALS: Readonly<Record<string, { statusCode: number; reason: string; message: string }>> = {
  limit_reached: {
    statusCode: 400,
    reason: 'limit_reached',
    message: 'A game has at most 5 simple leaderboards. Add more in a Game Backend.',
  },
  competitive_board: {
    statusCode: 400,
    reason: 'competitive_board',
    message: 'Simple leaderboards are Casual. A Competitive board needs a Game Backend.',
  },
  invalid_request: {
    statusCode: 400,
    reason: 'invalid_request',
    message: "Check the board's ID, name and limits.",
  },
  score_missing: {
    statusCode: 404,
    reason: 'score_missing',
    message: "That score is not on this game's boards any more.",
  },
  not_found: {
    statusCode: 404,
    reason: 'board_missing',
    message: 'That board is not in this game any more.',
  },
};

/** The body of a POST. */
interface PlayerServicesActionBody {
  action?: unknown;
  title?: unknown;
  addresses?: unknown;
  enabled?: unknown;
  create?: unknown;
  board?: unknown;
  boardId?: unknown;
  visibility?: unknown;
  season?: unknown;
  page?: unknown;
  discordId?: unknown;
  scoreId?: unknown;
  reason?: unknown;
  boards?: unknown;
  takenBoardIds?: unknown;
}

/** What `game-services` answers: the gate as the registry now holds it. */
export interface GameServicesAnswer {
  gameServicesEnabled: boolean;
}

/** What `sync-boards` answers: one result per listed board, and for an archived automatic board. */
export interface SimpleBoardSyncAnswer {
  results: SimpleBoardSyncResult[];
}

/** The longest `defaultLeaderboards` list the route reads; a longer one is refused whole, without reading its entries. */
const MAXIMUM_SYNC_LIST_LENGTH = 50;

/** What a refused step reports, by the refusal's reason. */
const STEP_REFUSAL_OUTCOMES: Readonly<Record<string, SimpleBoardSyncOutcome>> = {
  limit_reached: 'limit_reached',
  competitive_board: 'competitive_board',
  board_invalid: 'board_invalid',
  invalid_request: 'board_invalid',
};

/** What an action needs to know about the request: who asks, for which project, and where the app is served. */
interface OwnerRequest {
  owner: BackendProject;
  context: unknown;

  /** The App Builder's own address for this request; games call its origin. */
  appUrl: string;
}

/** A project's game in the store, ready for a board action. */
interface StoreGame {
  config: PlayerServicesConfig;
  gameKey: string;
}

/** One entry of a kit answer, before it is checked. */
type KitRecord = Record<string, unknown>;

/**
 * GET: the project's Player Services. The first read makes the project's game key.
 */
export async function loader(args: LoaderFunctionArgs) {
  try {
    return json(await readStatus(await ownerRequestOf(args)));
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

    const ownerRequest = await ownerRequestOf(args);
    const body = (await args.request.json().catch(() => ({}))) as PlayerServicesActionBody;

    return json(await answerAction(ownerRequest, body));
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * The route's two walls: a verified session, then ownership (404 for someone else's or a deleted project).
 * @param args - The route arguments.
 * @returns Who asks, for which project.
 */
async function ownerRequestOf(args: LoaderFunctionArgs | ActionFunctionArgs): Promise<OwnerRequest> {
  const owner = await requireBackendProject({ request: args.request, params: args.params, context: args.context });

  return { owner, context: args.context, appUrl: appUrlForRequest(args.request, args.context) };
}

/**
 * Runs one POST action.
 * @param ownerRequest - The guarded request.
 * @param body - The POST body.
 * @returns What the action answers, as the file header lists it.
 * @throws BackendRefusal (400 `action_unknown`, and each action's own).
 */
async function answerAction(ownerRequest: OwnerRequest, body: PlayerServicesActionBody): Promise<unknown> {
  switch (body.action) {
    case 'ensure':
      return ensureGame(ownerRequest, body);
    case 'game-name':
      return updateGame(ownerRequest, { title: requireGameTitle(body.title) });
    case 'addresses':
      return updateGame(ownerRequest, { returnAddresses: requireReturnAddresses(body.addresses) });
    case 'game-services':
      return recordGate(ownerRequest, requireGateValue(body.enabled));
    case 'list':
      return listBoards(await requireStoreGame(ownerRequest));
    case 'save':
      return saveBoard(await requireStoreGame(ownerRequest), body);
    case 'visibility':
      return setBoardVisibility(await requireStoreGame(ownerRequest), body);
    case 'entries':
      return readBoardEntries(await requireStoreGame(ownerRequest), body);
    case 'hide-player':
      return setPlayerHidden(await requireStoreGame(ownerRequest), body.discordId, true);
    case 'unhide-player':
      return setPlayerHidden(await requireStoreGame(ownerRequest), body.discordId, false);
    case 'remove-score':
      return removeScore(await requireStoreGame(ownerRequest), body);
    case 'sync-boards':
      return syncBoards(await requireStoreGame(ownerRequest), body);
    case 'new-season':
    case 'score-key':
      throw new BackendRefusal(400, 'needs_game_backend', 'Seasons and score keys need a Game Backend.');
    default:
      throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
  }
}

/**
 * Reads the project's current Player Services.
 * @param ownerRequest - The guarded request.
 * @returns The status.
 * @throws BackendRefusal (503 `player_services_unavailable`) when the registry or the plan could not be read.
 */
async function readStatus(ownerRequest: OwnerRequest): Promise<PlayerServicesStatus> {
  const { user, project } = ownerRequest.owner;
  const status = await readPlayerServicesStatus(project, user, ownerRequest.appUrl, ownerRequest.context, Date.now());

  if (status === null) {
    throw new BackendRefusal(
      503,
      'player_services_unavailable',
      'CODEWRX Player Services could not be read. Please try again.',
    );
  }

  return status;
}

/**
 * Makes the project's game when it has none, naming it when a title is given and the game has no name yet, and
 * turns its game-services gate on: the App Builder asks for the key only while the project's file has the gate on.
 * @param ownerRequest - The guarded request.
 * @param body - The POST body: `title`, optional.
 * @returns The status.
 */
async function ensureGame(ownerRequest: OwnerRequest, body: PlayerServicesActionBody): Promise<PlayerServicesStatus> {
  const { user, project } = ownerRequest.owner;
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, MAXIMUM_GAME_TITLE_LENGTH) : undefined;
  const game = await ensureGameOfProject(project, user, ownerRequest.context, { title });

  if (!game.gameServicesEnabled) {
    await getPlayerServicesGameStore(ownerRequest.context).update(game.gameKey, { gameServicesEnabled: true });
  }

  return readStatus(ownerRequest);
}

/**
 * Records the project's game-services gate. Never makes the game in the store, so a gate-off project costs
 * CODEWRX nothing beyond its registry row.
 * @param ownerRequest - The guarded request.
 * @param isEnabled - The checked gate.
 * @returns The gate as recorded.
 */
async function recordGate(ownerRequest: OwnerRequest, isEnabled: boolean): Promise<GameServicesAnswer> {
  const { user, project } = ownerRequest.owner;
  const game = await recordGameServicesGate(project, user, ownerRequest.context, isEnabled);

  return { gameServicesEnabled: game.gameServicesEnabled };
}

/**
 * Changes fields of the project's game in the registry.
 * @param ownerRequest - The guarded request.
 * @param patch - The checked fields to change.
 * @returns The status after the change.
 */
async function updateGame(ownerRequest: OwnerRequest, patch: PlayerServicesGamePatch): Promise<PlayerServicesStatus> {
  const { user, project } = ownerRequest.owner;
  const game = await ensureGameOfProject(project, user, ownerRequest.context);

  await getPlayerServicesGameStore(ownerRequest.context).update(game.gameKey, patch);

  return readStatus(ownerRequest);
}

/**
 * The name players see on the sign-in question, checked.
 * @param title - The body's `title`.
 * @returns The trimmed name.
 * @throws BackendRefusal (400 `invalid_request`) unless it is 1 to 80 characters.
 */
function requireGameTitle(title: unknown): string {
  const trimmedTitle = typeof title === 'string' ? title.trim() : '';

  if (trimmedTitle.length === 0 || trimmedTitle.length > MAXIMUM_GAME_TITLE_LENGTH) {
    throw new BackendRefusal(
      400,
      'invalid_request',
      `Give the game a name of 1 to ${MAXIMUM_GAME_TITLE_LENGTH} characters.`,
    );
  }

  return trimmedTitle;
}

/**
 * The developer's return addresses, each checked and kept as its origin, each once.
 * @param addresses - The body's `addresses`.
 * @returns The origins, e.g. `https://play.example.com` for `https://play.example.com/x`.
 * @throws BackendRefusal (400 `address_invalid`, naming the address) for an address that is not `https://…` or
 *   `http://localhost:<port>`, and for more than 50.
 */
function requireReturnAddresses(addresses: unknown): string[] {
  const givenAddresses: unknown[] = Array.isArray(addresses) ? addresses : [];

  if (givenAddresses.length > MAXIMUM_RETURN_ADDRESSES) {
    throw new BackendRefusal(400, 'address_invalid', `Name at most ${MAXIMUM_RETURN_ADDRESSES} addresses.`);
  }

  return [...new Set(givenAddresses.map(requireReturnOrigin))];
}

/**
 * One return address, checked.
 * @param address - The address as the developer typed it.
 * @returns Its origin.
 * @throws BackendRefusal (400 `address_invalid`, naming it).
 */
function requireReturnOrigin(address: unknown): string {
  const origin = returnOriginOf(address);

  if (origin === null) {
    throw new BackendRefusal(
      400,
      'address_invalid',
      'An address must start with https:// or be http://localhost:<port>.',
      { address: typeof address === 'string' ? address : String(address) },
    );
  }

  return origin;
}

/**
 * The game-services gate a body names, checked: a strict boolean, as the settings file's `enabled` is read.
 * @param enabled - The body's `enabled`.
 * @returns The gate.
 * @throws BackendRefusal (400 `invalid_request`) for anything that is not `true` or `false`.
 */
function requireGateValue(enabled: unknown): boolean {
  if (typeof enabled !== 'boolean') {
    throw new BackendRefusal(400, 'invalid_request', 'Say whether game services are on with true or false.');
  }

  return enabled;
}

/**
 * The project's game in the store, made there now when that was still owed.
 * @param ownerRequest - The guarded request.
 * @returns The settings and the game key every board action needs.
 * @throws BackendRefusal (503 `not_set_up`) when this server has no Player Services settings; (502
 *   `store_unreachable`) when the game could not be made in the store.
 */
async function requireStoreGame(ownerRequest: OwnerRequest): Promise<StoreGame> {
  const config = readPlayerServicesConfig(ownerRequest.context);

  if (config === null) {
    throw new BackendRefusal(503, 'not_set_up', 'CODEWRX Player Services are not set up on this server yet.');
  }

  const { user, project } = ownerRequest.owner;
  const game = await ensureGameOfProject(project, user, ownerRequest.context);

  if (game.storeReadyAt === null) {
    throw storeUnreachable();
  }

  return { config, gameKey: game.gameKey };
}

/**
 * Every simple board of the game: shown, hidden and archived.
 * @param storeGame - The game in the store.
 * @returns The list. A simple board has no score key, so `scoreKeyCreatedAt` is always `null`.
 */
async function listBoards(storeGame: StoreGame): Promise<LeaderboardsList> {
  return { boards: await readBoardViews(storeGame), scoreKeyCreatedAt: null };
}

/**
 * Creates a simple board, or edits one. A new board's ID must be free, and an edited board must still exist, so a
 * stale form can neither overwrite another board nor bring a missing one back.
 * @param storeGame - The game in the store.
 * @param body - The POST body: `create` and `board`.
 * @returns The board as saved: always Casual, never reset.
 * @throws BackendRefusal (400 `board_invalid`, 409 `board_exists`, 404 `board_missing`, 400 `limit_reached`,
 *   400 `competitive_board`).
 */
async function saveBoard(storeGame: StoreGame, body: PlayerServicesActionBody): Promise<BoardView> {
  const form = requireBoardForm(body.board);

  if (form.keep === 'total') {
    throw new BackendRefusal(400, 'board_invalid', TOTAL_NEEDS_BACKEND_TEXT);
  }

  const isNew = body.create === true;
  const existingBoards = await readBoardViews(storeGame);
  const exists = existingBoards.some((existingBoard) => existingBoard.boardId === form.boardId);

  if (isNew && exists) {
    throw new BackendRefusal(409, 'board_exists', `This game already has a board with the ID "${form.boardId}".`);
  }

  if (!isNew && !exists) {
    throw new BackendRefusal(404, 'board_missing', 'That board is not in this game any more.');
  }

  const saved = await saveSimpleBoard(storeGame.config, storeGame.gameKey, { ...form });

  return boardViewOf(recordOf(storeDataOf(saved)));
}

/**
 * Shows, hides or archives a simple board. Archiving deletes the board's scores (the store does it).
 * @param storeGame - The game in the store.
 * @param body - The POST body: `boardId` and `visibility`.
 * @returns The board as saved.
 * @throws BackendRefusal (400 `board_invalid`, 404 `board_missing`, 400 `limit_reached` when an archived board
 *   would come back as a sixth).
 */
async function setBoardVisibility(storeGame: StoreGame, body: PlayerServicesActionBody): Promise<BoardView> {
  const boardId = requireBoardId(body.boardId);
  const visibility = requireVisibility(body.visibility);
  const saved = await setSimpleBoardVisibility(storeGame.config, { gameKey: storeGame.gameKey, boardId, visibility });

  return boardViewOf(recordOf(storeDataOf(saved)));
}

/**
 * Reads one page of a simple board's live scores in one season (the current one unless named).
 * @param storeGame - The game in the store.
 * @param body - The POST body: `boardId`, and `season` and `page` when wanted.
 * @returns The page.
 * @throws BackendRefusal (400 `board_invalid`, 404 `board_missing`).
 */
async function readBoardEntries(storeGame: StoreGame, body: PlayerServicesActionBody): Promise<BoardEntriesPage> {
  const boardId = requireBoardId(body.boardId);
  const season = pageOrSeasonFrom(body.season);
  const page = pageOrSeasonFrom(body.page) ?? 1;
  const read = await readSimpleBoardEntries(storeGame.config, { gameKey: storeGame.gameKey, boardId, season, page });
  const answer = recordOf(storeDataOf(read));
  const entries: unknown[] = Array.isArray(answer.entries) ? answer.entries : [];

  return {
    boardId,
    season: numberOf(answer.season),
    entries: entries.map((entry) => boardEntryOf(recordOf(entry))),
    total: numberOf(answer.total),
    page,
    pageSize: BOARD_ENTRIES_PAGE_SIZE,
  };
}

/**
 * Hides a player from every simple board of the game, or brings them back. Their scores are kept either way.
 * @param storeGame - The game in the store.
 * @param discordId - The body's `discordId`.
 * @param isHidden - `true` to hide, `false` to bring back.
 * @returns Whether the player is now hidden.
 * @throws BackendRefusal (400 `player_invalid`).
 */
async function setPlayerHidden(
  storeGame: StoreGame,
  discordId: unknown,
  isHidden: boolean,
): Promise<{ hidden: boolean }> {
  if (typeof discordId !== 'string' || !DISCORD_ID_PATTERN.test(discordId)) {
    throw new BackendRefusal(400, 'player_invalid', 'That player is not known.');
  }

  storeDataOf(await setSimplePlayerHidden(storeGame.config, { gameKey: storeGame.gameKey, discordId, isHidden }));

  return { hidden: isHidden };
}

/**
 * Removes one live score of this game. The store finds the score through the game's own rows, so a score of
 * another developer's game is never touched.
 * @param storeGame - The game in the store.
 * @param body - The POST body: `scoreId`, and `reason` when given.
 * @returns `{ removed: true }`.
 * @throws BackendRefusal (400 `score_invalid`, 404 `score_missing`).
 */
async function removeScore(storeGame: StoreGame, body: PlayerServicesActionBody): Promise<{ removed: true }> {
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

  storeDataOf(await removeSimpleScore(storeGame.config, { gameKey: storeGame.gameKey, scoreId, reason }));

  return { removed: true };
}

/**
 * Makes the game's simple boards match the list of its settings file. Each step stands alone: a refused step is
 * reported and the next one still runs, so one bad board never holds back the others.
 * @param storeGame - The game in the store.
 * @param body - The POST body: `boards` as the file lists them, and `takenBoardIds`, the custom boards' IDs.
 * @returns One result per listed board (and per refused entry), and one for an archived `high-scores`.
 * @throws BackendRefusal (400 `board_invalid`) for a body without a list; (502 `store_unreachable`) when the
 *   game's boards could not be read.
 */
async function syncBoards(storeGame: StoreGame, body: PlayerServicesActionBody): Promise<SimpleBoardSyncAnswer> {
  if (!Array.isArray(body.boards) || body.boards.length > MAXIMUM_SYNC_LIST_LENGTH) {
    throw new BackendRefusal(400, 'board_invalid', 'Send the defaultLeaderboards list of the settings file.');
  }

  const takenBoardIds = Array.isArray(body.takenBoardIds)
    ? body.takenBoardIds.filter((boardId): boardId is string => typeof boardId === 'string')
    : [];
  const checked = checkSimpleBoards(body.boards, takenBoardIds);
  const results: SimpleBoardSyncResult[] = checked.problems.map((problem) => ({
    boardId: problem.boardId,
    outcome: problem.reason,
    message: problem.message,
  }));

  if (checked.boards.length === 0) {
    return { results };
  }

  const plan = planSimpleBoardSync(checked.boards, await readBoardViews(storeGame));
  const stepResults = new Map<string, SimpleBoardSyncResult>();

  for (const step of plan.steps) {
    const boardId = boardIdOfStep(step);
    const result = await runSyncStep(storeGame, step);

    /*
     * A board's first step names what happened to it (shown again, then updated, reads as shown again); a refusal
     * always wins, because the board is not as listed.
     */
    if (!stepResults.has(boardId) || !isSuccessfulOutcome(result.outcome)) {
      stepResults.set(boardId, result);
    }
  }

  return { results: [...results, ...stepResults.values(), ...plan.results] };
}

/**
 * Runs one step of the sync.
 * @param storeGame - The game in the store.
 * @param step - The step.
 * @returns What it did, or why it was refused.
 */
async function runSyncStep(storeGame: StoreGame, step: SimpleBoardSyncStep): Promise<SimpleBoardSyncResult> {
  const boardId = boardIdOfStep(step);

  try {
    if (step.kind === 'create' || step.kind === 'update') {
      storeDataOf(
        await saveSimpleBoard(storeGame.config, storeGame.gameKey, { ...step.board, reset: 'never', kind: 'casual' }),
      );
    } else {
      const visibility: BoardVisibility = step.kind === 'archive' ? 'archived' : 'shown';

      storeDataOf(
        await setSimpleBoardVisibility(storeGame.config, { gameKey: storeGame.gameKey, boardId, visibility }),
      );
    }
  } catch (error) {
    if (!(error instanceof BackendRefusal)) {
      throw error;
    }

    const outcome = STEP_REFUSAL_OUTCOMES[error.reason] ?? 'unreachable';
    const message =
      outcome === 'limit_reached'
        ? `"${boardId}" was not made: a game has at most 5 simple boards that are not archived. Archive one in Backend ▸ Leaderboards, or take one out of defaultLeaderboards.`
        : `"${boardId}": ${error.message}`;

    return { boardId, outcome, message };
  }

  const outcome = outcomeOfStep(step);

  return { boardId, outcome, message: outcome === 'archived' ? automaticBoardArchivedMessage() : null };
}

/**
 * Whether a step's outcome means it worked.
 * @param outcome - The outcome.
 * @returns True for a change that was made.
 */
function isSuccessfulOutcome(outcome: SimpleBoardSyncOutcome): boolean {
  return outcome === 'created' || outcome === 'updated' || outcome === 'shown_again' || outcome === 'archived';
}

/**
 * Reads every simple board of the game from the store.
 * @param storeGame - The game in the store.
 * @returns The boards as the panel shows them.
 * @throws BackendRefusal (502 `store_unreachable`).
 */
async function readBoardViews(storeGame: StoreGame): Promise<BoardView[]> {
  const listed = recordOf(storeDataOf(await listOwnerBoards(storeGame.config, storeGame.gameKey)));
  const boards: unknown[] = Array.isArray(listed.boards) ? listed.boards : [];

  return boards.map((board) => boardViewOf(recordOf(board)));
}

/**
 * The data of a store call, or the refusal its code stands for.
 * @param result - What the store answered.
 * @returns The data.
 * @throws BackendRefusal with the sentence of the store's code (`STORE_REFUSALS`); (502 `store_unreachable`) for
 *   any other code.
 */
function storeDataOf(result: StoreResult<unknown>): unknown {
  if (result.ok) {
    return result.data;
  }

  const refusal = STORE_REFUSALS[result.code];

  if (refusal === undefined) {
    throw storeUnreachable();
  }

  throw new BackendRefusal(refusal.statusCode, refusal.reason, refusal.message);
}

/**
 * The refusal of a board action whose store call failed for a reason that is not the developer's.
 * @returns The refusal (502 `store_unreachable`), for the caller to throw.
 */
function storeUnreachable(): BackendRefusal {
  return new BackendRefusal(502, 'store_unreachable', 'The leaderboard store could not be reached. Try again.');
}

/**
 * A board's visibility, checked.
 * @param visibility - The body's `visibility`.
 * @returns `shown`, `hidden` or `archived`.
 * @throws BackendRefusal (400 `board_invalid`).
 */
function requireVisibility(visibility: unknown): BoardVisibility {
  const knownVisibility = BOARD_CHOICES.visibility.find((choice) => choice === visibility);

  if (knownVisibility === undefined) {
    throw new BackendRefusal(400, 'board_invalid', 'Choose shown, hidden or archived.');
  }

  return knownVisibility;
}

/**
 * An object of a store answer.
 * @param value - The value as answered.
 * @returns The object, or an empty one when the value is none.
 */
function recordOf(value: unknown): KitRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as KitRecord) : {};
}

/**
 * A count from a store answer: Postgres answers `bigint` as text through some drivers.
 * @param value - The field.
 * @returns The number, or 0 when it is none.
 */
function numberOf(value: unknown): number {
  const number = typeof value === 'string' ? Number(value) : value;

  return typeof number === 'number' && Number.isFinite(number) ? number : 0;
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
