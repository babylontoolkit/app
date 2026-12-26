/**
 * Project persistence (SPEC §4.5.5, §4.5.4b).
 *
 * Two backends behind one interface, chosen by whether Supabase is configured — the same seam the
 * prompt and skill stores use. The filesystem implementation is not a mock: it enforces the same
 * ownership semantics, so share, remix and the two-wall rule are fully exercisable in local
 * development.
 *
 * 🔴 **A project row holds nothing the user wrote** (§4.5.4d): no files, no conversation, no name, no Git
 * link. Those are in the project's folder on the user's computer. Migration 0035 dropped the columns that
 * held them; the filesystem store reads an older file that still has them and leaves them out when it writes.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { getPublishedGameStore } from '~/lib/.server/share/published-games';
import { isSupabaseConfigured, createAdminClient } from '~/lib/.server/supabase/client';
import type { CreationHandoff, NewProject, Project, ProjectStore } from './types';
import { IMPORT_ORIGIN } from '~/lib/registry/import-origin';
import { LEGACY_GAME_PLATFORM } from '~/lib/registry/platforms';
import type { GamePlatformId } from '~/types/game-registry';

/**
 * What a project with no stored platform is (migration 0031). Every row written before platforms
 * existed was a BabylonJS project, so this is a fact about history — deliberately NOT the create-time
 * default (`DEFAULT_GAME_PLATFORM`), which may change without turning old BabylonJS
 * projects into something else. One value with every other legacy reading: `LEGACY_GAME_PLATFORM`.
 */
const LEGACY_PROJECT_PLATFORM: GamePlatformId = LEGACY_GAME_PLATFORM;

/** Every stored field and its column (migration 0035). A field that is not here is neither read nor written. */
const COLUMNS = {
  id: 'id',
  userId: 'user_id',
  templateId: 'template_id',
  platform: 'platform',
  origin: 'origin',
  gameBackendRef: 'game_backend_ref',
  sandboxId: 'sandbox_id',
  creationHandoff: 'creation_handoff',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
} as const satisfies Record<keyof Project, string>;

const PROJECT_FIELDS = Object.keys(COLUMNS) as Array<keyof Project>;

/** A first-build record without the words older versions kept in it (`userPrompt`, `brief`). */
function withoutText(handoff: CreationHandoff | null | undefined): CreationHandoff | undefined {
  if (!handoff) {
    return undefined;
  }

  const { plan, blankCanvas } = handoff;

  return { ...(blankCanvas ? { blankCanvas } : {}), ...(plan ? { plan } : {}) };
}

function newId(prefix: string): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  return `${prefix}_${stamp}_${Math.random().toString(36).slice(2, 10)}`;
}

/*
 * ---------------------------------------------------------------------------------------------
 * Filesystem
 * ---------------------------------------------------------------------------------------------
 */

/**
 * Exported so the git token store (§4.5.4b) reuses this exact table rather than writing a second,
 * subtly-different one — the temp-file-then-rename in `put` is what makes a local write atomic, and a
 * copy that forgot it would corrupt a row on a crash.
 */
export class FsJsonTable<T extends { id: string }> {
  constructor(private readonly _dir: string) {}

  private _file(id: string) {
    // Ids are server-minted, but a table is a filesystem path — never let one contain a separator.
    if (id.includes('/') || id.includes('\\') || id.includes('..')) {
      throw new Error(`Invalid id: ${id}`);
    }

    return path.join(this._dir, `${id}.json`);
  }

  async put(row: T): Promise<void> {
    await fs.mkdir(this._dir, { recursive: true });

    const file = this._file(row.id);
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(row, null, 2), 'utf8');
    await fs.rename(tmp, file);
  }

  async get(id: string): Promise<T | null> {
    try {
      return JSON.parse(await fs.readFile(this._file(id), 'utf8')) as T;
    } catch {
      return null;
    }
  }

  async all(): Promise<T[]> {
    let names: string[];

    try {
      names = await fs.readdir(this._dir);
    } catch {
      return [];
    }

    const rows: T[] = [];

    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const row = await this.get(name.replace(/\.json$/, ''));

      if (row) {
        rows.push(row);
      }
    }

    return rows;
  }

  async remove(id: string): Promise<void> {
    try {
      await fs.unlink(this._file(id));
    } catch {
      // Already gone is fine.
    }
  }
}

/** A project file as an older version may have left it: with a name, a link, share fields and the first request. */
type StoredProject = Project & { remixedFrom?: string };

/**
 * A stored file as the migrated database would hold it: only the fields of `Project`, a project with no
 * platform read as BabylonJS, and a remix from before `origin` existed read as an import.
 */
function fromFile(stored: StoredProject): Project {
  const project: Partial<Record<keyof Project, unknown>> = {};

  for (const field of PROJECT_FIELDS) {
    if (stored[field] !== undefined) {
      project[field] = stored[field];
    }
  }

  const origin = stored.origin ?? (stored.remixedFrom ? IMPORT_ORIGIN : undefined);
  const creationHandoff = withoutText(stored.creationHandoff);

  return {
    ...(project as unknown as Project),
    platform: stored.platform ?? LEGACY_PROJECT_PLATFORM,
    ...(origin ? { origin } : {}),
    ...(creationHandoff ? { creationHandoff } : {}),
  };
}

export class FsProjectStore implements ProjectStore {
  private readonly _table: FsJsonTable<StoredProject>;

  /**
   * @param root - The folder of the project files. Absent = the platform's data folder.
   * @param _beforeChange - Runs before a file is rewritten or deleted. Only an older file still says which
   *   game was published from it, so the caller must have read that first (`getProjectStore`).
   */
  constructor(
    root?: string,
    private readonly _beforeChange: () => Promise<unknown> = async () => undefined,
  ) {
    this._table = new FsJsonTable<StoredProject>(root ?? path.join(platformDataDir(), 'projects'));
  }

  async create(project: NewProject): Promise<Project> {
    const now = new Date().toISOString();
    const row = fromFile({ ...project, id: newId('prj'), createdAt: now, updatedAt: now });
    await this._table.put(row);

    return row;
  }

  /**
   * Writes a project whose file was lost back under the id it had (`restore.ts`, the only caller). Not on
   * `ProjectStore`: the hosted database must never take an id from a browser.
   */
  async restore(project: Omit<Project, 'updatedAt'>): Promise<Project> {
    const row = fromFile({ ...project, updatedAt: new Date().toISOString() });
    await this._table.put(row);

    return row;
  }

  async get(id: string): Promise<Project | null> {
    const stored = await this._table.get(id);

    return stored ? fromFile(stored) : null;
  }

  async listByUser(userId: string): Promise<Project[]> {
    const rows = await this._table.all();

    return rows
      .filter((p) => p.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(fromFile);
  }

  async update(id: string, patch: Partial<Omit<Project, 'id' | 'userId' | 'createdAt'>>): Promise<Project> {
    const existing = await this._table.get(id);

    if (!existing) {
      throw new Error(`Project not found: ${id}`);
    }

    const row = fromFile({ ...fromFile(existing), ...patch, id: existing.id, updatedAt: new Date().toISOString() });

    await this._beforeChange();
    await this._table.put(row);

    return row;
  }

  async delete(id: string): Promise<void> {
    await this._beforeChange();
    await this._table.remove(id);
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * Supabase
 * ---------------------------------------------------------------------------------------------
 */

/**
 * Column mapping. Postgres is snake_case, the domain type is camelCase, and doing this by hand in
 * one place beats an ORM that would have to understand RLS. Exported for the mapping tests only.
 * @param row - A `projects` row as Supabase returns it.
 * @returns The domain project, with NULL columns read as absent (or as their legacy value).
 */
export function rowToProject(row: Record<string, any>): Project {
  return {
    id: row.id,
    userId: row.user_id,
    templateId: row.template_id,

    // NULL is every pre-0031 row, and every one of those is a BabylonJS project.
    platform: row.platform ?? LEGACY_PROJECT_PLATFORM,

    // NULL is a starter project, including every pre-0032 row.
    origin: row.origin ?? undefined,
    gameBackendRef: row.game_backend_ref ?? undefined,
    sandboxId: row.sandbox_id ?? undefined,
    creationHandoff: withoutText(row.creation_handoff),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The inverse of `rowToProject`: only the fields present on `project` become columns, so a partial
 * patch never clears a column it does not name. Exported for the mapping tests only.
 * @param project - The fields to write.
 * @returns The snake_case column map.
 */
export function projectToRow(project: Partial<Project>): Record<string, any> {
  const row: Record<string, any> = {};

  for (const field of PROJECT_FIELDS) {
    if (field in project) {
      row[COLUMNS[field]] = project[field] ?? null;
    }
  }

  return row;
}

export class SupabaseProjectStore implements ProjectStore {
  constructor(private readonly _context?: unknown) {}

  private async _db() {
    return createAdminClient(this._context);
  }

  async create(project: NewProject): Promise<Project> {
    const db = await this._db();
    const { data, error } = await db.from('projects').insert(projectToRow(project)).select().single();

    if (error) {
      throw new Error(`Failed to create project: ${error.message}`);
    }

    return rowToProject(data);
  }

  async get(id: string): Promise<Project | null> {
    const db = await this._db();
    const { data } = await db.from('projects').select().eq('id', id).maybeSingle();

    return data ? rowToProject(data) : null;
  }

  async listByUser(userId: string): Promise<Project[]> {
    const db = await this._db();
    const { data } = await db.from('projects').select().eq('user_id', userId).order('updated_at', { ascending: false });

    return (data ?? []).map(rowToProject);
  }

  async update(id: string, patch: Partial<Omit<Project, 'id' | 'userId' | 'createdAt'>>): Promise<Project> {
    const db = await this._db();
    const { data, error } = await db
      .from('projects')
      .update({ ...projectToRow(patch), updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();

    if (error) {
      throw new Error(`Failed to update project: ${error.message}`);
    }

    return rowToProject(data);
  }

  async delete(id: string): Promise<void> {
    const db = await this._db();
    await db.from('projects').delete().eq('id', id);
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * Selection
 * ---------------------------------------------------------------------------------------------
 */

let _projects: ProjectStore | undefined;

export function getProjectStore(context?: unknown): ProjectStore {
  if (!_projects) {
    // The game records take what they need from older project files on their first read, so read them first.
    const readPublishedGames = () => getPublishedGameStore(context).listApproved(1);

    _projects = isSupabaseConfigured(context)
      ? new SupabaseProjectStore(context)
      : new FsProjectStore(undefined, readPublishedGames);
  }

  return _projects;
}

/** Test seam. */
export function setProjectStore(store: ProjectStore | undefined) {
  _projects = store;
}
