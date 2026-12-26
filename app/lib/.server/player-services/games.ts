/**
 * The games CODEWRX Player Services know (codewrx-player-services D14).
 *
 * A game is known platform-wide by its game key: `cwx-` and 20 lowercase letters or digits, made by the server the
 * first time a project's owner reads its status or opens it. A project has exactly one key; a remix or a second
 * project gets its own. In the Player Services store the key is the game's `game_id`.
 *
 * The registry row holds the owner, the name players see on the question page, the owner's display name, the return
 * addresses the developer added, the project's game-services gate and its Game Backend ref. Hosted mode keeps the
 * rows in `public.player_services_games` (migrations 0040, 0041); local mode keeps them as JSON files beside the
 * local project store.
 *
 * 🔴 Nothing here is about a player: players, their tokens and their scores live only in the store.
 */
import path from 'node:path';
import { readPlayerServicesConfig } from './config';
import { ensureStoreGame } from './store';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { FsJsonTable } from '~/lib/.server/projects/store';
import type { Project } from '~/lib/.server/projects/types';
import type { AuthUser } from '~/lib/.server/supabase/auth';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('player-services');

/** A game key: `cwx-` and 20 lowercase letters or digits. A valid kit game ID. */
export const GAME_KEY_PATTERN = /^cwx-[a-z0-9]{20}$/;

/** What every game key starts with. */
const GAME_KEY_PREFIX = 'cwx-';

/** How many random characters follow the prefix. */
const GAME_KEY_RANDOM_LENGTH = 20;

/** The characters a game key is drawn from. */
const GAME_KEY_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Random bytes at or above this are drawn again, so every character of the alphabet is equally likely. */
const UNBIASED_BYTE_LIMIT = 256 - (256 % GAME_KEY_ALPHABET.length);

/** One game as CODEWRX Player Services know it (`public.player_services_games`). Holds nothing secret. */
export interface PlayerServicesGame {
  gameKey: string;
  projectId: string;
  ownerId: string;

  /** The name players see on the question page; `''` until the developer names the game. */
  title: string;

  /** The owner's display name, as last seen. */
  developerName: string;

  /** Origins the developer added, e.g. `https://play.example.com`. At most 50. */
  returnAddresses: string[];

  /**
   * The project's gate as the App Builder last reported it (`enabled` in its settings file, game-services-gate D4).
   * `false` leaves the game out of `GET /api/game-backend/projects`; `ensure` sets it back to `true`.
   */
  gameServicesEnabled: boolean;

  /** The project's Game Backend ref as last seen, or `null`. */
  backendRef: string | null;

  /** When the game was made in the store, or `null` while that is still owed. */
  storeReadyAt: string | null;

  /** When a player first finished a sign-in, or `null`. Decides whether the notice sweep visits the owner. */
  firstUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A game about to be recorded: the store stamps the dates. */
export type NewPlayerServicesGame = Omit<PlayerServicesGame, 'createdAt' | 'updatedAt'>;

/** The fields a caller may change. */
export type PlayerServicesGamePatch = Partial<
  Pick<
    PlayerServicesGame,
    | 'title'
    | 'developerName'
    | 'returnAddresses'
    | 'gameServicesEnabled'
    | 'backendRef'
    | 'storeReadyAt'
    | 'firstUsedAt'
  >
>;

/** Store of games: Supabase in hosted mode, JSON files in local mode (the shape of `GameBackendStore`). */
export interface PlayerServicesGameStore {
  /** The game with this key, or `null`. */
  getByKey(gameKey: string): Promise<PlayerServicesGame | null>;

  /** The game of this project, or `null`. */
  getByProject(projectId: string): Promise<PlayerServicesGame | null>;

  /** Inserts the game; when the project already has one, answers that one unchanged. */
  create(game: NewPlayerServicesGame): Promise<PlayerServicesGame>;

  /** Changes the given fields. @returns The changed game, or `null` when there is no game with this key. */
  update(gameKey: string, patch: PlayerServicesGamePatch): Promise<PlayerServicesGame | null>;

  /** Every owner of a game with `firstUsedAt` set, each once. */
  listActiveOwners(): Promise<string[]>;

  /** Forgets a game. Removing one that is not there is fine. */
  remove(gameKey: string): Promise<void>;
}

/** A row as `public.player_services_games` holds it. */
interface PlayerServicesGameRow {
  game_key: string;
  project_id: string;
  owner_id: string;
  title: string;
  developer_name: string;
  return_addresses: string[] | null;
  game_services_enabled: boolean | null;
  backend_ref: string | null;
  store_ready_at: string | null;
  first_used_at: string | null;
  created_at: string;
  updated_at: string;
}

/** A local file: the game, keyed by its game key for `FsJsonTable`. */
type StoredPlayerServicesGame = PlayerServicesGame & { id: string };

const TABLE = 'player_services_games';

/** The folder of the local game files, beside the local `projects` folder. */
const LOCAL_FOLDER = 'player-services-games';

/** The column of each field a caller may change. */
const COLUMN_BY_PATCH_FIELD: Readonly<Record<keyof PlayerServicesGamePatch, keyof PlayerServicesGameRow>> = {
  title: 'title',
  developerName: 'developer_name',
  returnAddresses: 'return_addresses',
  gameServicesEnabled: 'game_services_enabled',
  backendRef: 'backend_ref',
  storeReadyAt: 'store_ready_at',
  firstUsedAt: 'first_used_at',
};

/** What the store calls a game the developer has not named yet. */
const UNTITLED_GAME_NAME = 'Untitled game';

/** Maps a database row to a game. */
function fromRow(row: PlayerServicesGameRow): PlayerServicesGame {
  return {
    gameKey: row.game_key,
    projectId: row.project_id,
    ownerId: row.owner_id,
    title: row.title,
    developerName: row.developer_name,
    returnAddresses: row.return_addresses ?? [],
    gameServicesEnabled: row.game_services_enabled !== false,
    backendRef: row.backend_ref ?? null,
    storeReadyAt: row.store_ready_at ?? null,
    firstUsedAt: row.first_used_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Maps a new game to the columns an insert writes; the database stamps the dates. */
function toNewRow(game: NewPlayerServicesGame): Omit<PlayerServicesGameRow, 'created_at' | 'updated_at'> {
  return {
    game_key: game.gameKey,
    project_id: game.projectId,
    owner_id: game.ownerId,
    title: game.title,
    developer_name: game.developerName,
    return_addresses: game.returnAddresses,
    game_services_enabled: game.gameServicesEnabled,
    backend_ref: game.backendRef,
    store_ready_at: game.storeReadyAt,
    first_used_at: game.firstUsedAt,
  };
}

/** Maps a patch to the columns an update writes, leaving out every field the patch does not name. */
function toPatchRow(patch: PlayerServicesGamePatch): Partial<PlayerServicesGameRow> {
  const changedColumns: Record<string, unknown> = {};

  for (const field of Object.keys(COLUMN_BY_PATCH_FIELD) as (keyof PlayerServicesGamePatch)[]) {
    if (patch[field] !== undefined) {
      changedColumns[COLUMN_BY_PATCH_FIELD[field]] = patch[field];
    }
  }

  return changedColumns as Partial<PlayerServicesGameRow>;
}

/** Drops the fields a patch leaves `undefined`, so spreading it never clears a stored value. */
function definedFieldsOf(patch: PlayerServicesGamePatch): PlayerServicesGamePatch {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
}

/**
 * Drops the file key from a stored game. A file written before the gate existed reads as on, and the sign-in
 * provider such a file may still carry is dropped (migration 0041's counterpart for local files).
 */
function fromFile(stored: StoredPlayerServicesGame): PlayerServicesGame {
  const {
    id: _gameKey,
    signInProvider: _retiredSignInProvider,
    ...game
  } = stored as StoredPlayerServicesGame & {
    signInProvider?: unknown;
  };

  return { ...game, gameServicesEnabled: game.gameServicesEnabled !== false };
}

/** Games in `public.player_services_games`, through the service-role client. */
export class SupabasePlayerServicesGameStore implements PlayerServicesGameStore {
  /** @param _context - The Remix load context that carries the platform database settings. */
  constructor(private readonly _context?: unknown) {}

  /** @throws When the table cannot be read. */
  async getByKey(gameKey: string): Promise<PlayerServicesGame | null> {
    return this._getBy('game_key', gameKey);
  }

  /** @throws When the table cannot be read. */
  async getByProject(projectId: string): Promise<PlayerServicesGame | null> {
    return this._getBy('project_id', projectId);
  }

  /** @throws When the row cannot be written or the project's existing game cannot be read. */
  async create(game: NewPlayerServicesGame): Promise<PlayerServicesGame> {
    const database = await createAdminClient(this._context);

    // A project that already has a game inserts nothing, so two first reads at once cannot make two keys.
    const { data, error } = await database
      .from(TABLE)
      .upsert(toNewRow(game), { onConflict: 'project_id', ignoreDuplicates: true })
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to save ${TABLE}: ${error.message}`);
    }

    if (data) {
      return fromRow(data as PlayerServicesGameRow);
    }

    const existing = await this.getByProject(game.projectId);

    if (!existing) {
      throw new Error(`Failed to save ${TABLE}: the game of project ${game.projectId} was not recorded.`);
    }

    return existing;
  }

  /** @throws When the row cannot be updated. */
  async update(gameKey: string, patch: PlayerServicesGamePatch): Promise<PlayerServicesGame | null> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database
      .from(TABLE)
      .update({ ...toPatchRow(patch), updated_at: new Date().toISOString() })
      .eq('game_key', gameKey)
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to update ${TABLE}: ${error.message}`);
    }

    return data ? fromRow(data as PlayerServicesGameRow) : null;
  }

  /** @throws When the table cannot be read. */
  async listActiveOwners(): Promise<string[]> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database.from(TABLE).select('owner_id').not('first_used_at', 'is', null);

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return [...new Set(((data ?? []) as Pick<PlayerServicesGameRow, 'owner_id'>[]).map((row) => row.owner_id))];
  }

  /** @throws When the row cannot be deleted. */
  async remove(gameKey: string): Promise<void> {
    const database = await createAdminClient(this._context);
    const { error } = await database.from(TABLE).delete().eq('game_key', gameKey);

    if (error) {
      throw new Error(`Failed to delete from ${TABLE}: ${error.message}`);
    }
  }

  /**
   * Reads the one game whose unique column holds a value.
   *
   * @param column - `game_key` or `project_id`; both are unique.
   * @param value - The value to find.
   * @throws When the table cannot be read.
   */
  private async _getBy(column: 'game_key' | 'project_id', value: string): Promise<PlayerServicesGame | null> {
    const database = await createAdminClient(this._context);
    const { data, error } = await database.from(TABLE).select().eq(column, value).maybeSingle();

    if (error) {
      throw new Error(`Failed to read ${TABLE}: ${error.message}`);
    }

    return data ? fromRow(data as PlayerServicesGameRow) : null;
  }
}

/** Games as JSON files, one per game key, for local mode and the tests. */
export class FsPlayerServicesGameStore implements PlayerServicesGameStore {
  private readonly _table: FsJsonTable<StoredPlayerServicesGame>;

  /** True when no folder was given, so the files are this server's own registry in the platform's data folder. */
  private readonly _isPlatformFolder: boolean;

  /** @param root - The folder of the files. Absent = `player-services-games` in the platform's data folder. */
  constructor(root?: string) {
    this._isPlatformFolder = root === undefined;
    this._table = new FsJsonTable<StoredPlayerServicesGame>(root ?? path.join(platformDataDir(), LOCAL_FOLDER));
  }

  async getByKey(gameKey: string): Promise<PlayerServicesGame | null> {
    const stored = await this._table.get(gameKey);

    return stored ? fromFile(stored) : null;
  }

  async getByProject(projectId: string): Promise<PlayerServicesGame | null> {
    const storedGames = await this._table.all();
    const stored = storedGames.find((candidate) => candidate.projectId === projectId);

    return stored ? fromFile(stored) : null;
  }

  async create(game: NewPlayerServicesGame): Promise<PlayerServicesGame> {
    const existing = await this.getByProject(game.projectId);

    if (existing) {
      return existing;
    }

    this._refuseTestWrite();

    const now = new Date().toISOString();
    const stored: StoredPlayerServicesGame = { ...game, id: game.gameKey, createdAt: now, updatedAt: now };

    await this._table.put(stored);

    return fromFile(stored);
  }

  async update(gameKey: string, patch: PlayerServicesGamePatch): Promise<PlayerServicesGame | null> {
    const existing = await this._table.get(gameKey);

    if (!existing) {
      return null;
    }

    this._refuseTestWrite();

    const stored: StoredPlayerServicesGame = {
      ...existing,
      ...definedFieldsOf(patch),
      updatedAt: new Date().toISOString(),
    };

    // A file written before the gate existed loses its retired sign-in provider the first time it is written again.
    delete (stored as StoredPlayerServicesGame & { signInProvider?: unknown }).signInProvider;

    await this._table.put(stored);

    return fromFile(stored);
  }

  async listActiveOwners(): Promise<string[]> {
    const storedGames = await this._table.all();
    const usedGames = storedGames.filter((stored) => stored.firstUsedAt !== null);

    return [...new Set(usedGames.map((stored) => stored.ownerId))];
  }

  async remove(gameKey: string): Promise<void> {
    this._refuseTestWrite();
    await this._table.remove(gameKey);
  }

  /**
   * Keeps a test run out of the developer's own registry. Every status read makes a project's game, so a spec
   * that drives a status route without a stand-in registry would otherwise leave a game file behind on each run
   * (the rule of `emailFetch` in `email/resend.ts`).
   *
   * @throws Under vitest, when this store is the platform's own folder.
   */
  private _refuseTestWrite(): void {
    if (this._isPlatformFolder && process.env.VITEST) {
      throw new Error('A test must never write the local game registry. Call setPlayerServicesGameStore first.');
    }
  }
}

let testStore: PlayerServicesGameStore | undefined;
let localStore: FsPlayerServicesGameStore | undefined;

/**
 * The game registry of this server: Supabase when the platform database is configured, local files otherwise.
 *
 * @param context - The Remix load context.
 * @returns The store every caller shares.
 */
export function getPlayerServicesGameStore(context?: unknown): PlayerServicesGameStore {
  if (testStore) {
    return testStore;
  }

  if (isSupabaseConfigured(context)) {
    return new SupabasePlayerServicesGameStore(context);
  }

  localStore ??= new FsPlayerServicesGameStore();

  return localStore;
}

/**
 * Test seam: every caller gets this store until it is reset with `undefined`.
 *
 * @param store - The stand-in registry, or `undefined` for the real one.
 */
export function setPlayerServicesGameStore(store: PlayerServicesGameStore | undefined): void {
  testStore = store;
}

/**
 * Makes a new game key from 20 random characters of `abcdefghijklmnopqrstuvwxyz0123456789`.
 *
 * @returns A key matching `GAME_KEY_PATTERN`, e.g. `cwx-0a1b2c3d4e5f6g7h8i9j`.
 */
export function newGameKey(): string {
  let randomCharacters = '';

  while (randomCharacters.length < GAME_KEY_RANDOM_LENGTH) {
    const randomBytes = crypto.getRandomValues(new Uint8Array(GAME_KEY_RANDOM_LENGTH));
    const unbiasedBytes = [...randomBytes].filter((randomByte) => randomByte < UNBIASED_BYTE_LIMIT);

    randomCharacters += unbiasedBytes
      .map((randomByte) => GAME_KEY_ALPHABET[randomByte % GAME_KEY_ALPHABET.length])
      .join('');
  }

  return `${GAME_KEY_PREFIX}${randomCharacters.slice(0, GAME_KEY_RANDOM_LENGTH)}`;
}

/**
 * Makes the game in the store when that is still owed and Player Services are configured. Calling the store for a
 * game it already has changes nothing.
 *
 * @param registry - The game registry.
 * @param game - The project's game.
 * @param context - The Remix load context.
 * @returns The game, with `storeReadyAt` set when the store made it now. Never throws for a store fault: it is
 *   logged, and the game is still owed.
 */
async function makeStoreGameIfOwed(
  registry: PlayerServicesGameStore,
  game: PlayerServicesGame,
  context: unknown,
): Promise<PlayerServicesGame> {
  if (game.storeReadyAt !== null) {
    return game;
  }

  const config = readPlayerServicesConfig(context);

  if (config === null) {
    return game;
  }

  const made = await ensureStoreGame(config, game.gameKey, game.title || UNTITLED_GAME_NAME);

  if (!made.ok) {
    logger.error(`Could not make game ${game.gameKey} in the store: ${made.code}`);

    return game;
  }

  return (await registry.update(game.gameKey, { storeReadyAt: new Date().toISOString() })) ?? game;
}

/**
 * Brings a recorded game up to date with its project and owner.
 *
 * @param registry - The game registry.
 * @param game - The game as recorded.
 * @param backendRef - The project's Game Backend ref now, or `null`.
 * @param developerName - The owner's display name now.
 * @param title - A name for the game, used only while the game has none.
 * @returns The game, changed only when something differed.
 */
async function refreshGame(
  registry: PlayerServicesGameStore,
  game: PlayerServicesGame,
  backendRef: string | null,
  developerName: string,
  title: string,
): Promise<PlayerServicesGame> {
  const patch: PlayerServicesGamePatch = {};

  if (game.backendRef !== backendRef) {
    patch.backendRef = backendRef;
  }

  if (game.developerName !== developerName) {
    patch.developerName = developerName;
  }

  if (game.title.length === 0 && title.length > 0) {
    patch.title = title;
  }

  if (Object.keys(patch).length === 0) {
    return game;
  }

  return (await registry.update(game.gameKey, patch)) ?? game;
}

/**
 * The project's game, made on first call with its gate on. An existing row gets `backendRef` and `developerName` refreshed when they changed
 * and `title` set when it is empty and one is given. Also makes the game in the store when that is still owed and
 * Player Services are configured; a store failure is logged and never thrown.
 *
 * @param project - The project, as the owner guard read it.
 * @param owner - The project's owner, signed in.
 * @param context - The Remix load context.
 * @param options - `title`: a name for the game, used only while the game has none.
 * @returns The project's one game.
 * @throws When the registry cannot be read or written.
 */
export async function ensureGameOfProject(
  project: Pick<Project, 'id' | 'userId' | 'gameBackendRef'>,
  owner: Pick<AuthUser, 'displayName'>,
  context: unknown,
  options?: { title?: string },
): Promise<PlayerServicesGame> {
  const registry = getPlayerServicesGameStore(context);
  const backendRef = project.gameBackendRef ? project.gameBackendRef : null;
  const title = options?.title?.trim() ?? '';
  const existing = await registry.getByProject(project.id);

  const game = existing
    ? await refreshGame(registry, existing, backendRef, owner.displayName, title)
    : await registry.create({
        gameKey: newGameKey(),
        projectId: project.id,
        ownerId: project.userId,
        title,
        developerName: owner.displayName,
        returnAddresses: [],
        gameServicesEnabled: true,
        backendRef,
        storeReadyAt: null,
        firstUsedAt: null,
      });

  return makeStoreGameIfOwed(registry, game, context);
}

/**
 * Records a project's game again under the key it had, after this server lost its registry file: the players and
 * boards in the store belong to the key, so a new one would leave them behind. The name, the return addresses and the
 * first use were only in the lost file. The store's half is checked again by the next `ensureGameOfProject`.
 *
 * A project that has a game keeps it. A key another project holds is not given twice: this project then gets a new
 * one the next time it is opened, like any copy.
 *
 * @param project - The restored project.
 * @param owner - The project's owner.
 * @param context - The Remix load context.
 * @param known - The key and the gate, as the project's settings file holds them.
 */
export async function restoreGameOfProject(
  project: Pick<Project, 'id' | 'userId' | 'gameBackendRef'>,
  owner: Pick<AuthUser, 'displayName'>,
  context: unknown,
  known: { gameKey: string; gameServicesEnabled: boolean },
): Promise<void> {
  const registry = getPlayerServicesGameStore(context);

  if (!GAME_KEY_PATTERN.test(known.gameKey)) {
    return;
  }

  if ((await registry.getByProject(project.id)) || (await registry.getByKey(known.gameKey))) {
    return;
  }

  await registry.create({
    gameKey: known.gameKey,
    projectId: project.id,
    ownerId: project.userId,
    title: '',
    developerName: owner.displayName,
    returnAddresses: [],
    gameServicesEnabled: known.gameServicesEnabled,
    backendRef: project.gameBackendRef ?? null,
    storeReadyAt: null,
    firstUsedAt: null,
  });
}

/**
 * Records the project's game-services gate as the App Builder read it from the settings file (game-services-gate
 * D4). Unlike `ensureGameOfProject` it never makes the game in the store: a project whose gate is off gets a
 * registry row only so the Game Backends list can leave it out.
 *
 * @param project - The project, as the owner guard read it.
 * @param owner - The project's owner, signed in.
 * @param context - The Remix load context.
 * @param isEnabled - The gate: `false` when the file says `"enabled": false`.
 * @returns The project's game, with the gate recorded.
 * @throws When the registry cannot be read or written.
 */
export async function recordGameServicesGate(
  project: Pick<Project, 'id' | 'userId' | 'gameBackendRef'>,
  owner: Pick<AuthUser, 'displayName'>,
  context: unknown,
  isEnabled: boolean,
): Promise<PlayerServicesGame> {
  const registry = getPlayerServicesGameStore(context);
  const existing = await registry.getByProject(project.id);

  if (existing === null) {
    return registry.create({
      gameKey: newGameKey(),
      projectId: project.id,
      ownerId: project.userId,
      title: '',
      developerName: owner.displayName,
      returnAddresses: [],
      gameServicesEnabled: isEnabled,
      backendRef: project.gameBackendRef ? project.gameBackendRef : null,
      storeReadyAt: null,
      firstUsedAt: null,
    });
  }

  if (existing.gameServicesEnabled === isEnabled) {
    return existing;
  }

  return (await registry.update(existing.gameKey, { gameServicesEnabled: isEnabled })) ?? existing;
}
