/**
 * A project's game server address: check whether a codewrx game server serves this project's Game Backend, and accept
 * the address the panel then writes into the project's settings file (supabase-game-backend T11; codewrx-api-key T3,
 * D11).
 *
 *   POST /api/projects/:id/backend/server { action: 'check', gameServerUrl }
 *        → { readiness, version, codewrxState, noticeEndsAt }, or 502 `{ reason: 'server_unreachable' }`
 *   POST /api/projects/:id/backend/server { action: 'save', gameServerUrl }
 *        → { gameServerUrl } (the address, normalised; the browser writes it into `src/config/game-backend.json`)
 *
 * Both are changes: a signed-in owner, Supabase access and an active plan. The check is made from here, never from
 * the browser: it reads `GET <address>/game-server/info?supabaseUrl=<this backend's URL>` (5 s, `http`/`https` only,
 * no redirects followed) and answers only the readiness it derived from the server's `serverVersion`, `codewrx` and
 * `servesBackend` — never the server's own answer. A 3.0 server keeps no games list: it serves every game of the
 * backends its `CODEWRX_API_KEY`'s account owns. On the hosted App Builder the address must be public (the SSRF
 * guard); the local App Builder may check a server on this computer.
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

/** The first server major version that serves Game Backends by its `CODEWRX_API_KEY` (codewrx-api-key D11). */
const PASSIVE_SERVER_MAJOR_VERSION = 3;

/** The game server's key states that admit players: the plan is active, or its 14-day notice is open. */
const ADMITTING_KEY_STATES = new Set(['active', 'notice']);

/** The game server's key states that mean it has no key, or codewrx refused it. */
const REFUSED_KEY_STATES = new Set(['missingKey', 'refused']);

/** The body of a POST. */
interface ServerActionBody {
  action?: unknown;
  gameServerUrl?: unknown;
}

/**
 * What the check found, as one word the panel turns into plain text:
 * - `ready`: a 3.0 server holding an active key of the account that owns this backend;
 * - `not_linked`: a 3.0 server whose key belongs to another account (or a key that names other backends);
 * - `key_missing`: a 3.0 server with no `CODEWRX_API_KEY`, or one codewrx refused (plan ended);
 * - `waiting`: a 3.0 server that has not heard back from codewrx yet;
 * - `older`: a server below 3.0, which needs its config file entry.
 */
export type GameServerReadiness = 'ready' | 'not_linked' | 'key_missing' | 'waiting' | 'older';

/** What the check answers. */
export interface GameServerCheck {
  readiness: GameServerReadiness;

  /** The server's package version, or `null` when it did not say. */
  version: string | null;

  /** The server's `codewrx.state`, or `null` for a server older than 3.0. */
  codewrxState: string | null;

  /** ISO time the account's plan notice ends, while one is open; else `null`. */
  noticeEndsAt: string | null;
}

/** The `codewrx` part of a 3.0 server's info (codewrx-api-key T4); never the key or the pass. */
interface ServerInfoCodewrx {
  state?: unknown;
  noticeEndsAt?: unknown;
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
        return withAccessCookie(json(await checkGameServer(backend, gameServerUrl)), backend);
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
 * Asks the game server whether it serves this project's Game Backend.
 * @param backend - The guarded request.
 * @param gameServerUrl - The checked server origin.
 * @returns The derived readiness.
 * @throws BackendRefusal (409 `not_set_up`, 400 `address_blocked`, 502 `server_unreachable`).
 */
async function checkGameServer(backend: BackendRequest, gameServerUrl: string): Promise<GameServerCheck> {
  const supabaseUrl = supabaseUrlOf(requireBackendRef(backend.project));

  await requireReachableAddress(backend, gameServerUrl);

  return gameServerCheckOf(await readServerInfo(gameServerUrl, supabaseUrl));
}

/**
 * Derives the readiness from a server's info answer. Exported for the panel's tests.
 * @param info - The parsed `/game-server/info` answer, asked with `?supabaseUrl=`.
 * @returns The readiness, the version and the key state.
 */
export function gameServerCheckOf(info: Record<string, unknown>): GameServerCheck {
  // The game server names its package version `serverVersion` (`ServerEndpoints.ts`); `version` is accepted too.
  const reportedVersion = typeof info.serverVersion === 'string' ? info.serverVersion : info.version;
  const version = typeof reportedVersion === 'string' ? reportedVersion.slice(0, MAXIMUM_VERSION_LENGTH) : null;
  const codewrx =
    typeof info.codewrx === 'object' && info.codewrx !== null ? (info.codewrx as ServerInfoCodewrx) : null;
  const codewrxState = typeof codewrx?.state === 'string' ? codewrx.state : null;
  const isPassiveServer = codewrxState !== null && majorVersionOf(version) >= PASSIVE_SERVER_MAJOR_VERSION;

  if (!isPassiveServer) {
    return { readiness: 'older', version, codewrxState: null, noticeEndsAt: null };
  }

  const noticeEndsAt = typeof codewrx?.noticeEndsAt === 'string' ? codewrx.noticeEndsAt : null;

  return { readiness: readinessOf(codewrxState, info.servesBackend === true), version, codewrxState, noticeEndsAt };
}

/**
 * The readiness of a 3.0 server from its key state and whether it serves this backend.
 * @param codewrxState - The server's `codewrx.state`.
 * @param servesBackend - The server's `servesBackend`.
 * @returns The readiness.
 */
function readinessOf(codewrxState: string, servesBackend: boolean): GameServerReadiness {
  if (REFUSED_KEY_STATES.has(codewrxState)) {
    return 'key_missing';
  }

  if (!ADMITTING_KEY_STATES.has(codewrxState)) {
    return 'waiting';
  }

  return servesBackend ? 'ready' : 'not_linked';
}

/**
 * The major number of a version text.
 * @param version - E.g. `3.0.0` or `3.1.0-beta.1`, or `null`.
 * @returns The major number, or 0 when there is none to read.
 */
function majorVersionOf(version: string | null): number {
  const major = Number.parseInt(version ?? '', 10);

  return Number.isNaN(major) ? 0 : major;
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
 * Reads the server's info answer, naming this project's Game Backend so a 3.0 server says whether it serves it.
 * @param gameServerUrl - The checked server origin.
 * @param supabaseUrl - This project's Supabase URL, e.g. `https://<ref>.supabase.co`.
 * @returns The parsed answer.
 * @throws BackendRefusal (502 `server_unreachable`) when the server does not answer in time, answers an error, or
 *   answers something that is not a codewrx game server's info.
 */
async function readServerInfo(gameServerUrl: string, supabaseUrl: string): Promise<Record<string, unknown>> {
  const unreachable = new BackendRefusal(
    502,
    'server_unreachable',
    'The game server did not answer. Check the address and that the server is running.',
  );

  try {
    const infoUrl = `${gameServerUrl}${SERVER_INFO_PATH}?supabaseUrl=${encodeURIComponent(supabaseUrl)}`;
    const response = await fetch(infoUrl, {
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
