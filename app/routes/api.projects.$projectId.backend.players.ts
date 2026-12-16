/**
 * One project's players, their save limits and removing one player's data (supabase-game-backend T18, D16, D45).
 *
 *   GET  /api/projects/:id/backend/players?gameId=<id>&search=<text>&page=<n>       → PlayersPage
 *   POST /api/projects/:id/backend/players { action: 'limits', gameId, maxSaveSlots, maxSaveBytes } → SaveLimits
 *   POST /api/projects/:id/backend/players { action: 'remove-player', gameId, discordId, confirmName } → PlayerRemoval
 *
 * GET is a view; every POST is a change (a signed-in owner, Supabase access and an active plan). Everything runs
 * through the kit's service functions (`codewrx_private.player_list`, `set_save_limits`, `delete_player_data`) in
 * the project's own Supabase, on the game ID from the project's settings. The list is read live on every request
 * and nothing of it is kept here (D16). Removing a player's data must be confirmed with their Discord name, which
 * this route checks against Supabase again, so a stale panel cannot remove the wrong player.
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
import { isValidGameId } from '~/lib/game-backend/game-id';

/** How many players one page holds (`player_list`'s page size). */
export const PLAYERS_PAGE_SIZE = 50;

/** The fewest and most save slots per player the kit accepts (`set_save_limits`). */
const FEWEST_SAVE_SLOTS = 1;
const MOST_SAVE_SLOTS = 100;

/** The smallest and largest size of one save the kit accepts, in bytes (1 KB–1 MB, `set_save_limits`). */
const SMALLEST_SAVE_BYTES = 1024;
const LARGEST_SAVE_BYTES = 1048576;

/** The longest search text, in characters. */
const MAXIMUM_SEARCH_LENGTH = 100;

/** The highest page number asked for; far beyond any real game, it keeps the offset a small number. */
const MAXIMUM_PAGE = 100000;

/** A Discord account id: digits only, as `delete_player_data` requires. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** The kit's service function that lists players, as `to_regprocedure` names it. */
const PLAYER_LIST_SIGNATURE = 'codewrx_private.player_list(text,text,integer)';

/** One player of the game, as the panel shows it. */
export interface PlayerView {
  /** The player's Discord account id: their player ID (D7). */
  discordId: string;
  username: string;
  displayName: string;

  /** The account's first sign-in to the Supabase project (ISO), or `null` when unknown. */
  firstSeen: string | null;

  /** The latest save, score, game data or first list sign-in in this game (ISO), or `null` when unknown. */
  lastSeen: string | null;
  saves: number;
  scores: number;

  /** Purchases in this game, or `null` until the shop is installed. */
  purchases: number | null;
}

/** One game's save limits (D45). */
export interface SaveLimits {
  maxSaveSlots: number;

  /** The largest one save may be, in bytes. */
  maxSaveBytes: number;
}

/** The GET answer: one page of the game's players, and its save limits. */
export interface PlayersPage {
  players: PlayerView[];

  /** How many players match the search, on every page. */
  total: number;

  /** The page answered, from 1. */
  page: number;
  pageSize: number;
  limits: SaveLimits;
}

/** The answer of `remove-player`: how many rows went, by kind. `scores` is `null` without leaderboards. */
export interface PlayerRemoval {
  removed: { saves: number; gameData: number; scores: number | null };
}

/** The body of a POST. */
interface PlayersActionBody {
  action?: unknown;
  gameId?: unknown;
  maxSaveSlots?: unknown;
  maxSaveBytes?: unknown;
  discordId?: unknown;
  confirmName?: unknown;
}

/** One player as the kit's `player_list` answers it. */
interface KitPlayer {
  discordId?: unknown;
  username?: unknown;
  displayName?: unknown;
  firstSeen?: unknown;
  lastSeen?: unknown;
  saves?: unknown;
  scores?: unknown;
  purchases?: unknown;
}

/**
 * GET: one page of the game's players, read live, and the game's save limits.
 */
export async function loader(args: LoaderFunctionArgs) {
  try {
    const backend = await requireBackendRequest(args, 'view');
    const query = new URL(args.request.url).searchParams;
    const gameId = requireGameId(query.get('gameId'));
    const search = readSearch(query.get('search'));
    const page = readPage(query.get('page'));

    return withAccessCookie(json(await readPlayersPage(backend, gameId, search, page)), backend);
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

    const backend = await requireBackendRequest(args, 'change');
    const body = (await args.request.json().catch(() => ({}))) as PlayersActionBody;
    const gameId = requireGameId(body.gameId);

    switch (body.action) {
      case 'limits':
        return withAccessCookie(json(await setSaveLimits(backend, gameId, body)), backend);
      case 'remove-player':
        return withAccessCookie(json(await removePlayerData(backend, gameId, body)), backend);
      default:
        throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
    }
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * Reads one page of the game's players and its save limits, live from the project's Supabase.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param search - The search text; empty lists everyone.
 * @param page - The page, from 1.
 * @returns The page.
 * @throws BackendRefusal (409 `game_missing`, 409 `saves_not_installed`).
 */
async function readPlayersPage(
  backend: BackendRequest,
  gameId: string,
  search: string,
  page: number,
): Promise<PlayersPage> {
  const projectRef = requireBackendRef(backend.project);

  await requireSavesInstalled(backend, projectRef, gameId);

  const [row] = await backend.api.runSql(
    projectRef,
    `select game.max_save_slots as max_slots, game.max_save_bytes as max_bytes,
            codewrx_private.player_list(game.game_id, ${sqlLiteral(search)}, ${page}) as list
       from codewrx_private.games as game where game.game_id = ${sqlLiteral(gameId)}`,
  );
  const list = readJsonCell(row?.list) as { players?: unknown; total?: unknown } | null;
  const kitPlayers = Array.isArray(list?.players) ? (list.players as KitPlayer[]) : [];

  return {
    players: kitPlayers.map(playerViewOf),
    total: countOf(list?.total),
    page,
    pageSize: PLAYERS_PAGE_SIZE,
    limits: { maxSaveSlots: countOf(row?.max_slots), maxSaveBytes: countOf(row?.max_bytes) },
  };
}

/**
 * Refuses when the game is not in its Supabase project, or the backend there predates saves.
 * @param backend - The guarded request.
 * @param projectRef - The Supabase project ref.
 * @param gameId - The checked game ID.
 * @throws BackendRefusal (409 `game_missing`, 409 `saves_not_installed`).
 */
async function requireSavesInstalled(backend: BackendRequest, projectRef: string, gameId: string): Promise<void> {
  const [row] = await backend.api.runSql(
    projectRef,
    `select exists (select 1 from codewrx_private.games as game where game.game_id = ${sqlLiteral(gameId)}) as has_game,
            to_regprocedure(${sqlLiteral(PLAYER_LIST_SIGNATURE)}) is not null as has_saves`,
  );

  if (row?.has_game !== true) {
    throw new BackendRefusal(
      409,
      'game_missing',
      'This game is not in its Supabase project yet. Run Set up again in the Supabase section.',
    );
  }

  if (row.has_saves !== true) {
    throw new BackendRefusal(
      409,
      'saves_not_installed',
      'Saves are not in this Supabase project yet. Update the backend in the Supabase section.',
    );
  }
}

/**
 * Sets the game's save limits. Existing saves are kept; a slot over a lowered size is refused at its next write.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body.
 * @returns The limits now in force.
 * @throws BackendRefusal (400 `limits_invalid`).
 */
async function setSaveLimits(backend: BackendRequest, gameId: string, body: PlayersActionBody): Promise<SaveLimits> {
  const maxSaveSlots = body.maxSaveSlots;
  const maxSaveBytes = body.maxSaveBytes;

  if (!isWholeNumberBetween(maxSaveSlots, FEWEST_SAVE_SLOTS, MOST_SAVE_SLOTS)) {
    throw new BackendRefusal(400, 'limits_invalid', 'Save slots must be a whole number from 1 to 100.');
  }

  if (!isWholeNumberBetween(maxSaveBytes, SMALLEST_SAVE_BYTES, LARGEST_SAVE_BYTES)) {
    throw new BackendRefusal(400, 'limits_invalid', 'The size of one save must be from 1 KB to 1 MB.');
  }

  const projectRef = requireBackendRef(backend.project);

  await requireSavesInstalled(backend, projectRef, gameId);

  // Both numbers are checked whole numbers, so they go into the query as numbers.
  await backend.api.runSql(
    projectRef,
    `select codewrx_private.set_save_limits(${sqlLiteral(gameId)}, ${maxSaveSlots}, ${maxSaveBytes}) as answer`,
  );

  return { maxSaveSlots, maxSaveBytes };
}

/**
 * Removes one player's saves, game data and scores from this game, once their Discord name is confirmed. Their
 * account, their Discord Invite Only entry and their payment records stay.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param body - The POST body.
 * @returns How many rows went.
 * @throws BackendRefusal (400 `player_invalid`, 404 `player_missing`, 400 `confirm_mismatch`).
 */
async function removePlayerData(
  backend: BackendRequest,
  gameId: string,
  body: PlayersActionBody,
): Promise<PlayerRemoval> {
  if (typeof body.discordId !== 'string' || !DISCORD_ID_PATTERN.test(body.discordId)) {
    throw new BackendRefusal(400, 'player_invalid', 'That player is not known.');
  }

  const projectRef = requireBackendRef(backend.project);
  const discordId = body.discordId;
  const [player] = await backend.api.runSql(
    projectRef,
    `select player.username, player.display_name from codewrx_private.players as player
      where player.discord_id = ${sqlLiteral(discordId)}`,
  );

  if (player === undefined) {
    throw new BackendRefusal(404, 'player_missing', 'That player is not in this Supabase project any more.');
  }

  const expectedName = confirmationNameOf(String(player.username ?? ''), String(player.display_name ?? ''));

  if (!isConfirmedName(body.confirmName, expectedName)) {
    throw new BackendRefusal(400, 'confirm_mismatch', `Type ${expectedName} to remove this player's data.`);
  }

  const [row] = await backend.api.runSql(
    projectRef,
    `select codewrx_private.delete_player_data(${sqlLiteral(gameId)}, ${sqlLiteral(discordId)}) as report`,
  );
  const report = (readJsonCell(row?.report) ?? {}) as Record<string, unknown>;

  return {
    removed: {
      saves: countOf(report.saves),
      gameData: countOf(report.player_game_data),
      scores: report.scores === undefined ? null : countOf(report.scores),
    },
  };
}

/**
 * The name the developer types to confirm a removal: the Discord username, or the display name for an account
 * that has none on record.
 * @param username - The player's Discord username.
 * @param displayName - The player's display name.
 * @returns The name.
 */
function confirmationNameOf(username: string, displayName: string): string {
  return username.trim().length > 0 ? username.trim() : displayName.trim();
}

/**
 * Whether the typed text names the player: the same name, ignoring case and surrounding spaces.
 * @param typed - What the developer typed.
 * @param expectedName - The player's confirmation name.
 * @returns `true` when it matches.
 */
function isConfirmedName(typed: unknown, expectedName: string): boolean {
  if (typeof typed !== 'string' || expectedName.length === 0) {
    return false;
  }

  return typed.trim().toLowerCase() === expectedName.toLowerCase();
}

/**
 * One player as the panel shows it.
 * @param player - The player as `player_list` answers them.
 * @returns The player.
 */
function playerViewOf(player: KitPlayer): PlayerView {
  return {
    discordId: typeof player.discordId === 'string' ? player.discordId : '',
    username: typeof player.username === 'string' ? player.username : '',
    displayName: typeof player.displayName === 'string' ? player.displayName : '',
    firstSeen: typeof player.firstSeen === 'string' ? player.firstSeen : null,
    lastSeen: typeof player.lastSeen === 'string' ? player.lastSeen : null,
    saves: countOf(player.saves),
    scores: countOf(player.scores),
    purchases: player.purchases === null || player.purchases === undefined ? null : countOf(player.purchases),
  };
}

/**
 * Whether a value is a whole number within a range.
 * @param value - The value.
 * @param lowest - The lowest allowed.
 * @param highest - The highest allowed.
 * @returns `true` when it is.
 */
function isWholeNumberBetween(value: unknown, lowest: number, highest: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= lowest && value <= highest;
}

/**
 * A count from a cell: Postgres answers `bigint` as text through some drivers.
 * @param value - The cell.
 * @returns The number, or 0 when it is none.
 */
function countOf(value: unknown): number {
  const count = typeof value === 'string' ? Number(value) : value;

  return typeof count === 'number' && Number.isFinite(count) ? count : 0;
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
 * The search text of a request, trimmed.
 * @param search - The query's `search`.
 * @returns The text; empty for none.
 * @throws BackendRefusal (400 `search_too_long`).
 */
function readSearch(search: string | null): string {
  const text = (search ?? '').trim();

  if (text.length > MAXIMUM_SEARCH_LENGTH) {
    throw new BackendRefusal(400, 'search_too_long', `Search with at most ${MAXIMUM_SEARCH_LENGTH} characters.`);
  }

  return text;
}

/**
 * The page of a request: a whole number from 1; anything else is page 1.
 * @param page - The query's `page`.
 * @returns The page.
 */
function readPage(page: string | null): number {
  const number = Number(page ?? '1');

  if (!Number.isInteger(number) || number < 1) {
    return 1;
  }

  return Math.min(number, MAXIMUM_PAGE);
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
