/**
 * Developer API keys — the `CODEWRX_API_KEY` a subscriber makes in Settings (codewrx-api-key D4).
 *
 * A key is how a developer's own tools prove who they are to codewrx: the Discord Game Server and the Unity Pro
 * Tools present it to `POST /api/codewrx/key-check`, which answers only while the owner's monthly plan is active
 * (or during the 14-day notice of an ended one). No client web app ever holds one (D1).
 *
 * A key is `cwx_` followed by 43 base64url characters (32 random bytes). It is shown to its owner once, in the
 * answer that made it; codewrx keeps only its SHA-256 (hex) and its last four characters. Hosted mode keeps the
 * rows in `public.developer_api_keys` (migration 0039); local mode keeps them as JSON files beside the local
 * project store, like the Game Backend records.
 *
 * 🔴 A key and its hash are secrets: nothing here logs either, and no answer but the create answer carries a key.
 */
import path from 'node:path';
import { json } from '@remix-run/cloudflare';
import { PlanRequiredError, PlanUnavailableError } from '~/lib/.server/game-backend/errors';
import { checkPlanAccess } from '~/lib/.server/game-backend/plan-access';
import { errorResponse } from '~/lib/.server/http';
import { NotFoundError } from '~/lib/.server/projects/ownership';
import { FsJsonTable } from '~/lib/.server/projects/store';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api-keys');

/** Every key starts with this, so a leaked one is easy to recognise (and to scan for). */
export const API_KEY_PREFIX = 'cwx_';

/** Random bytes in a key. As base64url without padding that is 43 characters after the prefix. */
export const API_KEY_BYTES = 32;

/** Active (not revoked) keys one account may hold at a time. */
export const MAXIMUM_ACTIVE_KEYS = 10;

/** The longest name a developer may give a key, in characters (the migration checks the same). */
export const MAXIMUM_KEY_NAME_LENGTH = 60;

/** The services that present a key: the Discord Game Server and the Unity Pro Tools. */
export const API_KEY_SERVICES = ['game_server', 'unity_pro_tools'] as const;

/** A service that presents a key. */
export type ApiKeyService = (typeof API_KEY_SERVICES)[number];

/** How often the last use of one key is written, at most: once a minute. */
const KEY_USE_WRITE_INTERVAL_MS = 60_000;

/** How many of the key's last characters are kept, so its owner can tell their keys apart. */
const LAST_FOUR_LENGTH = 4;

/** Base64url characters in the random part of a key. */
const KEY_BODY_LENGTH = Math.ceil((API_KEY_BYTES * 4) / 3);

/** The exact shape of a key; anything else is never looked up. */
const API_KEY_PATTERN = new RegExp(`^${API_KEY_PREFIX}[A-Za-z0-9_-]{${KEY_BODY_LENGTH}}$`);

/** A key id: a UUID. Anything else is a 404 without a lookup (the database would refuse to compare it). */
const KEY_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;

const TABLE = 'developer_api_keys';

/** The folder of the local key files, beside the local `projects` folder. */
const LOCAL_FOLDER = 'developer-api-keys';

/** One row of `public.developer_api_keys`. */
export interface ApiKeyRecord {
  id: string;
  userId: string;
  name: string;

  /** SHA-256 (hex) of the key. Never answered, never logged. */
  keyHash: string;
  lastFour: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastUsedBy: ApiKeyService | null;
  revokedAt: string | null;
}

/** What a caller saves: the store adds the id and the dates. */
export type NewApiKeyRecord = Pick<ApiKeyRecord, 'userId' | 'name' | 'keyHash' | 'lastFour'>;

/** What the owner sees of a key in a list: never the key and never its hash. */
export type ApiKeySummary = Pick<ApiKeyRecord, 'id' | 'name' | 'lastFour' | 'createdAt' | 'lastUsedAt' | 'lastUsedBy'>;

/** Who a presented key belongs to. */
export interface ApiKeyOwner {
  keyId: string;
  userId: string;
}

/** Store of developer API keys: Supabase in hosted mode, JSON files in local mode. */
export interface DeveloperApiKeyStore {
  /** Saves a new key. */
  insert(record: NewApiKeyRecord): Promise<ApiKeyRecord>;

  /** Every key of this account that is not revoked, oldest first. */
  listActiveByUser(userId: string): Promise<ApiKeyRecord[]>;

  /** The key that is not revoked and has this hash, or `null`. */
  findActiveByHash(keyHash: string): Promise<ApiKeyRecord | null>;

  /** Revokes a key of this account. Answers whether an active key of theirs was revoked. */
  revoke(userId: string, keyId: string, revokedAt: string): Promise<boolean>;

  /** Records when and by which service a key was last used. */
  markUsed(keyId: string, service: ApiKeyService, usedAt: string): Promise<void>;

  /** Every account that holds at least one active key, each once. */
  listActiveOwners(): Promise<string[]>;
}

/** A row as `public.developer_api_keys` holds it. */
interface ApiKeyRow {
  id: string;
  user_id: string;
  name: string;
  key_hash: string;
  last_four: string;
  created_at: string;
  last_used_at: string | null;
  last_used_by: ApiKeyService | null;
  revoked_at: string | null;
}

/**
 * A refusal of a key route, with a sentence the Settings tab shows and a machine-readable `reason`.
 * `apiKeyErrorResponse` answers it; it carries no key, hash or request body.
 */
export class ApiKeyRefusal extends Error {
  readonly name = 'ApiKeyRefusal';
  readonly isRetryable = false;

  /**
   * @param statusCode - The HTTP status, e.g. 409.
   * @param reason - The machine-readable cause, e.g. `too_many_keys`.
   * @param message - The sentence the Settings tab shows.
   */
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}

/** Maps a database row to a record. */
function fromRow(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    keyHash: row.key_hash,
    lastFour: row.last_four,
    createdAt: new Date(row.created_at).toISOString(),
    lastUsedAt: row.last_used_at === null ? null : new Date(row.last_used_at).toISOString(),
    lastUsedBy: row.last_used_by,
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  };
}

/** Keys in `public.developer_api_keys`, through the service-role client. */
export class SupabaseDeveloperApiKeyStore implements DeveloperApiKeyStore {
  /** @param _context - The Remix load context that carries the platform database settings. */
  constructor(private readonly _context?: unknown) {}

  /** @throws When the row cannot be written. */
  async insert(record: NewApiKeyRecord): Promise<ApiKeyRecord> {
    const database = await createAdminClient(this._context);
    const row = { user_id: record.userId, name: record.name, key_hash: record.keyHash, last_four: record.lastFour };
    const { data, error } = await database.from(TABLE).insert(row).select().single();

    if (error) {
      throw new Error(`Failed to save ${TABLE}: ${error.message}`);
    }

    return fromRow(data as ApiKeyRow);
  }

  /** @throws When the table cannot be read. */
  async listActiveByUser(userId: string): Promise<ApiKeyRecord[]> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database
      .from(TABLE)
      .select()
      .eq('user_id', userId)
      .is('revoked_at', null)
      .order('created_at');

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return ((data ?? []) as ApiKeyRow[]).map(fromRow);
  }

  /** @throws When the table cannot be read. */
  async findActiveByHash(keyHash: string): Promise<ApiKeyRecord | null> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database
      .from(TABLE)
      .select()
      .eq('key_hash', keyHash)
      .is('revoked_at', null)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return data ? fromRow(data as ApiKeyRow) : null;
  }

  /** @throws When the row cannot be updated. */
  async revoke(userId: string, keyId: string, revokedAt: string): Promise<boolean> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database
      .from(TABLE)
      .update({ revoked_at: revokedAt })
      .eq('id', keyId)
      .eq('user_id', userId)
      .is('revoked_at', null)
      .select('id');

    if (error) {
      throw new Error(`Failed to revoke in ${TABLE}: ${error.message}`);
    }

    return (data ?? []).length > 0;
  }

  /** @throws When the row cannot be updated. */
  async markUsed(keyId: string, service: ApiKeyService, usedAt: string): Promise<void> {
    const database = await createAdminClient(this._context);
    const { error } = await database
      .from(TABLE)
      .update({ last_used_at: usedAt, last_used_by: service })
      .eq('id', keyId);

    if (error) {
      throw new Error(`Failed to record a key use in ${TABLE}: ${error.message}`);
    }
  }

  /** @throws When the table cannot be read. */
  async listActiveOwners(): Promise<string[]> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database.from(TABLE).select('user_id').is('revoked_at', null);

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return [...new Set(((data ?? []) as Pick<ApiKeyRow, 'user_id'>[]).map((row) => row.user_id))];
  }
}

/** Keys as JSON files, one per key id, for local mode and the tests. */
export class FsDeveloperApiKeyStore implements DeveloperApiKeyStore {
  private readonly _table: FsJsonTable<ApiKeyRecord>;

  /** @param root - The folder of the files. Absent = `developer-api-keys` in the platform's data folder. */
  constructor(root?: string) {
    this._table = new FsJsonTable<ApiKeyRecord>(root ?? path.join(platformDataDir(), LOCAL_FOLDER));
  }

  async insert(record: NewApiKeyRecord): Promise<ApiKeyRecord> {
    const stored: ApiKeyRecord = {
      ...record,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      lastUsedBy: null,
      revokedAt: null,
    };

    await this._table.put(stored);

    return stored;
  }

  async listActiveByUser(userId: string): Promise<ApiKeyRecord[]> {
    const records = await this._table.all();

    return records
      .filter((record) => record.userId === userId && record.revokedAt === null)
      .sort((first, second) => first.createdAt.localeCompare(second.createdAt));
  }

  async findActiveByHash(keyHash: string): Promise<ApiKeyRecord | null> {
    const records = await this._table.all();

    return records.find((record) => record.keyHash === keyHash && record.revokedAt === null) ?? null;
  }

  async revoke(userId: string, keyId: string, revokedAt: string): Promise<boolean> {
    const record = await this._table.get(keyId);

    if (!record || record.userId !== userId || record.revokedAt !== null) {
      return false;
    }

    await this._table.put({ ...record, revokedAt });

    return true;
  }

  async markUsed(keyId: string, service: ApiKeyService, usedAt: string): Promise<void> {
    const record = await this._table.get(keyId);

    if (record) {
      await this._table.put({ ...record, lastUsedAt: usedAt, lastUsedBy: service });
    }
  }

  async listActiveOwners(): Promise<string[]> {
    const records = await this._table.all();

    return [...new Set(records.filter((record) => record.revokedAt === null).map((record) => record.userId))];
  }
}

let testStore: DeveloperApiKeyStore | undefined;
let localStore: FsDeveloperApiKeyStore | undefined;

/** When each key's last use was written, so a busy key is written at most once a minute. */
const lastUseWrites = new Map<string, number>();

/**
 * The key store of this server: Supabase when the platform database is configured, local files otherwise.
 *
 * @param context - The Remix load context.
 */
export function getDeveloperApiKeyStore(context?: unknown): DeveloperApiKeyStore {
  if (testStore) {
    return testStore;
  }

  if (isSupabaseConfigured(context)) {
    return new SupabaseDeveloperApiKeyStore(context);
  }

  localStore ??= new FsDeveloperApiKeyStore();

  return localStore;
}

/** Test seam: every caller gets this store until it is reset with `undefined`. Also forgets the use writes. */
export function setDeveloperApiKeyStore(store: DeveloperApiKeyStore | undefined): void {
  testStore = store;
  lastUseWrites.clear();
}

/**
 * The SHA-256 of a key, as lowercase hex. WebCrypto, so it runs the same under workerd and Node.
 *
 * @param key - The key a caller presented. Never logged or stored.
 * @returns 64 hex characters.
 */
export async function hashApiKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Whether a value has the exact shape of a key. A value that does not is refused without a lookup.
 *
 * @param value - What a caller presented.
 */
export function isApiKeyShaped(value: string): boolean {
  return API_KEY_PATTERN.test(value);
}

/** Makes a new key: the prefix and 32 random bytes as base64url. */
function generateApiKey(): string {
  const randomBytes = crypto.getRandomValues(new Uint8Array(API_KEY_BYTES));

  return `${API_KEY_PREFIX}${Buffer.from(randomBytes).toString('base64url')}`;
}

/** What the owner sees of a key. */
export function toApiKeySummary(record: ApiKeyRecord): ApiKeySummary {
  return {
    id: record.id,
    name: record.name,
    lastFour: record.lastFour,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
    lastUsedBy: record.lastUsedBy,
  };
}

/**
 * The trimmed name of a key.
 *
 * @throws ApiKeyRefusal (400 `name_invalid`) when it is empty, not text, or longer than 60 characters.
 */
function checkedKeyName(name: unknown): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';

  if (trimmed.length === 0 || trimmed.length > MAXIMUM_KEY_NAME_LENGTH) {
    throw new ApiKeyRefusal(
      HTTP_BAD_REQUEST,
      'name_invalid',
      `Give the key a name of 1 to ${MAXIMUM_KEY_NAME_LENGTH} characters.`,
    );
  }

  return trimmed;
}

/**
 * Refuses an account without an active monthly plan, the same rule as the Game Backend (D2).
 *
 * @throws PlanRequiredError (403 `plan_required`) or PlanUnavailableError (503) — never a refusal on a fault.
 */
async function requireActivePlan(userId: string, context: unknown): Promise<void> {
  const access = await checkPlanAccess(userId, context);

  if (access === 'unavailable') {
    throw new PlanUnavailableError();
  }

  if (access === 'not_subscribed') {
    throw new PlanRequiredError('A monthly plan is needed to create an API key.');
  }
}

/**
 * Makes a key for an account with an active plan. The full key is in the answer this once, and never again.
 *
 * @param userId - The verified account, from the session.
 * @param name - The name the developer gave it, 1 to 60 characters.
 * @param context - The Remix load context.
 * @returns The key (show it once) and its stored record.
 * @throws ApiKeyRefusal (400 `name_invalid`, 409 `too_many_keys`), PlanRequiredError (403), PlanUnavailableError
 *   (503), or a store error.
 */
export async function createApiKey(
  userId: string,
  name: unknown,
  context: unknown,
): Promise<{ key: string; record: ApiKeyRecord }> {
  const keyName = checkedKeyName(name);

  await requireActivePlan(userId, context);

  const store = getDeveloperApiKeyStore(context);
  const activeKeys = await store.listActiveByUser(userId);

  if (activeKeys.length >= MAXIMUM_ACTIVE_KEYS) {
    throw new ApiKeyRefusal(
      HTTP_CONFLICT,
      'too_many_keys',
      `You already have ${MAXIMUM_ACTIVE_KEYS} API keys. Revoke one before you create another.`,
    );
  }

  const key = generateApiKey();
  const record = await store.insert({
    userId,
    name: keyName,
    keyHash: await hashApiKey(key),
    lastFour: key.slice(-LAST_FOUR_LENGTH),
  });

  logger.info(`API key ${record.id} created for ${userId}`);

  return { key, record };
}

/**
 * The active keys of an account, as their owner sees them.
 *
 * @param userId - The verified account, from the session.
 * @param context - The Remix load context.
 */
export async function listApiKeys(userId: string, context: unknown): Promise<ApiKeySummary[]> {
  const records = await getDeveloperApiKeyStore(context).listActiveByUser(userId);

  return records.map(toApiKeySummary);
}

/**
 * Revokes one of the account's keys at once. Another account's key, an unknown id and a key already revoked are
 * the same 404, so the route tells nobody which key ids exist.
 *
 * @param userId - The verified account, from the session.
 * @param keyId - The id of the key to revoke.
 * @param context - The Remix load context.
 * @throws NotFoundError (404) when this account has no such active key.
 */
export async function revokeApiKey(userId: string, keyId: string, context: unknown): Promise<void> {
  const isRevoked =
    KEY_ID_PATTERN.test(keyId) &&
    (await getDeveloperApiKeyStore(context).revoke(userId, keyId, new Date().toISOString()));

  if (!isRevoked) {
    throw new NotFoundError('No such API key.');
  }

  logger.info(`API key ${keyId} revoked by ${userId}`);
}

/**
 * Who a presented key belongs to: its SHA-256 is looked up among the keys that are not revoked.
 *
 * @param presentedKey - The key a caller sent. A value without the key's shape is never looked up.
 * @param context - The Remix load context.
 * @returns The key id and its owner, or `null` for an unknown or revoked key (the caller must not tell them apart).
 * @throws When the store cannot be read.
 */
export async function findActiveKeyOwner(presentedKey: string, context?: unknown): Promise<ApiKeyOwner | null> {
  if (!isApiKeyShaped(presentedKey)) {
    return null;
  }

  const record = await getDeveloperApiKeyStore(context).findActiveByHash(await hashApiKey(presentedKey));

  return record ? { keyId: record.id, userId: record.userId } : null;
}

/**
 * Records that a key was used, at most once a minute per key, so the owner sees when and where. Never throws: a
 * failed write must never fail the check that used the key.
 *
 * @param keyId - The key that was used.
 * @param service - The service that presented it.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 */
export async function noteKeyUse(
  keyId: string,
  service: ApiKeyService,
  context?: unknown,
  now: number = Date.now(),
): Promise<void> {
  const lastWrite = lastUseWrites.get(keyId);

  if (lastWrite !== undefined && now - lastWrite < KEY_USE_WRITE_INTERVAL_MS) {
    return;
  }

  lastUseWrites.set(keyId, now);

  try {
    await getDeveloperApiKeyStore(context).markUsed(keyId, service, new Date(now).toISOString());
  } catch (error) {
    logger.warn(`Could not record the use of API key ${keyId}: ${(error as Error).message}`);
  }
}

/**
 * Turns an error of a key route into its JSON answer: an `ApiKeyRefusal` keeps its sentence and `reason`,
 * everything else goes through the app's `errorResponse`. Every answer is `no-store`.
 *
 * @param error - What the route threw.
 * @returns The response.
 */
export function apiKeyErrorResponse(error: unknown): Response {
  const response =
    error instanceof ApiKeyRefusal
      ? json(
          {
            error: true,
            message: error.message,
            statusCode: error.statusCode,
            isRetryable: false,
            reason: error.reason,
          },
          { status: error.statusCode },
        )
      : errorResponse(error);

  response.headers.set('Cache-Control', 'no-store');

  return response;
}
