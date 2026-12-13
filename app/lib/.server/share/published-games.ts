/**
 * The record of a published game (SPEC §4.8).
 *
 * A project lives on its owner's computer; a published game is the one thing we host, so it has its own
 * record beside its build files at `builds/<shareId>/`. It names no project: deleting the project leaves
 * the game online.
 *
 * Two backends behind one interface, like the project store: Supabase, or JSON files in local development.
 * This module only stores records. Publishing, taking offline and staff removal also move files, and live
 * in `publish.ts`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { platformDataDir } from '~/lib/.server/platform-dir';
import { FsJsonTable } from '~/lib/.server/projects/store';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import type { GalleryStatus, PublishedGame } from '~/types/published-game';
import { createScopedLogger } from '~/utils/logger';

export type { GalleryStatus, PublishedGame } from '~/types/published-game';

const logger = createScopedLogger('share.published-games');

/** A game about to be created. The store sets the dates. */
export type NewPublishedGame = Omit<PublishedGame, 'publishedAt' | 'updatedAt' | 'removedAt'>;

/** What may change on a game. A key given as `undefined` clears that field; an absent key is kept. */
export type PublishedGamePatch = Partial<
  Pick<
    PublishedGame,
    'title' | 'description' | 'slug' | 'soloLaunch' | 'repositoryUrl' | 'galleryStatus' | 'buildBytes'
  >
>;

/**
 * Where game records are kept. Both backends follow the same rules:
 *
 * - a game staff removed keeps its record, is never listed publicly, and refuses every later change;
 * - an unknown id is `null`, never an error;
 * - lists are newest first.
 */
export interface PublishedGameStore {
  /** One game by its public id, removed ones included: check `removedAt` before serving it. */
  get(shareId: string): Promise<PublishedGame | null>;

  /** One account's games, including any that staff removed. */
  listByOwner(userId: string): Promise<PublishedGame[]>;

  /** Games staff approved for the gallery. */
  listApproved(limit: number): Promise<PublishedGame[]>;

  /** Games waiting for a gallery review. */
  listSubmissions(limit: number): Promise<PublishedGame[]>;

  create(game: NewPublishedGame): Promise<PublishedGame>;

  /** @returns The changed game, or `null` when there is no such game or staff removed it. */
  update(shareId: string, patch: PublishedGamePatch): Promise<PublishedGame | null>;

  /** @returns The changed game, or `null` when there is no such game or staff removed it. */
  setGalleryStatus(shareId: string, status: GalleryStatus): Promise<PublishedGame | null>;

  /**
   * Mark a game as taken down by staff and drop it from the gallery. Marking it twice keeps the first date.
   * Call `removeGameByStaff` (`publish.ts`) instead: it also deletes the files and closes the reports.
   */
  markRemoved(shareId: string): Promise<PublishedGame | null>;

  /** Forget a game. Delete its files first: the id is the only way to find them. */
  delete(shareId: string): Promise<void>;
}

/*
 * ---------------------------------------------------------------------------------------------
 * Filesystem
 * ---------------------------------------------------------------------------------------------
 */

type StoredGame = PublishedGame & { id: string };

/** The share fields a project file carried before games had a record of their own. */
interface SharedProjectFile {
  userId?: string;
  name?: string;
  shareId?: string;
  shareTitle?: string;
  shareDescription?: string;
  shareSlug?: string;
  sharedAt?: string;
  soloLaunch?: boolean;
  galleryStatus?: GalleryStatus;
}

/** A share id may come from a public address, so it is checked before it names a file. */
const SAFE_SHARE_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/** Written once the old shared projects have their records, so a game taken offline later stays gone. */
const FILLED_MARKER = '.filled-from-projects';

function toStored(game: PublishedGame): StoredGame {
  return { id: game.shareId, ...game };
}

function fromStored({ id: _id, ...game }: StoredGame): PublishedGame {
  return game;
}

function newestFirst(a: PublishedGame, b: PublishedGame): number {
  return b.publishedAt.localeCompare(a.publishedAt);
}

/** The game a shared project was, or `undefined` when the project is not shared now. */
function gameFromSharedProject(project: SharedProjectFile): PublishedGame | undefined {
  const { shareId, sharedAt, userId } = project;

  if (!shareId || !sharedAt || !userId || !SAFE_SHARE_ID.test(shareId)) {
    return undefined;
  }

  return {
    shareId,
    userId,
    title: project.shareTitle?.trim() || project.name || 'Untitled game',
    description: project.shareDescription,
    slug: project.shareSlug,
    soloLaunch: project.soloLaunch ?? false,
    galleryStatus: project.galleryStatus ?? 'none',
    buildBytes: 0,
    publishedAt: sharedAt,
    updatedAt: sharedAt,
  };
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

async function listJsonFiles(directory: string): Promise<string[]> {
  try {
    const names = await fs.readdir(directory);

    return names.filter((name) => name.endsWith('.json')).map((name) => path.join(directory, name));
  } catch {
    // The folder does not exist yet.
    return [];
  }
}

/** Create a file, or leave the one that is already there. Two processes may start together. */
async function writeIfMissing(file: string, text: string): Promise<void> {
  try {
    await fs.writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
}

export class FsPublishedGameStore implements PublishedGameStore {
  private readonly _directory: string;
  private readonly _projectsDirectory: string | undefined;
  private readonly _table: FsJsonTable<StoredGame>;
  private _filled: Promise<void> | undefined;

  /** Changes run one after another, so two of them cannot overwrite each other's fields. */
  private _lastWrite: Promise<unknown> = Promise.resolve();

  /**
   * @param directory - Where the records go. Absent = the platform's data folder.
   * @param projectsDirectory - Project files whose shared games get a record on first use. Defaults to the
   *   platform's projects only when `directory` is absent, so a spec never reads a developer's own games.
   */
  constructor(directory?: string, projectsDirectory?: string) {
    this._directory = directory ?? path.join(platformDataDir(), 'published_games');
    this._projectsDirectory = projectsDirectory ?? (directory ? undefined : path.join(platformDataDir(), 'projects'));
    this._table = new FsJsonTable<StoredGame>(this._directory);
  }

  async get(shareId: string): Promise<PublishedGame | null> {
    if (!SAFE_SHARE_ID.test(shareId)) {
      return null;
    }

    await this._ensureFilled();

    const stored = await this._table.get(shareId);

    return stored ? fromStored(stored) : null;
  }

  async listByOwner(userId: string): Promise<PublishedGame[]> {
    const games = await this._all();

    return games.filter((game) => game.userId === userId).sort(newestFirst);
  }

  async listApproved(limit: number): Promise<PublishedGame[]> {
    return this._listByStatus('approved', limit);
  }

  async listSubmissions(limit: number): Promise<PublishedGame[]> {
    return this._listByStatus('pending', limit);
  }

  async create(game: NewPublishedGame): Promise<PublishedGame> {
    await this._ensureFilled();

    return this._oneAtATime(async () => {
      const now = new Date().toISOString();
      const created: PublishedGame = { ...game, publishedAt: now, updatedAt: now };

      if (await this._table.get(game.shareId)) {
        throw new Error(`Failed to create published game: ${game.shareId} already exists`);
      }

      await this._table.put(toStored(created));

      return created;
    });
  }

  async update(shareId: string, patch: PublishedGamePatch): Promise<PublishedGame | null> {
    return this._change(shareId, (game) => ({ ...game, ...patch, updatedAt: new Date().toISOString() }));
  }

  async setGalleryStatus(shareId: string, status: GalleryStatus): Promise<PublishedGame | null> {
    return this._change(shareId, (game) => ({ ...game, galleryStatus: status }));
  }

  async markRemoved(shareId: string): Promise<PublishedGame | null> {
    const removed = await this._change(shareId, (game) => ({
      ...game,
      galleryStatus: 'none',
      removedAt: new Date().toISOString(),
    }));

    // Already removed: the change was refused, and the record is the answer.
    return removed ?? this.get(shareId);
  }

  async delete(shareId: string): Promise<void> {
    if (!SAFE_SHARE_ID.test(shareId)) {
      return;
    }

    await this._ensureFilled();
    await this._oneAtATime(() => this._table.remove(shareId));
  }

  private async _all(): Promise<PublishedGame[]> {
    await this._ensureFilled();

    return (await this._table.all()).map(fromStored);
  }

  private async _listByStatus(status: GalleryStatus, limit: number): Promise<PublishedGame[]> {
    const games = await this._all();

    return games
      .filter((game) => game.galleryStatus === status && !game.removedAt)
      .sort(newestFirst)
      .slice(0, limit);
  }

  /** Read, change and write one game. Refused (`null`) when it is unknown or staff removed it. */
  private async _change(
    shareId: string,
    change: (game: PublishedGame) => PublishedGame,
  ): Promise<PublishedGame | null> {
    return this._oneAtATime(async () => {
      const current = await this.get(shareId);

      if (!current || current.removedAt) {
        return null;
      }

      const next = change(current);
      await this._table.put(toStored(next));

      return next;
    });
  }

  private _oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const result = this._lastWrite.then(work);
    this._lastWrite = result.catch(() => undefined);

    return result;
  }

  /** The local twin of migration 0034's fill. Runs once per data folder; a failure is tried again. */
  private _ensureFilled(): Promise<void> {
    this._filled ??= this._fillFromSharedProjects().catch((error) => {
      this._filled = undefined;
      throw error;
    });

    return this._filled;
  }

  private async _fillFromSharedProjects(): Promise<void> {
    const marker = path.join(this._directory, FILLED_MARKER);

    if (!this._projectsDirectory || (await readJson(marker))) {
      return;
    }

    let filled = 0;

    for (const file of await listJsonFiles(this._projectsDirectory)) {
      const game = gameFromSharedProject((await readJson<SharedProjectFile>(file)) ?? {});

      if (game) {
        await fs.mkdir(this._directory, { recursive: true });
        await writeIfMissing(
          path.join(this._directory, `${game.shareId}.json`),
          JSON.stringify(toStored(game), null, 2),
        );
        filled += 1;
      }
    }

    // Last, so an interrupted fill starts over instead of leaving games without a record.
    await fs.mkdir(this._directory, { recursive: true });
    await writeIfMissing(marker, JSON.stringify({ filledAt: new Date().toISOString(), games: filled }));

    if (filled > 0) {
      logger.info(`Gave ${filled} already shared game(s) a record of their own.`);
    }
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * Supabase
 * ---------------------------------------------------------------------------------------------
 */

/** A `published_games` row (migration 0034) as PostgREST returns it. */
interface PublishedGameRow {
  share_id: string;
  user_id: string;
  title: string;
  description: string | null;
  slug: string | null;
  solo_launch: boolean;
  repository_url: string | null;
  gallery_status: GalleryStatus;

  /** A `bigint`, which a driver may return as text. */
  build_bytes: number | string;
  published_at: string;
  updated_at: string;
  removed_at: string | null;
}

const COLUMNS = {
  shareId: 'share_id',
  userId: 'user_id',
  title: 'title',
  description: 'description',
  slug: 'slug',
  soloLaunch: 'solo_launch',
  repositoryUrl: 'repository_url',
  galleryStatus: 'gallery_status',
  buildBytes: 'build_bytes',
  publishedAt: 'published_at',
  updatedAt: 'updated_at',
  removedAt: 'removed_at',
} as const satisfies Record<keyof PublishedGame, keyof PublishedGameRow>;

/** A database row as a game. Exported for the mapping tests only. */
export function rowToPublishedGame(row: PublishedGameRow): PublishedGame {
  return {
    shareId: row.share_id,
    userId: row.user_id,
    title: row.title,
    description: row.description ?? undefined,
    slug: row.slug ?? undefined,
    soloLaunch: row.solo_launch,
    repositoryUrl: row.repository_url ?? undefined,
    galleryStatus: row.gallery_status,
    buildBytes: Number(row.build_bytes),
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    removedAt: row.removed_at ?? undefined,
  };
}

/** Only the fields present become columns; `undefined` clears. Exported for the mapping tests only. */
export function publishedGameToRow(game: Partial<PublishedGame>): Partial<Record<keyof PublishedGameRow, unknown>> {
  const row: Partial<Record<keyof PublishedGameRow, unknown>> = {};

  for (const field of Object.keys(game) as Array<keyof PublishedGame>) {
    row[COLUMNS[field]] = game[field] ?? null;
  }

  return row;
}

const TABLE = 'published_games';

export class SupabasePublishedGameStore implements PublishedGameStore {
  constructor(private readonly _context?: unknown) {}

  async get(shareId: string): Promise<PublishedGame | null> {
    const db = await this._db();
    const { data, error } = await db.from(TABLE).select().eq('share_id', shareId).maybeSingle();

    this._assertRead(error);

    return data ? rowToPublishedGame(data) : null;
  }

  async listByOwner(userId: string): Promise<PublishedGame[]> {
    const db = await this._db();
    const { data, error } = await db
      .from(TABLE)
      .select()
      .eq('user_id', userId)
      .order('published_at', { ascending: false });

    this._assertRead(error);

    return (data ?? []).map(rowToPublishedGame);
  }

  async listApproved(limit: number): Promise<PublishedGame[]> {
    return this._listByStatus('approved', limit);
  }

  async listSubmissions(limit: number): Promise<PublishedGame[]> {
    return this._listByStatus('pending', limit);
  }

  async create(game: NewPublishedGame): Promise<PublishedGame> {
    const db = await this._db();
    const { data, error } = await db.from(TABLE).insert(publishedGameToRow(game)).select().single();

    if (error) {
      throw new Error(`Failed to create published game: ${error.message}`);
    }

    return rowToPublishedGame(data);
  }

  async update(shareId: string, patch: PublishedGamePatch): Promise<PublishedGame | null> {
    return this._change(shareId, { ...patch, updatedAt: new Date().toISOString() });
  }

  async setGalleryStatus(shareId: string, status: GalleryStatus): Promise<PublishedGame | null> {
    return this._change(shareId, { galleryStatus: status });
  }

  async markRemoved(shareId: string): Promise<PublishedGame | null> {
    const removed = await this._change(shareId, { galleryStatus: 'none', removedAt: new Date().toISOString() });

    // Already removed: the change was refused, and the record is the answer.
    return removed ?? this.get(shareId);
  }

  async delete(shareId: string): Promise<void> {
    const db = await this._db();
    const { error } = await db.from(TABLE).delete().eq('share_id', shareId);

    if (error) {
      throw new Error(`Failed to delete published game: ${error.message}`);
    }
  }

  private async _db() {
    return createAdminClient(this._context);
  }

  /** A failed read is never "no such game": the account deletion would then leave its files behind. */
  private _assertRead(error: { message: string } | null): void {
    if (error) {
      throw new Error(`Failed to read published games: ${error.message}`);
    }
  }

  private async _listByStatus(status: GalleryStatus, limit: number): Promise<PublishedGame[]> {
    const db = await this._db();
    const { data, error } = await db
      .from(TABLE)
      .select()
      .eq('gallery_status', status)
      .is('removed_at', null)
      .order('published_at', { ascending: false })
      .limit(limit);

    this._assertRead(error);

    return (data ?? []).map(rowToPublishedGame);
  }

  /** One guarded write: the database itself refuses a change to a game staff removed. */
  private async _change(shareId: string, fields: Partial<PublishedGame>): Promise<PublishedGame | null> {
    const db = await this._db();
    const { data, error } = await db
      .from(TABLE)
      .update(publishedGameToRow(fields))
      .eq('share_id', shareId)
      .is('removed_at', null)
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to update published game: ${error.message}`);
    }

    return data ? rowToPublishedGame(data) : null;
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * Selection
 * ---------------------------------------------------------------------------------------------
 */

let selectedStore: PublishedGameStore | undefined;

export function getPublishedGameStore(context?: unknown): PublishedGameStore {
  selectedStore ??= isSupabaseConfigured(context)
    ? new SupabasePublishedGameStore(context)
    : new FsPublishedGameStore();

  return selectedStore;
}

/** Test seam. */
export function setPublishedGameStore(store: PublishedGameStore | undefined): void {
  selectedStore = store;
}
