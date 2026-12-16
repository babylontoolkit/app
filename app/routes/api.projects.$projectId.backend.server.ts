/**
 * A project's game server address: check what a codewrx game server knows about this game, and accept the address
 * the panel then writes into the project's settings file (supabase-game-backend T11, D42).
 *
 *   POST /api/projects/:id/backend/server { action: 'check', gameServerUrl, gameId }
 *        → { version, hasGame, supabaseUrlMatches }, or 502 `{ reason: 'server_unreachable' }`
 *   POST /api/projects/:id/backend/server { action: 'save', gameServerUrl }
 *        → { gameServerUrl } (the address, normalised; the browser writes it into `src/config/game-backend.json`)
 *
 * Both are changes: a signed-in owner, Supabase access and an active plan. The check is made from here, never from
 * the browser: it reads `GET <address>/game-server/info` (5 s, `http`/`https` only, no redirects followed) and
 * answers only what it derived from the server's `games` list — never the server's own answer. On the hosted App
 * Builder the address must be public (the SSRF guard); the local App Builder may check a server on this computer.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import {
  BackendRefusal,
  backendErrorResponse,
  requireBackendRef,
  requireBackendRequest,
  supabaseUrlOf,
  withAccessCookie,
  type BackendRequest,
} from '~/lib/.server/game-backend/backend-request';
import { assertPublicUrl } from '~/lib/.server/net/ssrf';
import { isValidGameId } from '~/lib/game-backend/game-id';

/** How long the check waits for the game server, in milliseconds. */
const SERVER_CHECK_TIMEOUT_MS = 5_000;

/** The longest address accepted, in characters. */
const MAXIMUM_ADDRESS_LENGTH = 300;

/** The longest version text passed on, in characters. */
const MAXIMUM_VERSION_LENGTH = 40;

/** The game server's public description route (T8). */
const SERVER_INFO_PATH = '/game-server/info';

/** The address schemes a game server may use. */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/** The body of a POST. */
interface ServerActionBody {
  action?: unknown;
  gameServerUrl?: unknown;
  gameId?: unknown;
}

/** What the check answers. */
export interface GameServerCheck {
  /** The server's package version, or `null` when it did not say. */
  version: string | null;

  /** Whether the server's config registers this game's ID. */
  hasGame: boolean;

  /** Whether that game signs its players in through this project's Supabase project. */
  supabaseUrlMatches: boolean;
}

/** One game of the server's info answer (D42). */
interface ServerInfoGame {
  id?: unknown;
  supabaseUrl?: unknown;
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
    const body = (await args.request.json().catch(() => ({}))) as ServerActionBody;
    const gameServerUrl = requireServerAddress(body.gameServerUrl);

    switch (body.action) {
      case 'check':
        return withAccessCookie(json(await checkGameServer(backend, gameServerUrl, body.gameId)), backend);
      case 'save':
        return withAccessCookie(json({ gameServerUrl }), backend);
      default:
        throw new BackendRefusal(400, 'action_unknown', 'That action is not known.');
    }
  } catch (error) {
    return backendErrorResponse(error);
  }
}

/**
 * The address a body names, checked and normalised (no trailing slash, no path, query or credentials).
 * @param value - The body's `gameServerUrl`.
 * @returns The server's origin, e.g. `https://games.example.com`.
 * @throws BackendRefusal (400 `address_invalid`).
 */
function requireServerAddress(value: unknown): string {
  const refusal = new BackendRefusal(
    400,
    'address_invalid',
    'Enter the game server address, starting with https:// (or http:// for a server on this computer).',
  );

  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAXIMUM_ADDRESS_LENGTH) {
    throw refusal;
  }

  let address: URL;

  try {
    address = new URL(value.trim());
  } catch {
    throw refusal;
  }

  if (!ALLOWED_PROTOCOLS.has(address.protocol) || address.username || address.password) {
    throw refusal;
  }

  return address.origin;
}

/**
 * Asks the game server what it knows about this game.
 * @param backend - The guarded request.
 * @param gameServerUrl - The checked server origin.
 * @param gameId - The game ID from the project's settings (the server keeps none).
 * @returns The derived answer.
 * @throws BackendRefusal (409 `not_set_up`, 400 `game_id_invalid`, 400 `address_blocked`, 502 `server_unreachable`).
 */
async function checkGameServer(
  backend: BackendRequest,
  gameServerUrl: string,
  gameId: unknown,
): Promise<GameServerCheck> {
  const supabaseUrl = supabaseUrlOf(requireBackendRef(backend.project));

  if (typeof gameId !== 'string' || !isValidGameId(gameId)) {
    throw new BackendRefusal(400, 'game_id_invalid', 'This project has no valid game ID.');
  }

  await requireReachableAddress(backend, gameServerUrl);

  const info = await readServerInfo(gameServerUrl);
  const games = Array.isArray(info.games) ? (info.games as ServerInfoGame[]) : [];
  const game = games.find((candidate) => candidate?.id === gameId);

  // The game server names its package version `serverVersion` (`ServerEndpoints.ts`); `version` is accepted too.
  const reportedVersion = typeof info.serverVersion === 'string' ? info.serverVersion : info.version;
  const version = typeof reportedVersion === 'string' ? reportedVersion.slice(0, MAXIMUM_VERSION_LENGTH) : null;

  return {
    version,
    hasGame: game !== undefined,
    supabaseUrlMatches: typeof game?.supabaseUrl === 'string' && sameAddress(game.supabaseUrl, supabaseUrl),
  };
}

/**
 * Refuses an address the hosted App Builder must not reach (a private or loopback one). The local App Builder runs
 * on the developer's own computer, where checking a server on that computer is the point.
 * @param backend - The guarded request.
 * @param gameServerUrl - The checked server origin.
 * @throws BackendRefusal (400 `address_blocked`).
 */
async function requireReachableAddress(backend: BackendRequest, gameServerUrl: string): Promise<void> {
  if (backend.user.isLocal) {
    return;
  }

  try {
    await assertPublicUrl(gameServerUrl);
  } catch {
    throw new BackendRefusal(400, 'address_blocked', 'Enter the public address of the game server.');
  }
}

/**
 * Reads the server's info answer.
 * @param gameServerUrl - The checked server origin.
 * @returns The parsed answer.
 * @throws BackendRefusal (502 `server_unreachable`) when the server does not answer in time, answers an error, or
 *   answers something that is not a codewrx game server's info.
 */
async function readServerInfo(gameServerUrl: string): Promise<Record<string, unknown>> {
  const unreachable = new BackendRefusal(
    502,
    'server_unreachable',
    'The game server did not answer. Check the address and that the server is running.',
  );

  try {
    const response = await fetch(`${gameServerUrl}${SERVER_INFO_PATH}`, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(SERVER_CHECK_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw unreachable;
    }

    const info: unknown = await response.json();

    if (typeof info !== 'object' || info === null) {
      throw unreachable;
    }

    return info as Record<string, unknown>;
  } catch {
    throw unreachable;
  }
}

/**
 * Whether two Supabase addresses name the same project (case and a trailing slash ignored).
 * @param first - One address.
 * @param second - The other.
 * @returns `true` when they are the same.
 */
function sameAddress(first: string, second: string): boolean {
  const normalise = (address: string) => address.trim().replace(/\/+$/, '').toLowerCase();

  return normalise(first) === normalise(second);
}
