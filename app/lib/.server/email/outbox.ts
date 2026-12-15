/**
 * The emails this server still has to send, and what became of the others (SPEC §4.6, migration 0036).
 *
 * Every email has one row, and a run must claim it before it sends. Two servers therefore never send the same
 * one, and a run that dies while sending leaves a row that says so instead of one that is sent again.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';

/**
 * One email. `skipped` means there was nothing left to say, `failed` that it was refused for good, and
 * `unknown` that nobody can say whether it arrived.
 */
export interface OutgoingEmail {
  id: string;
  userId: string;
  kind: 'credit_expiry';

  /** The credits it is about. */
  batchIds: string[];
  status: 'pending' | 'sending' | 'sent' | 'skipped' | 'failed' | 'unknown';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
}

/** The queue of emails. Every call throws when the database refuses it. */
export interface EmailOutbox {
  /** Emails that wait, the oldest first. */
  listPending(limit: number): Promise<OutgoingEmail[]>;

  /** Take a waiting email to send it. `false` when another run has it. */
  claim(id: string): Promise<boolean>;

  /** Save what became of a claimed email, and count the attempt. */
  finish(id: string, change: Pick<OutgoingEmail, 'status' | 'lastError'>): Promise<void>;

  /** How many emails were sent at or after this moment. */
  countSentSince(since: string): Promise<number>;

  /** Give up on emails claimed before this moment whose run never came back. Returns how many. */
  releaseStuck(before: string): Promise<number>;

  /** Emails that went wrong, or wait after a failed attempt, the latest first. */
  listProblems(limit: number): Promise<OutgoingEmail[]>;
}

/** The columns of `outgoing_emails`. */
interface EmailRow {
  id: string;
  user_id: string;
  kind: 'credit_expiry';
  batch_ids: string[];
  status: OutgoingEmail['status'];
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

const TABLE = 'outgoing_emails';

/** Supabase answers at most this many rows at once. */
const PAGE_SIZE = 1000;

const now = (): string => new Date().toISOString();

function rowToEmail(row: EmailRow): OutgoingEmail {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    batchIds: row.batch_ids,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
  };
}

/** The rows of an answer. `action` says what could not be done when the database refused. */
function readRows<Row>(answer: { data: unknown; error: { message: string } | null }, action: string): Row[] {
  if (answer.error) {
    throw new Error(`Email outbox: could not ${action}: ${answer.error.message}`);
  }

  return (answer.data ?? []) as Row[];
}

/** The outbox in Postgres. It runs as the service role: the table has no policy, so no browser can read it. */
export class SupabaseEmailOutbox implements EmailOutbox {
  constructor(private readonly _context?: unknown) {}

  async listPending(limit: number): Promise<OutgoingEmail[]> {
    const db = await this._db();
    const answer = await db
      .from(TABLE)
      .select('*')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(limit);

    return readRows<EmailRow>(answer, 'list waiting emails').map(rowToEmail);
  }

  async claim(id: string): Promise<boolean> {
    const db = await this._db();
    const answer = await db
      .from(TABLE)
      .update({ status: 'sending', updated_at: now() })
      .eq('id', id)
      .eq('status', 'pending')
      .select('id');

    return readRows(answer, 'claim an email').length > 0;
  }

  async finish(id: string, { status, lastError }: Pick<OutgoingEmail, 'status' | 'lastError'>): Promise<void> {
    const db = await this._db();
    const known = await db.from(TABLE).select('attempts').eq('id', id);
    const [email] = readRows<Pick<EmailRow, 'attempts'>>(known, 'read an email');

    if (!email) {
      throw new Error(`Email outbox: no email ${id}`);
    }

    const finishedAt = now();
    const answer = await db
      .from(TABLE)
      .update({
        status,
        last_error: lastError,
        attempts: email.attempts + 1,
        updated_at: finishedAt,
        ...(status === 'sent' ? { sent_at: finishedAt } : {}),
      })
      .eq('id', id);

    readRows(answer, 'save what became of an email');
  }

  async countSentSince(since: string): Promise<number> {
    const db = await this._db();
    let total = 0;
    let pageLength = PAGE_SIZE;

    while (pageLength === PAGE_SIZE) {
      const answer = await db
        .from(TABLE)
        .select('id')
        .gte('sent_at', since)
        .order('id', { ascending: true })
        .range(total, total + PAGE_SIZE - 1);

      pageLength = readRows(answer, 'count sent emails').length;
      total += pageLength;
    }

    return total;
  }

  async releaseStuck(before: string): Promise<number> {
    const db = await this._db();
    const answer = await db
      .from(TABLE)
      .update({ status: 'unknown', last_error: 'The server stopped while sending it.', updated_at: now() })
      .eq('status', 'sending')
      .lt('updated_at', before)
      .select('id');

    return readRows(answer, 'give up on unfinished emails').length;
  }

  async listProblems(limit: number): Promise<OutgoingEmail[]> {
    const db = await this._db();
    const finished = await db
      .from(TABLE)
      .select('*')
      .in('status', ['failed', 'unknown'])
      .order('updated_at', { ascending: false })
      .limit(limit);
    const waiting = await db
      .from(TABLE)
      .select('*')
      .eq('status', 'pending')
      .not('last_error', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(limit);

    return [...readRows<EmailRow>(finished, 'list failed emails'), ...readRows<EmailRow>(waiting, 'list late emails')]
      .map(rowToEmail)
      .sort((first, second) => Date.parse(second.updatedAt) - Date.parse(first.updatedAt))
      .slice(0, limit);
  }

  private _db(): Promise<SupabaseClient> {
    return createAdminClient(this._context);
  }
}

let _emailOutbox: EmailOutbox | undefined;

/** The server's outbox, or `null` in local mode, where no account has an address. */
export function getEmailOutbox(context?: unknown): EmailOutbox | null {
  if (!_emailOutbox && isSupabaseConfigured(context)) {
    _emailOutbox = new SupabaseEmailOutbox(context);
  }

  return _emailOutbox ?? null;
}

/** Test seam. */
export function setEmailOutbox(outbox: EmailOutbox | undefined): void {
  _emailOutbox = outbox;
}
