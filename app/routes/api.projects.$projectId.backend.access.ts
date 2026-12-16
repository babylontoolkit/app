/**
 * Who can play one project's game, and that game's Discord Invite Only list (supabase-game-backend T14, D11–D13, D57).
 *
 *   GET  /api/projects/:id/backend/access?gameId=<id>                       → PlayAccessState
 *   POST /api/projects/:id/backend/access { action: 'mode', gameId, mode }  → PlayAccessState
 *   POST /api/projects/:id/backend/access { action: 'add', gameId, username, note } → PlayAccessState
 *   POST /api/projects/:id/backend/access { action: 'remove', gameId, username }    → PlayAccessState
 *   POST /api/projects/:id/backend/access { action: 'free', gameId, username }      → PlayAccessState
 *
 * GET is a view; every POST is a change (a signed-in owner, Supabase access and an active plan). Everything runs
 * through the kit's service functions (`codewrx_private.set_play_mode`, `invite_list`, `invite_add`, `invite_remove`,
 * `invite_free`) in the project's own Supabase, on the game ID from the project's settings — the server keeps none,
 * and each game has its own list. `discord_player` and `discord_invite_only` are refused with `sign_in_not_ready`
 * until this game's Discord sign-in is Ready. The answer never carries a Discord account id: an entry says only
 * whether it is locked.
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
import { readBackendStatus } from '~/lib/.server/game-backend/status';
import { isValidGameId } from '~/lib/game-backend/game-id';

/** A game's play mode, as the kit names it (`codewrx_private.games.play_mode`). */
export type PlayMode = 'anyone' | 'discord_player' | 'discord_invite_only';

/** Every play mode, the default first. */
const PLAY_MODES: readonly PlayMode[] = ['anyone', 'discord_player', 'discord_invite_only'];

/** The play modes that need this game's Discord sign-in to be Ready first. */
const SIGN_IN_MODES: ReadonlySet<PlayMode> = new Set(['discord_player', 'discord_invite_only']);

/** The longest note the kit keeps on one list entry, in characters (`invite_add`). */
const MAXIMUM_NOTE_LENGTH = 500;

/** The longest username accepted before the kit normalises it, in characters. */
const MAXIMUM_USERNAME_INPUT_LENGTH = 100;

/** One entry of the list, as the panel shows it. */
export interface InviteEntryView {
  /** The Discord username, normalised by the kit (lower case, at most 32 characters). */
  username: string;
  note: string;

  /** Whether the entry locked to the Discord account of its first sign-in. */
  locked: boolean;

  /** When that first sign-in was (ISO), or `null` while the entry is not locked. */
  firstSignInAt: string | null;
}

/** The route's answer: the game's play mode and its list (kept whatever the mode). */
export interface PlayAccessState {
  mode: PlayMode;
  entries: InviteEntryView[];
}

/** The body of a POST. */
interface AccessActionBody {
  action?: unknown;
  gameId?: unknown;
  mode?: unknown;
  username?: unknown;
  note?: unknown;
}

/** One entry as the kit's `invite_list` answers it. */
interface KitInviteEntry {
  username?: unknown;
  note?: unknown;
  discordId?: unknown;
  firstSignInAt?: unknown;
}

/**
 * GET: the game's play mode and list.
 */
export async function loader(args: LoaderFunctionArgs) {
  try {
    const backend = await requireBackendRequest(args, 'view');
    const gameId = requireGameId(new URL(args.request.url).searchParams.get('gameId'));

    return withAccessCookie(json(await readPlayAccess(backend, gameId)), backend);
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
    const body = (await args.request.json().catch(() => ({}))) as AccessActionBody;
    const gameId = requireGameId(body.gameId);

    await applyAccessChange(backend, body, gameId, args.context);

    return withAccessCookie(json(await readPlayAccess(backend, gameId)), backend);
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * Runs one change.
 * @param backend - The guarded request.
 * @param body - The POST body.
 * @param gameId - The checked game ID.
 * @param context - The Remix load context.
 * @throws BackendRefusal (400 `action_unknown`) for an action this route does not have.
 */
async function applyAccessChange(
  backend: BackendRequest,
  body: AccessActionBody,
  gameId: string,
  context: unknown,
): Promise<void> {
  switch (body.action) {
    case 'mode':
      return setPlayMode(backend, gameId, body.mode, context);
    case 'add':
      return runServiceFunction(backend, 'invite_add', [
        gameId,
        requireUsername(body.username),
        requireNote(body.note),
      ]);
    case 'remove':
      return runServiceFunction(backend, 'invite_remove', [gameId, requireUsername(body.username)]);
    case 'free':
      return runServiceFunction(backend, 'invite_free', [gameId, requireUsername(body.username)]);
    default:
      throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
  }
}

/**
 * Sets the game's play mode, which takes effect at the players' next call. A sign-in mode needs this game's
 * Discord sign-in Ready, read live, so a stale panel cannot pick one too early. The list is kept whatever the mode.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param mode - The body's `mode`.
 * @param context - The Remix load context.
 * @throws BackendRefusal (400 `mode_invalid`, 409 `sign_in_not_ready`).
 */
async function setPlayMode(backend: BackendRequest, gameId: string, mode: unknown, context: unknown): Promise<void> {
  const playMode = PLAY_MODES.find((candidate) => candidate === mode);

  if (playMode === undefined) {
    throw new BackendRefusal(400, 'mode_invalid', 'Pick Anyone, Discord Player or Discord Invite Only.');
  }

  if (SIGN_IN_MODES.has(playMode) && !(await isSignInReady(backend, gameId, context))) {
    throw new BackendRefusal(
      409,
      'sign_in_not_ready',
      'Set up Discord sign-in for this game first: Discord Player and Discord Invite Only ask players to sign in.',
    );
  }

  await runServiceFunction(backend, 'set_play_mode', [gameId, playMode]);
}

/**
 * Whether this game's Discord sign-in is Ready, as the panel's status says it.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @param context - The Remix load context.
 * @returns `true` when the sign-in service is Ready.
 */
async function isSignInReady(backend: BackendRequest, gameId: string, context: unknown): Promise<boolean> {
  const status = await readBackendStatus(backend, context, { gameId });

  return status.services.signIn.state === 'ready';
}

/**
 * Calls one of the kit's panel service functions in the project's Supabase, every argument quoted as a literal.
 * @param backend - The guarded request.
 * @param functionName - The function in `codewrx_private`, e.g. `invite_free`.
 * @param values - Its text arguments, in order.
 */
async function runServiceFunction(backend: BackendRequest, functionName: string, values: string[]): Promise<void> {
  const projectRef = requireBackendRef(backend.project);
  const argumentList = values.map(sqlLiteral).join(', ');

  await backend.api.runSql(projectRef, `select codewrx_private.${functionName}(${argumentList}) as answer`);
}

/**
 * Reads the game's play mode and list.
 * @param backend - The guarded request.
 * @param gameId - The checked game ID.
 * @returns The state.
 * @throws BackendRefusal (409 `not_set_up`, 409 `game_missing`).
 */
async function readPlayAccess(backend: BackendRequest, gameId: string): Promise<PlayAccessState> {
  const projectRef = requireBackendRef(backend.project);
  const [row] = await backend.api.runSql(
    projectRef,
    `select game.play_mode as mode, codewrx_private.invite_list(game.game_id) as entries
       from codewrx_private.games as game where game.game_id = ${sqlLiteral(gameId)}`,
  );

  if (row === undefined) {
    throw new BackendRefusal(
      409,
      'game_missing',
      'This game is not in its Supabase project yet. Run Set up again in the Supabase section.',
    );
  }

  const mode = PLAY_MODES.find((candidate) => candidate === row.mode) ?? 'anyone';
  const kitEntries = readJsonCell(row.entries);

  return { mode, entries: Array.isArray(kitEntries) ? kitEntries.map(entryViewOf) : [] };
}

/**
 * One list entry as the panel shows it; the Discord account id stays in Supabase.
 * @param entry - The entry as `invite_list` answers it.
 * @returns The entry.
 */
function entryViewOf(entry: KitInviteEntry): InviteEntryView {
  return {
    username: typeof entry.username === 'string' ? entry.username : '',
    note: typeof entry.note === 'string' ? entry.note : '',
    locked: typeof entry.discordId === 'string' && entry.discordId.length > 0,
    firstSignInAt: typeof entry.firstSignInAt === 'string' ? entry.firstSignInAt : null,
  };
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

/**
 * The username a body names, trimmed; the kit normalises it the way the game server does.
 * @param username - The body's `username`.
 * @returns The username.
 * @throws BackendRefusal (400 `username_invalid`).
 */
function requireUsername(username: unknown): string {
  const trimmed = typeof username === 'string' ? username.trim() : '';

  if (trimmed.length === 0 || trimmed.length > MAXIMUM_USERNAME_INPUT_LENGTH) {
    throw new BackendRefusal(400, 'username_invalid', 'Enter a Discord username.');
  }

  return trimmed;
}

/**
 * The note a body names; none is an empty note.
 * @param note - The body's `note`.
 * @returns The note.
 * @throws BackendRefusal (400 `note_too_long`).
 */
function requireNote(note: unknown): string {
  const text = typeof note === 'string' ? note.trim() : '';

  if (text.length > MAXIMUM_NOTE_LENGTH) {
    throw new BackendRefusal(400, 'note_too_long', `A note can be at most ${MAXIMUM_NOTE_LENGTH} characters.`);
  }

  return text;
}
