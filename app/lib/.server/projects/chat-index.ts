/**
 * The chat index — which AI session a conversation runs on, and how far that session has been billed
 * (SPEC §4.5.6).
 *
 * The conversation itself is a file in the project's folder on the user's computer; so are its title and its
 * place in the list. A row here exists from the chat's first AI turn and holds no text.
 *
 * 🔴 The row is the ONLY record of the session and of its cost cursor. Settle the chat before removing it
 * (`agent-managed/delete-settle.ts`), or usage is never billed.
 */
import path from 'node:path';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { isSupabaseConfigured, createAdminClient } from '~/lib/.server/supabase/client';
import { FsJsonTable } from './store';

/** One conversation, as the billing side knows it. */
export interface ChatIndexRow {
  /** The server-minted chat id (§4.5.6) — never the browser's local counter. */
  id: string;

  projectId: string;
  createdAt: string;

  /** The last AI turn. The billing sweep looks only at chats that were active recently. */
  updatedAt: string;

  /**
   * The Managed Agents session this chat runs on (`_specs/managed-agents-engine_plan.md` D5, T4).
   *
   * Set ONCE, on the chat's first managed turn, by `claimManagedSession`. The session holds the whole
   * conversation on Anthropic's side, so losing the id loses the thread for every device at once.
   *
   * 🔴 A session never follows a chat id across projects (migration 0026's trigger): the chat id is the only
   * thing a caller names, and ownership is proven on the PROJECT.
   */
  managedSessionId?: string;

  /** T7's settlement cursor: the `processed_at` of the last usage event already billed. */
  managedSettledAt?: string;
}

/**
 * A chat bound to a managed session, as the billing sweep sees it (no-unbilled-usage D3 (b)).
 *
 * `userId` is the OWNER of the chat's project — resolved through the project row (ownership is not
 * stored here). The Postgres index joins it in; the filesystem index cannot reach the project store and
 * leaves it absent, and the sweep resolves it.
 */
export interface ManagedChatRow {
  id: string;
  projectId: string;
  managedSessionId: string;
  managedSettledAt?: string;
  updatedAt: string;
  userId?: string;
}

/** What a caller passes to `claimManagedSession`. */
export interface ManagedSessionClaim {
  /** The server chat id (a UUID — validated by the caller). */
  id: string;

  /** The project the caller has proven they own. */
  projectId: string;

  /** The session the caller just created and wants to record. */
  sessionId: string;

  /** When the turn starts (ISO). Becomes the row's last activity, so the billing sweep sees the session. */
  now: string;
}

export interface ChatIndex {
  /** Every indexed chat in one project. */
  listByProject(projectId: string): Promise<ChatIndexRow[]>;

  remove(id: string): Promise<void>;

  /** The project-delete reaper. Idempotent — a project with no indexed chats is not an error. */
  removeByProject(projectId: string): Promise<void>;

  /** One row by chat id, or `null`. The caller checks `projectId` — ownership is not stored here. */
  get(id: string): Promise<ChatIndexRow | null>;

  /**
   * COMPARE-AND-SET the chat's managed session (T4). Returns the row as it stands AFTER the attempt.
   *
   *   - No row yet (a brand-new chat): a row is CREATED for `projectId` carrying `sessionId`. Insert-if-absent,
   *     never an overwrite, so it cannot steal a row that appeared in the meantime.
   *   - A row of THIS project with no session: `sessionId` is recorded, and `now` as its last activity. An old
   *     chat would otherwise start being billed while outside the billing sweep's window.
   *   - A row that already has a session, or that belongs to another project: NOTHING changes.
   *
   * So the FIRST writer wins and every later claimant reads the winner back. The caller compares the
   * returned `managedSessionId` with its own to learn whether it won, and the returned `projectId` with
   * its own to learn whether the chat is even theirs.
   */
  claimManagedSession(claim: ManagedSessionClaim): Promise<ChatIndexRow | null>;

  /**
   * Note that a turn is starting on a chat that already has its session. Only on a row of `projectId`; a
   * missing row is not an error. Without it a chat would leave the billing sweep's window while in use.
   */
  markActive(input: { id: string; projectId: string; now: string }): Promise<void>;

  /**
   * Record T7's settlement cursor. Only on a row of `projectId` — returns `false` (writes nothing) when
   * the row is missing or belongs to another project.
   */
  setManagedSettledAt(input: { id: string; projectId: string; settledAt: string }): Promise<boolean>;

  /**
   * COMPARE-AND-CLEAR the chat's managed session (managed-agents-engine T5 rebind): clears
   * `managedSessionId` AND the settlement cursor, but only while the row of `projectId` still holds
   * `sessionId`. Two racing requests that both found the same dead session cannot wipe a session the
   * other one has already claimed in its place. Returns whether this call cleared it.
   */
  releaseManagedSession(input: { id: string; projectId: string; sessionId: string }): Promise<boolean>;

  /**
   * Every chat bound to a managed session (no-unbilled-usage D3 (b)) — the billing sweep's list. A partial
   * index (`managed_session_id is not null`, migration 0028) keeps it cheap. `updatedSince` bounds it to
   * chats active in a window: a session's last usage lands within a bounded time of the chat's last turn,
   * and the sweep runs far more often than the window, so an older chat has been swept many times already.
   */
  listWithManagedSession(input?: { updatedSince?: string; limit?: number }): Promise<ManagedChatRow[]>;
}

function toManagedChatRow(row: ChatIndexRow, userId?: string): ManagedChatRow {
  return {
    id: row.id,
    projectId: row.projectId,
    managedSessionId: row.managedSessionId!,
    ...(row.managedSettledAt ? { managedSettledAt: row.managedSettledAt } : {}),
    updatedAt: row.updatedAt,
    ...(userId ? { userId } : {}),
  };
}

/** A chat file as an older version may have left it, with the chat's title and length. */
function fromFile(stored: ChatIndexRow): ChatIndexRow {
  const { id, projectId, createdAt, updatedAt, managedSessionId, managedSettledAt } = stored;

  return {
    id,
    projectId,
    createdAt,
    updatedAt,
    ...(managedSessionId ? { managedSessionId } : {}),
    ...(managedSettledAt ? { managedSettledAt } : {}),
  };
}

/*
 * ---------------------------------------------------------------------------------------------
 * Filesystem — a real implementation, not a mock (see `store.ts`)
 * ---------------------------------------------------------------------------------------------
 */

export class FsChatIndex implements ChatIndex {
  private readonly _table: FsJsonTable<ChatIndexRow>;

  constructor(root?: string) {
    this._table = new FsJsonTable<ChatIndexRow>(root ?? path.join(platformDataDir(), 'chats'));
  }

  /**
   * Every read-modify-write of one row goes through this, so the compare-and-set in
   * `claimManagedSession` is atomic within the process (the FS index is local mode: one process).
   */
  private readonly _locks = new Map<string, Promise<unknown>>();

  private _withRow<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = this._locks.get(id) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const settled = next.catch(() => undefined);

    this._locks.set(id, settled);
    void settled.then(() => {
      if (this._locks.get(id) === settled) {
        this._locks.delete(id);
      }
    });

    return next;
  }

  async get(id: string): Promise<ChatIndexRow | null> {
    const stored = await this._table.get(id);

    return stored ? fromFile(stored) : null;
  }

  async claimManagedSession(claim: ManagedSessionClaim): Promise<ChatIndexRow | null> {
    return this._withRow(claim.id, async () => {
      const existing = await this.get(claim.id);

      if (!existing) {
        const created: ChatIndexRow = {
          id: claim.id,
          projectId: claim.projectId,
          createdAt: claim.now,
          updatedAt: claim.now,
          managedSessionId: claim.sessionId,
        };

        await this._table.put(created);

        return created;
      }

      if (existing.projectId !== claim.projectId || existing.managedSessionId) {
        return existing;
      }

      const updated = { ...existing, managedSessionId: claim.sessionId, updatedAt: claim.now };
      await this._table.put(updated);

      return updated;
    });
  }

  async markActive(input: { id: string; projectId: string; now: string }): Promise<void> {
    await this._withRow(input.id, async () => {
      const existing = await this.get(input.id);

      if (existing?.projectId === input.projectId) {
        await this._table.put({ ...existing, updatedAt: input.now });
      }
    });
  }

  async setManagedSettledAt(input: { id: string; projectId: string; settledAt: string }): Promise<boolean> {
    return this._withRow(input.id, async () => {
      const existing = await this.get(input.id);

      if (!existing || existing.projectId !== input.projectId) {
        return false;
      }

      await this._table.put({ ...existing, managedSettledAt: input.settledAt });

      return true;
    });
  }

  async releaseManagedSession(input: { id: string; projectId: string; sessionId: string }): Promise<boolean> {
    return this._withRow(input.id, async () => {
      const existing = await this.get(input.id);

      if (!existing || existing.projectId !== input.projectId || existing.managedSessionId !== input.sessionId) {
        return false;
      }

      const { managedSessionId: _session, managedSettledAt: _cursor, ...rest } = existing;
      await this._table.put(rest);

      return true;
    });
  }

  async listByProject(projectId: string): Promise<ChatIndexRow[]> {
    const rows = await this._table.all();

    return rows
      .filter((row) => row.projectId === projectId)
      .map(fromFile)
      .sort(byNewestActivity);
  }

  async listWithManagedSession(input: { updatedSince?: string; limit?: number } = {}): Promise<ManagedChatRow[]> {
    const rows = (await this._table.all())
      .filter((row) => row.managedSessionId)
      .filter((row) => !input.updatedSince || row.updatedAt >= input.updatedSince)
      .sort(byNewestActivity)
      .map((row) => toManagedChatRow(row));

    return input.limit ? rows.slice(0, input.limit) : rows;
  }

  async remove(id: string): Promise<void> {
    await this._withRow(id, () => this._table.remove(id));
  }

  async removeByProject(projectId: string): Promise<void> {
    const rows = await this.listByProject(projectId);
    await Promise.all(rows.map((row) => this._table.remove(row.id)));
  }
}

/** Newest activity first, with the id as a tiebreak, so two reads never give two orders. */
function byNewestActivity(a: ChatIndexRow, b: ChatIndexRow): number {
  return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

/*
 * ---------------------------------------------------------------------------------------------
 * Supabase
 * ---------------------------------------------------------------------------------------------
 */

interface ChatRow {
  id: string;
  project_id: string;
  created_at: string;
  updated_at: string;
  managed_session_id?: string | null;
  managed_settled_at?: string | null;
}

function fromRow(row: ChatRow): ChatIndexRow {
  return {
    id: row.id,
    projectId: row.project_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.managed_session_id ? { managedSessionId: row.managed_session_id } : {}),
    ...(row.managed_settled_at ? { managedSettledAt: row.managed_settled_at } : {}),
  };
}

export class SupabaseChatIndex implements ChatIndex {
  constructor(private readonly _context?: unknown) {}

  private async _db() {
    return createAdminClient(this._context);
  }

  async listByProject(projectId: string): Promise<ChatIndexRow[]> {
    const db = await this._db();
    const { data, error } = await db
      .from('chats')
      .select()
      .eq('project_id', projectId)
      .order('updated_at', { ascending: false })
      .order('id', { ascending: true });

    if (error) {
      throw new Error(`Failed to list chats: ${error.message}`);
    }

    return (data ?? []).map(fromRow);
  }

  async listWithManagedSession(input: { updatedSince?: string; limit?: number } = {}): Promise<ManagedChatRow[]> {
    const db = await this._db();

    /* The owner comes from the PROJECT row — the one home of ownership (§4.5.3); `chats` has no user id. */
    let query = db.from('chats').select('*, projects!inner(user_id)').not('managed_session_id', 'is', null);

    if (input.updatedSince) {
      query = query.gte('updated_at', input.updatedSince);
    }

    const { data, error } = await query
      .order('updated_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(input.limit ?? 1000);

    if (error) {
      throw new Error(`Failed to list chats with a managed session: ${error.message}`);
    }

    return (data ?? []).map((row: ChatRow & { projects?: { user_id?: string } | null }) =>
      toManagedChatRow(fromRow(row), row.projects?.user_id ?? undefined),
    );
  }

  async remove(id: string): Promise<void> {
    const db = await this._db();
    const { error } = await db.from('chats').delete().eq('id', id);

    if (error) {
      throw new Error(`Failed to remove chat ${id} from the index: ${error.message}`);
    }
  }

  async removeByProject(projectId: string): Promise<void> {
    const db = await this._db();
    const { error } = await db.from('chats').delete().eq('project_id', projectId);

    if (error) {
      throw new Error(`Failed to clear the chat index for ${projectId}: ${error.message}`);
    }
  }

  async get(id: string): Promise<ChatIndexRow | null> {
    const db = await this._db();
    const { data, error } = await db.from('chats').select().eq('id', id).maybeSingle();

    if (error) {
      throw new Error(`Failed to read chat ${id}: ${error.message}`);
    }

    return data ? fromRow(data as ChatRow) : null;
  }

  /**
   * Two statements, each atomic on its own, and the row read back decides who won:
   *
   *   1. INSERT … ON CONFLICT (id) DO NOTHING — creates the row for a brand-new chat, carrying the
   *      session; does nothing at all if any row with this id exists (it can never re-home a row).
   *   2. UPDATE … WHERE id AND project_id AND managed_session_id IS NULL — records the session on an
   *      existing row of this project that has none yet. A concurrent claimant that got there first
   *      makes this match nothing.
   */
  async claimManagedSession(claim: ManagedSessionClaim): Promise<ChatIndexRow | null> {
    const db = await this._db();

    const inserted = await db.from('chats').upsert(
      {
        id: claim.id,
        project_id: claim.projectId,
        created_at: claim.now,
        updated_at: claim.now,
        managed_session_id: claim.sessionId,
      },
      { onConflict: 'id', ignoreDuplicates: true },
    );

    if (inserted.error) {
      throw new Error(`Failed to record the managed session for chat ${claim.id}: ${inserted.error.message}`);
    }

    const updated = await db
      .from('chats')
      .update({ managed_session_id: claim.sessionId, updated_at: claim.now })
      .eq('id', claim.id)
      .eq('project_id', claim.projectId)
      .is('managed_session_id', null);

    if (updated.error) {
      throw new Error(`Failed to record the managed session for chat ${claim.id}: ${updated.error.message}`);
    }

    return this.get(claim.id);
  }

  async markActive(input: { id: string; projectId: string; now: string }): Promise<void> {
    const db = await this._db();
    const { error } = await db
      .from('chats')
      .update({ updated_at: input.now })
      .eq('id', input.id)
      .eq('project_id', input.projectId);

    if (error) {
      throw new Error(`Failed to record the activity of chat ${input.id}: ${error.message}`);
    }
  }

  async setManagedSettledAt(input: { id: string; projectId: string; settledAt: string }): Promise<boolean> {
    const db = await this._db();
    const { data, error } = await db
      .from('chats')
      .update({ managed_settled_at: input.settledAt })
      .eq('id', input.id)
      .eq('project_id', input.projectId)
      .select('id');

    if (error) {
      throw new Error(`Failed to record the settlement cursor for chat ${input.id}: ${error.message}`);
    }

    return (data ?? []).length > 0;
  }

  async releaseManagedSession(input: { id: string; projectId: string; sessionId: string }): Promise<boolean> {
    const db = await this._db();
    const { data, error } = await db
      .from('chats')
      .update({ managed_session_id: null, managed_settled_at: null })
      .eq('id', input.id)
      .eq('project_id', input.projectId)
      .eq('managed_session_id', input.sessionId)
      .select('id');

    if (error) {
      throw new Error(`Failed to release the managed session of chat ${input.id}: ${error.message}`);
    }

    return (data ?? []).length > 0;
  }
}

let _index: ChatIndex | undefined;

export function getChatIndex(context?: unknown): ChatIndex {
  if (!_index) {
    _index = isSupabaseConfigured(context) ? new SupabaseChatIndex(context) : new FsChatIndex();
  }

  return _index;
}

/** Test seam. */
export function setChatIndex(index: ChatIndex | undefined) {
  _index = index;
}
