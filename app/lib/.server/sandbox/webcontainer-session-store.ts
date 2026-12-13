/**
 * Append-only WebContainer session rows (webcontainers-all-templates T3, decision D5).
 *
 * StackBlitz licenses WebContainers commercially per session, so a WebContainer build must be able to
 * count them. A session is one project opened in one WebContainer boot. The client records it once
 * per (boot, project) through `POST /api/sandbox/webcontainer-session`; the Admin usage report buckets
 * the rows per day and per month (`admin/webcontainer-report.ts`).
 *
 * The shape mirrors `usage-store.ts` (the CodeSandbox VM lifecycle marks): a JSONL file in local mode,
 * the `webcontainer_sessions` table (migration 0033) in production, one cached store per process, and
 * a test seam. Rows are only ever appended — the totals are derived, never kept as a counter.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';

/** One project opened in one WebContainer boot. */
export interface WebContainerSession {
  /** The account that opened the project. Absent only on a row whose account was deleted. */
  userId?: string;

  /** The project the boot served. */
  projectId: string;

  /** When the session was recorded, epoch-ms. */
  bootedAt: number;
}

/** Where session rows live. Both implementations are append-only. */
export interface WebContainerSessionStore {
  /** Appends one session row. Throws when the write fails, so the route can report it. */
  append(session: WebContainerSession): Promise<void>;

  /**
   * Lists sessions, most recent first.
   *
   * @param limit - The most rows to return.
   * @returns The newest `limit` sessions.
   */
  list(limit?: number): Promise<WebContainerSession[]>;
}

/** How many rows a listing returns when the caller does not say. */
const DEFAULT_LIST_LIMIT = 20_000;

/**
 * Local mode: one JSON line per session, appended.
 *
 * A line per row rather than a file per row, for `usage-store.ts`'s reason: rows arrive on every
 * project open, and append is the one write that cannot lose a concurrent neighbour's row.
 */
export class FsWebContainerSessionStore implements WebContainerSessionStore {
  /** The JSONL file the rows are appended to. */
  private readonly _file: string;

  /**
   * @param file - The JSONL file to use. Defaults to `<platform data>/webcontainer-sessions/sessions.jsonl`.
   */
  constructor(file?: string) {
    this._file = file ?? path.join(platformDataDir(), 'webcontainer-sessions', 'sessions.jsonl');
  }

  /** Appends one row, creating the folder on first use. */
  async append(session: WebContainerSession): Promise<void> {
    await fs.mkdir(path.dirname(this._file), { recursive: true });
    await fs.appendFile(this._file, `${JSON.stringify(session)}\n`, 'utf8');
  }

  /** Reads every row back, newest first; a missing file is an empty list and a torn line is skipped. */
  async list(limit: number = DEFAULT_LIST_LIMIT): Promise<WebContainerSession[]> {
    let raw: string;

    try {
      raw = await fs.readFile(this._file, 'utf8');
    } catch {
      // Nothing has ever been recorded. An empty report is the correct answer, not an error.
      return [];
    }

    const sessions: WebContainerSession[] = [];

    for (const line of raw.split('\n')) {
      if (!line.trim()) {
        continue;
      }

      try {
        sessions.push(JSON.parse(line) as WebContainerSession);
      } catch {
        // A torn line at the tail of an append-only file is not worth failing a listing over.
      }
    }

    return sessions.sort((first, second) => second.bootedAt - first.bootedAt).slice(0, limit);
  }
}

/** One `webcontainer_sessions` row as Postgres returns it. */
interface WebContainerSessionRow {
  user_id: string | null;
  project_id: string | null;
  booted_at: string;
}

/** Production: the `webcontainer_sessions` table, written and read with the service role. */
export class SupabaseWebContainerSessionStore implements WebContainerSessionStore {
  /**
   * @param _context - The request context the admin client reads its configuration from.
   */
  constructor(private readonly _context?: unknown) {}

  /** Inserts one row. */
  async append(session: WebContainerSession): Promise<void> {
    const db = await createAdminClient(this._context);

    const { error } = await db.from('webcontainer_sessions').insert({
      user_id: session.userId ?? null,
      project_id: session.projectId,
      booted_at: new Date(session.bootedAt).toISOString(),
    });

    if (error) {
      throw new Error(`WebContainer session insert failed: ${error.message}`);
    }
  }

  /** Reads the newest rows. */
  async list(limit: number = DEFAULT_LIST_LIMIT): Promise<WebContainerSession[]> {
    const db = await createAdminClient(this._context);

    const { data, error } = await db
      .from('webcontainer_sessions')
      .select()
      .order('booted_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`WebContainer session read failed: ${error.message}`);
    }

    return ((data ?? []) as WebContainerSessionRow[]).map(
      (row): WebContainerSession => ({
        userId: row.user_id ?? undefined,
        projectId: row.project_id ?? '',
        bootedAt: new Date(row.booted_at).getTime(),
      }),
    );
  }
}

/** The process's store, chosen once. */
let activeStore: WebContainerSessionStore | undefined;

/**
 * The session store for this deployment: Postgres when Supabase is configured, the local file otherwise.
 *
 * @param context - The request context.
 * @returns The cached store.
 */
export function getWebContainerSessionStore(context?: unknown): WebContainerSessionStore {
  if (!activeStore) {
    activeStore = isSupabaseConfigured(context)
      ? new SupabaseWebContainerSessionStore(context)
      : new FsWebContainerSessionStore();
  }

  return activeStore;
}

/**
 * Test seam: replaces the cached store, or clears it with `undefined`.
 *
 * @param store - The store to use from now on.
 */
export function setWebContainerSessionStore(store: WebContainerSessionStore | undefined): void {
  activeStore = store;
}
