/**
 * Game server tokens (SPEC §4.19, §5, migration 0036): minting, storage and the bearer wall.
 *
 * A subscriber makes a token in Settings and gives it to the game server they run. The server presents it
 * as `Authorization: Bearer cwgs_…` to `POST /api/game-servers/lease`, never in a URL (a credential in a URL
 * lands in access and proxy logs).
 *
 * The plain token exists only in the answer to the request that created it. A row holds its SHA-256 hash and
 * its last four characters, so the owner can tell two tokens apart. Nothing in this module may log a token
 * or its hash.
 *
 * The table has RLS enabled with NO policy (service-role only, the `git_tokens` rule), so the Supabase store
 * uses the ADMIN client. Local mode keeps one JSON file per token under `<platformDataDir>/game-servers/tokens/`.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { platformDataDir } from '~/lib/.server/platform-dir';
import { FsJsonTable } from '~/lib/.server/projects/store';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { MAX_ACTIVE_GAME_SERVER_TOKENS, MAX_GAME_SERVER_TOKEN_NAME_LENGTH } from '~/types/game-server-tokens';

/** What every game server token starts with, so a leaked one can be recognized and searched for. */
export const GAME_SERVER_TOKEN_PREFIX = 'cwgs_';

/** Random bytes behind each token. */
const TOKEN_SECRET_BYTES = 32;

/** How many trailing characters of a token are kept in plain form for the owner to recognize it. */
const VISIBLE_CHARACTER_COUNT = 4;

/** The exact shape of a minted token. Anything else cannot be in the store, so it costs no lookup. */
const TOKEN_PATTERN = /^cwgs_[A-Za-z0-9_-]{43}$/;

/** One answer for a missing, unknown and revoked token, so a caller cannot learn which it was. */
export const GAME_SERVER_TOKEN_INVALID_MESSAGE =
  'This game server token is not valid. Create a new one in the App Builder under Settings, Game Servers.';

/** A stored game server token. Times are ISO 8601 strings. */
export interface GameServerTokenRow {
  id: string;
  userId: string;
  name: string;

  /** SHA-256 hex of the token. */
  tokenHash: string;

  /** The end of the token, shown in the list. */
  lastFour: string;
  createdAt: string;

  /** When a game server last received a lease with this token. */
  lastUsedAt?: string;

  /** The version that game server reported. */
  lastServerVersion?: string;
  revokedAt?: string;
}

/** Where game server tokens live. Both implementations behave the same. */
export interface GameServerTokenStore {
  insertToken(row: GameServerTokenRow): Promise<void>;
  getToken(id: string): Promise<GameServerTokenRow | null>;
  getTokenByHash(tokenHash: string): Promise<GameServerTokenRow | null>;

  /** Every token of one account, revoked ones included, oldest first. */
  listTokens(userId: string): Promise<GameServerTokenRow[]>;

  /** Marks a token as revoked. A token that is already revoked keeps its first date. */
  revokeToken(id: string, revokedAt: string): Promise<void>;

  /** Records a lease. Writes these two fields only, so it can never undo a revoke that lands at the same time. */
  recordTokenUse(id: string, usedAt: string, serverVersion: string): Promise<void>;

  /** Removes every token of one account (account deletion). */
  deleteTokensOfUser(userId: string): Promise<void>;
}

/** The token on this request is missing, unknown or revoked. */
export class GameServerTokenInvalidError extends Error {
  readonly statusCode = 401;
  readonly isRetryable = false;

  constructor() {
    super(GAME_SERVER_TOKEN_INVALID_MESSAGE);
    this.name = 'GameServerTokenInvalidError';
  }
}

/** The account already holds {@link MAX_ACTIVE_GAME_SERVER_TOKENS} active tokens. */
export class GameServerTokenLimitError extends Error {
  readonly statusCode = 409;
  readonly isRetryable = false;

  constructor() {
    super(
      `This account already has ${MAX_ACTIVE_GAME_SERVER_TOKENS} active game server tokens, which is the limit. ` +
        'Revoke one you no longer use, then try again.',
    );
    this.name = 'GameServerTokenLimitError';
  }
}

/** The last task waiting on each key. An entry is removed once nothing is waiting behind it. */
const pendingByKey = new Map<string, Promise<void>>();

/**
 * Runs tasks that share a key one after the other, in this process.
 * It closes the gap between a read and the write that depends on it.
 *
 * @param key - What the tasks have in common, for example one token file.
 * @param task - The work to run when its turn comes.
 * @returns Whatever the task returns. A failed task does not stop the ones behind it.
 */
async function runInTurn<Result>(key: string, task: () => Promise<Result>): Promise<Result> {
  const previous = pendingByKey.get(key) ?? Promise.resolve();
  const result = previous.then(task);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );

  pendingByKey.set(key, settled);

  try {
    return await result;
  } finally {
    if (pendingByKey.get(key) === settled) {
      pendingByKey.delete(key);
    }
  }
}

/** The local store: one JSON file per token. */
export class FsGameServerTokenStore implements GameServerTokenStore {
  private readonly _tokens: FsJsonTable<GameServerTokenRow>;

  constructor(root: string = path.join(platformDataDir(), 'game-servers')) {
    this._tokens = new FsJsonTable<GameServerTokenRow>(path.join(root, 'tokens'));
  }

  async insertToken(row: GameServerTokenRow): Promise<void> {
    await this._tokens.put(row);
  }

  async getToken(id: string): Promise<GameServerTokenRow | null> {
    return this._tokens.get(id);
  }

  async getTokenByHash(tokenHash: string): Promise<GameServerTokenRow | null> {
    return (await this._tokens.all()).find((row) => row.tokenHash === tokenHash) ?? null;
  }

  async listTokens(userId: string): Promise<GameServerTokenRow[]> {
    return (await this._tokens.all())
      .filter((row) => row.userId === userId)
      .sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt));
  }

  async revokeToken(id: string, revokedAt: string): Promise<void> {
    await this._update(id, (row) => ({ ...row, revokedAt: row.revokedAt ?? revokedAt }));
  }

  async recordTokenUse(id: string, usedAt: string, serverVersion: string): Promise<void> {
    await this._update(id, (row) => ({ ...row, lastUsedAt: usedAt, lastServerVersion: serverVersion }));
  }

  async deleteTokensOfUser(userId: string): Promise<void> {
    for (const row of await this.listTokens(userId)) {
      await runInTurn(`token-file:${row.id}`, () => this._tokens.remove(row.id));
    }
  }

  /**
   * Reads, changes and writes one token file in turn. Many server processes may share a token, and two
   * overlapping writes to one file would lose a change. A token that no longer exists is left alone.
   */
  private async _update(id: string, change: (row: GameServerTokenRow) => GameServerTokenRow): Promise<void> {
    await runInTurn(`token-file:${id}`, async () => {
      const row = await this._tokens.get(id);

      if (row) {
        await this._tokens.put(change(row));
      }
    });
  }
}

/** A row as Postgres returns it. */
type DatabaseRow = Record<string, unknown>;

const TABLE_NAME = 'game_server_tokens';

/** Turns an empty or missing column into `undefined`. */
function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Converts a database row to a {@link GameServerTokenRow}. */
function tokenFromDatabaseRow(row: DatabaseRow): GameServerTokenRow {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    name: row.name as string,
    tokenHash: row.token_hash as string,
    lastFour: row.last_four as string,
    createdAt: row.created_at as string,
    lastUsedAt: optionalText(row.last_used_at),
    lastServerVersion: optionalText(row.last_server_version),
    revokedAt: optionalText(row.revoked_at),
  };
}

/** The hosted store. It uses the service role, because the table has no RLS policy by design. */
export class SupabaseGameServerTokenStore implements GameServerTokenStore {
  constructor(private readonly _context: unknown) {}

  async insertToken(row: GameServerTokenRow): Promise<void> {
    const client = await createAdminClient(this._context);
    const { error } = await client.from(TABLE_NAME).insert({
      id: row.id,
      user_id: row.userId,
      name: row.name,
      token_hash: row.tokenHash,
      last_four: row.lastFour,
      created_at: row.createdAt,
      last_used_at: row.lastUsedAt ?? null,
      last_server_version: row.lastServerVersion ?? null,
      revoked_at: row.revokedAt ?? null,
    });

    this._throwOnError('write', error);
  }

  async getToken(id: string): Promise<GameServerTokenRow | null> {
    return this._findOne('id', id);
  }

  async getTokenByHash(tokenHash: string): Promise<GameServerTokenRow | null> {
    return this._findOne('token_hash', tokenHash);
  }

  async listTokens(userId: string): Promise<GameServerTokenRow[]> {
    const client = await createAdminClient(this._context);
    const { data, error } = await client
      .from(TABLE_NAME)
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    this._throwOnError('read', error);

    return ((data as DatabaseRow[] | null) ?? []).map(tokenFromDatabaseRow);
  }

  async revokeToken(id: string, revokedAt: string): Promise<void> {
    const client = await createAdminClient(this._context);
    const { error } = await client
      .from(TABLE_NAME)
      .update({ revoked_at: revokedAt })
      .eq('id', id)
      .is('revoked_at', null);

    this._throwOnError('write', error);
  }

  async recordTokenUse(id: string, usedAt: string, serverVersion: string): Promise<void> {
    const client = await createAdminClient(this._context);
    const { error } = await client
      .from(TABLE_NAME)
      .update({ last_used_at: usedAt, last_server_version: serverVersion })
      .eq('id', id);

    this._throwOnError('write', error);
  }

  async deleteTokensOfUser(userId: string): Promise<void> {
    const client = await createAdminClient(this._context);
    const { error } = await client.from(TABLE_NAME).delete().eq('user_id', userId);

    this._throwOnError('write', error);
  }

  /** Reads the one row whose unique column has this value. */
  private async _findOne(column: 'id' | 'token_hash', value: string): Promise<GameServerTokenRow | null> {
    const client = await createAdminClient(this._context);
    const { data, error } = await client.from(TABLE_NAME).select('*').eq(column, value).maybeSingle();

    this._throwOnError('read', error);

    return data ? tokenFromDatabaseRow(data as DatabaseRow) : null;
  }

  /** A database failure is never an answer: without this, an outage would read as "unknown token". */
  private _throwOnError(operation: 'read' | 'write', error: { message: string } | null): void {
    if (error) {
      throw new Error(`Failed to ${operation} ${TABLE_NAME}: ${error.message}`);
    }
  }
}

let storeOverride: GameServerTokenStore | null = null;

/**
 * The token store for this request.
 *
 * @param context - The Remix load context the settings are read from.
 * @returns The Supabase store when the platform database is configured, the local file store otherwise.
 */
export function getGameServerTokenStore(context: unknown): GameServerTokenStore {
  if (storeOverride) {
    return storeOverride;
  }

  return isSupabaseConfigured(context) ? new SupabaseGameServerTokenStore(context) : new FsGameServerTokenStore();
}

/** Test seam, matching `setBridgeStore` / `setGitTokenStore`. Pass `null` to restore the real store. */
export function setGameServerTokenStore(store: GameServerTokenStore | null): void {
  storeOverride = store;
}

/** The SHA-256 hex a token is stored and looked up by. */
export function hashGameServerToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Cleans a name typed by the user.
 *
 * @param value - The raw `name` from the request body.
 * @returns The trimmed name, or `null` when it is not text, is empty or is longer than
 * {@link MAX_GAME_SERVER_TOKEN_NAME_LENGTH}.
 */
export function normalizeGameServerTokenName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const name = value.replace(/\s+/g, ' ').trim();

  return name.length > 0 && name.length <= MAX_GAME_SERVER_TOKEN_NAME_LENGTH ? name : null;
}

/**
 * Creates a token for an account. The caller has already checked that the account may have one.
 *
 * @param input.userId - The signed-in user, never an id from the request body.
 * @param input.name - A name from {@link normalizeGameServerTokenName}.
 * @param input.context - The Remix load context.
 * @returns The stored row, and the plain token. This is the only time the plain token exists.
 * @throws GameServerTokenLimitError when the account already holds the most active tokens it may have.
 */
export async function createGameServerToken(input: {
  userId: string;
  name: string;
  context: unknown;
}): Promise<{ token: string; row: GameServerTokenRow }> {
  const store = getGameServerTokenStore(input.context);

  return runInTurn(`create-token:${input.userId}`, async () => {
    const activeTokens = (await store.listTokens(input.userId)).filter((row) => !row.revokedAt);

    if (activeTokens.length >= MAX_ACTIVE_GAME_SERVER_TOKENS) {
      throw new GameServerTokenLimitError();
    }

    const token = GAME_SERVER_TOKEN_PREFIX + randomBytes(TOKEN_SECRET_BYTES).toString('base64url');
    const row: GameServerTokenRow = {
      id: `gst_${randomUUID()}`,
      userId: input.userId,
      name: input.name,
      tokenHash: hashGameServerToken(token),
      lastFour: token.slice(-VISIBLE_CHARACTER_COUNT),
      createdAt: new Date().toISOString(),
    };

    await store.insertToken(row);

    return { token, row };
  });
}

/** Reads the bearer token from the `Authorization` header. No other place is ever looked at. */
function presentedToken(request: Request): string | null {
  const authorization = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());

  return match && TOKEN_PATTERN.test(match[1]) ? match[1] : null;
}

/**
 * The wall in front of the lease route: turns a bearer token into the stored token it belongs to.
 *
 * @param request - The game server's request.
 * @param context - The Remix load context.
 * @returns The active token. Its `userId` is the account whose subscription counts.
 * @throws GameServerTokenInvalidError, identical for a missing, unknown and revoked token.
 */
export async function requireGameServerToken(request: Request, context: unknown): Promise<GameServerTokenRow> {
  const token = presentedToken(request);

  if (!token) {
    throw new GameServerTokenInvalidError();
  }

  const row = await getGameServerTokenStore(context).getTokenByHash(hashGameServerToken(token));

  if (!row || row.revokedAt) {
    throw new GameServerTokenInvalidError();
  }

  return row;
}
