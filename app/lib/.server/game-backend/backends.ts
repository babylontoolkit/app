/**
 * Which codewrx account owns each Game Backend (supabase-game-backend D36).
 *
 * A backend is one of the developer's own Supabase projects, keyed by its project ref. The record holds the
 * owner and the SHA-256 of the backend key, never the key itself: the key lives only in the developer's
 * Supabase, so this table alone cannot ask for a pass. It also records the backend's Supabase URL and publishable
 * key (codewrx-api-key D10, migration 0039): public values the game's page already ships, which a game server
 * holding its owner's API key learns its backends from (D9). Hosted mode keeps the rows in `public.game_backends`
 * (migration 0038); local mode keeps them as JSON files beside the local project store.
 */
import path from 'node:path';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { FsJsonTable } from '~/lib/.server/projects/store';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';

/** One row of `public.game_backends`. */
export interface GameBackendRecord {
  projectRef: string;
  userId: string;
  keyHash: string;

  /** The backend's Supabase URL, or `null` until setup or a Backend panel read records it. Public. */
  supabaseUrl: string | null;

  /** The backend's publishable key, or `null` until setup or a Backend panel read records it. Public. */
  publishableKey: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * What a caller saves: the store stamps the dates. An address field left out keeps the value already stored
 * (`null` for a new backend).
 */
export type NewGameBackendRecord = Pick<GameBackendRecord, 'projectRef' | 'userId' | 'keyHash'> &
  Partial<Pick<GameBackendRecord, 'supabaseUrl' | 'publishableKey'>>;

/** Store of backends: Supabase in hosted mode, JSON files in local mode (like `ProjectStore`). */
export interface GameBackendStore {
  /** The backend with this Supabase project ref, or `null`. */
  get(projectRef: string): Promise<GameBackendRecord | null>;

  /** Every backend this account owns. */
  listByUser(userId: string): Promise<GameBackendRecord[]>;

  /** Every account that owns at least one backend, each once. */
  listOwners(): Promise<string[]>;

  /** Insert or replace the row; a takeover changes `userId` and `keyHash`. */
  save(record: NewGameBackendRecord): Promise<GameBackendRecord>;

  /** Records the backend's public address, changing only those two fields. A backend not recorded is left alone. */
  setAddress(projectRef: string, supabaseUrl: string, publishableKey: string | null): Promise<void>;

  /** Forget a backend. Removing one that is not there is fine. */
  remove(projectRef: string): Promise<void>;
}

/** A row as `public.game_backends` holds it. */
interface GameBackendRow {
  project_ref: string;
  user_id: string;
  key_hash: string;
  supabase_url: string | null;
  publishable_key: string | null;
  created_at: string;
  updated_at: string;
}

/** A local file: the record, keyed by its project ref for `FsJsonTable`. */
type StoredGameBackend = GameBackendRecord & { id: string };

const TABLE = 'game_backends';

/** The folder of the local backend files, beside the local `projects` folder. */
const LOCAL_FOLDER = 'game-backends';

/**
 * The SHA-256 of a backend key, as lowercase hex. WebCrypto, so it runs the same under workerd and Node.
 *
 * @param key - The backend key a backend presented. Never logged or stored.
 * @returns 64 hex characters.
 */
export async function hashBackendKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Maps a database row to a record. */
function fromRow(row: GameBackendRow): GameBackendRecord {
  return {
    projectRef: row.project_ref,
    userId: row.user_id,
    keyHash: row.key_hash,
    supabaseUrl: row.supabase_url ?? null,
    publishableKey: row.publishable_key ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Drops the file key from a stored record. A file written before the address existed has none. */
function fromFile({ id: _projectRef, ...record }: StoredGameBackend): GameBackendRecord {
  return { ...record, supabaseUrl: record.supabaseUrl ?? null, publishableKey: record.publishableKey ?? null };
}

/** Backends in `public.game_backends`, through the service-role client. */
export class SupabaseGameBackendStore implements GameBackendStore {
  /** @param _context - The Remix load context that carries the platform database settings. */
  constructor(private readonly _context?: unknown) {}

  /** @throws When the table cannot be read. */
  async get(projectRef: string): Promise<GameBackendRecord | null> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database.from(TABLE).select().eq('project_ref', projectRef).maybeSingle();

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return data ? fromRow(data as GameBackendRow) : null;
  }

  /** @throws When the table cannot be read. */
  async listByUser(userId: string): Promise<GameBackendRecord[]> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database.from(TABLE).select().eq('user_id', userId).order('project_ref');

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return ((data ?? []) as GameBackendRow[]).map(fromRow);
  }

  /** @throws When the table cannot be read. */
  async listOwners(): Promise<string[]> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database.from(TABLE).select('user_id');

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return [...new Set(((data ?? []) as Pick<GameBackendRow, 'user_id'>[]).map((row) => row.user_id))];
  }

  /** @throws When the row cannot be written. */
  async save(record: NewGameBackendRecord): Promise<GameBackendRecord> {
    const database = await createAdminClient(this._context);
    const row = {
      project_ref: record.projectRef,
      user_id: record.userId,
      key_hash: record.keyHash,
      supabase_url: record.supabaseUrl,
      publishable_key: record.publishableKey,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await database.from(TABLE).upsert(row, { onConflict: 'project_ref' }).select().single();

    if (error) {
      throw new Error(`Failed to save ${TABLE}: ${error.message}`);
    }

    return fromRow(data as GameBackendRow);
  }

  /** @throws When the row cannot be updated. */
  async setAddress(projectRef: string, supabaseUrl: string, publishableKey: string | null): Promise<void> {
    const database = await createAdminClient(this._context);
    const { error } = await database
      .from(TABLE)
      .update({ supabase_url: supabaseUrl, publishable_key: publishableKey, updated_at: new Date().toISOString() })
      .eq('project_ref', projectRef);

    if (error) {
      throw new Error(`Failed to record the address in ${TABLE}: ${error.message}`);
    }
  }

  /** @throws When the row cannot be deleted. */
  async remove(projectRef: string): Promise<void> {
    const database = await createAdminClient(this._context);
    const { error } = await database.from(TABLE).delete().eq('project_ref', projectRef);

    if (error) {
      throw new Error(`Failed to delete from ${TABLE}: ${error.message}`);
    }
  }
}

/** Backends as JSON files, one per project ref, for local mode and the tests. */
export class FsGameBackendStore implements GameBackendStore {
  private readonly _table: FsJsonTable<StoredGameBackend>;

  /** @param root - The folder of the files. Absent = `game-backends` in the platform's data folder. */
  constructor(root?: string) {
    this._table = new FsJsonTable<StoredGameBackend>(root ?? path.join(platformDataDir(), LOCAL_FOLDER));
  }

  async get(projectRef: string): Promise<GameBackendRecord | null> {
    const stored = await this._table.get(projectRef);

    return stored ? fromFile(stored) : null;
  }

  async listByUser(userId: string): Promise<GameBackendRecord[]> {
    const rows = await this._table.all();

    return rows
      .filter((row) => row.userId === userId)
      .map(fromFile)
      .sort((first, second) => first.projectRef.localeCompare(second.projectRef));
  }

  async listOwners(): Promise<string[]> {
    const rows = await this._table.all();

    return [...new Set(rows.map((row) => row.userId))];
  }

  async save(record: NewGameBackendRecord): Promise<GameBackendRecord> {
    const now = new Date().toISOString();
    const existing = await this._table.get(record.projectRef);
    const stored: StoredGameBackend = {
      ...record,
      supabaseUrl: record.supabaseUrl === undefined ? (existing?.supabaseUrl ?? null) : record.supabaseUrl,
      publishableKey: record.publishableKey === undefined ? (existing?.publishableKey ?? null) : record.publishableKey,
      id: record.projectRef,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    await this._table.put(stored);

    return fromFile(stored);
  }

  async setAddress(projectRef: string, supabaseUrl: string, publishableKey: string | null): Promise<void> {
    const existing = await this._table.get(projectRef);

    if (existing) {
      await this._table.put({ ...existing, supabaseUrl, publishableKey, updatedAt: new Date().toISOString() });
    }
  }

  async remove(projectRef: string): Promise<void> {
    await this._table.remove(projectRef);
  }
}

let testStore: GameBackendStore | undefined;
let localStore: FsGameBackendStore | undefined;

/**
 * The backend store of this server: Supabase when the platform database is configured, local files otherwise.
 *
 * @param context - The Remix load context.
 */
export function getGameBackendStore(context?: unknown): GameBackendStore {
  if (testStore) {
    return testStore;
  }

  if (isSupabaseConfigured(context)) {
    return new SupabaseGameBackendStore(context);
  }

  localStore ??= new FsGameBackendStore();

  return localStore;
}

/** Test seam: every caller gets this store until it is reset with `undefined`. */
export function setGameBackendStore(store: GameBackendStore | undefined): void {
  testStore = store;
}
