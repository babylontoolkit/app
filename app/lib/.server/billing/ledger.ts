/**
 * The credit ledger (SPEC §4.6, §4.5.4, spec/billing.md).
 *
 * **APPEND-ONLY. Balance is DERIVED, never a mutable counter.**
 *
 * This is not stylistic. A mutable `credits` column is a lost update waiting to happen: two
 * concurrent generations read 100, each subtract 40, and both write 60 — the user paid once for two
 * generations. It is also unauditable: when a customer says "where did my credits go", a counter can
 * only answer "they're gone". Every row here records what happened, why, and what the balance was
 * afterwards, so the balance is always reconstructible and every debit is attributable.
 *
 * The invariants, in order of how expensive they are to get wrong:
 *
 * 1. **Rows are never updated or deleted.** A correction is a new compensating row (`refund`).
 * 2. **`balance_after` is computed by the WRITER, under a lock**, from the previous row — never
 *    supplied by a caller.
 * 3. **Balance never goes negative** — except for a `generation` debit, which MAY, because we settle
 *    AFTER the tokens are spent and we refuse to kill an in-flight generation for balance (§4.2.1).
 *    Reality is allowed to overshoot; the gate on the NEXT generation catches it.
 * 4. **One grant per user, forever** — enforced by a partial unique index in Postgres, not by a
 *    read-then-write check that a race would sail straight through (§4.5.4).
 * 5. **Every credit belongs to a batch with its own end date** (migration 0036). The batch that ends first
 *    is spent first, a refund goes back to its batch, and credits whose date has passed are written off with
 *    one `expiry` row per batch. `balance()` leaves them out before that row exists.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createScopedLogger } from '~/utils/logger';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { normalizeBillingCountry, readCreditAgeSettings, type CreditSource } from './credit-age';
import {
  addBatch,
  applyAgeRules,
  dueCredits,
  emptyBatchBook,
  expireBatches,
  reconcileBatches,
  returnToBatches,
  spendableInOrder,
  spendFromBatches,
  takeBackBatch,
  type BatchBook,
  type StoredBatch,
} from './credit-batches';

const logger = createScopedLogger('ledger');

/**
 * `media` (2026-07-18, migration 0009): an up-front debit for image/video generation (§4.16). Unlike
 * `generation` it may NEVER go negative — the debit runs BEFORE any spend at KIE, so an insufficient
 * balance refuses the render instead of overdrawing. Its refunds reuse `refund`.
 */
/**
 * `search` (migration 0010): a flat per-call debit for the agent's `web_search` research tool (§4.2).
 * Debited AFTER a paid vendor (SerpApi/Brave) returns, INSIDE an LLM generation the user already passed
 * the gate for — so like `generation` it may go negative (refusing it mid-generation only loses the
 * audit trail; the vendor was already paid). Not anchored to a generations row (generation_id null).
 */
/**
 * `project_create` (migration 0015): the flat charge for creating a New Project (§4.4a). Like `media`
 * and `license` — and UNLIKE `search` — it is debited BEFORE anything is provisioned (no project row, no
 * VM, no template fetch), so an insufficient balance REFUSES rather than overdrawing; it is absent from
 * `mayGoNegative` below. Not anchored to a generations row (creation runs no generation at all).
 */
/**
 * `expiry` and `payment_reversal` (migration 0036) are written by the ledger itself, never by a caller.
 * `expiry` is one batch of credits whose date has passed, dated with that date; it can never go below zero.
 * `payment_reversal` takes back the credits of a refunded payment. It may go below zero: the money is gone,
 * whatever the user has spent since.
 */
/**
 * The runtime inventory. The union is DERIVED from it rather than declared beside it, so a reason cannot
 * exist in the type and be invisible to the tests that check the type against the SQL `CHECK` constraint
 * (`ledger-sql.spec.ts`) — the three lockstep places (union, `mayGoNegative`, SQL) drifting apart is a
 * mis-bill that throws nothing.
 */
export const LEDGER_REASONS = [
  'grant',
  'purchase',
  'generation',
  'media',
  'search',
  'project_create',
  'refund',
  'promo',
  'adjustment',
  'expiry',
  'payment_reversal',
] as const;

export type LedgerReason = (typeof LEDGER_REASONS)[number];

export interface LedgerEntry {
  id: string;
  userId: string;

  /** Signed: positive credits the user, negative debits. A `generation` is always negative. */
  delta: number;

  reason: LedgerReason;

  /** The generation this debit (or its refund) belongs to — makes every charge attributable. */
  generationId?: string;

  /** Stripe. `paymentRef` is the IDEMPOTENCY key for purchases (§4.6). */
  paymentProvider?: string;
  paymentRef?: string;

  /** The derived balance at this row. The writer computes it; nobody else may supply it. */
  balanceAfter: number;

  /** Free-text audit note — a refund reason, an admin adjustment justification. */
  note?: string;

  createdAt: string;
}

/** A change to a user's credits. The ledger works out the rest. */
export interface NewLedgerEntry extends Omit<LedgerEntry, 'id' | 'balanceAfter' | 'createdAt'> {
  /** What kind of credits a positive row adds. Left out, it follows from the reason. */
  batchSource?: 'plan' | 'pack';

  /** The billing country the payment company confirmed. */
  billingCountry?: string | null;

  /** The ledger row this refund gives back, when there is no generation id to find it by. */
  refundOf?: string;
}

/** Credits that were added together and end together. */
export interface CreditBatch {
  id: string;
  source: CreditSource;
  remaining: number;
  createdAt: string;

  /** `null` when these credits never expire. */
  expiresAt: string | null;
  noticeDismissedAt: string | null;
}

/** A warning email that was just queued. */
export interface ClaimedWarning {
  emailId: string;
  batchIds: string[];
}

/** A refunded payment, as the total to have taken back, so a repeat takes nothing. */
export interface TakeBackInput {
  userId: string;

  /** The payment whose credits are taken back. */
  paymentRef: string;

  /** The total to have taken back by now, not only this time. */
  targetCredits: number;
}

export class DuplicateGrantError extends Error {
  constructor() {
    super('This account has already received its starter credits.');
    this.name = 'DuplicateGrantError';
  }
}

export class DuplicatePaymentError extends Error {
  constructor(paymentRef: string) {
    super(`Payment ${paymentRef} has already been credited.`);
    this.name = 'DuplicatePaymentError';
  }
}

/**
 * A project-create refund that has already been paid (migration 0015's partial unique index).
 *
 * Nothing issues these refunds any more (owner, 2026-12-12). Kept because the index is shipped and old
 * refund rows remain in the ledger.
 *
 * Like `DuplicateGrantError`, this is the SUCCESS path for its caller — the user has their credits back
 * — and it exists so the guarantee is STRUCTURAL rather than a read-then-write check a second tab or a
 * double-clicked Delete sails straight through.
 */
export class DuplicateRefundError extends Error {
  constructor(note: string) {
    super(`A refund for ${note} has already been issued.`);
    this.name = 'DuplicateRefundError';
  }
}

/**
 * A second `generation` debit naming a generation id that was already debited (migration 0029's partial
 * unique index; no-unbilled-usage verifier defect B). For settlement this means "already billed": two
 * settlers raced for one generation and the other won. Never a refund, never a second row.
 */
export class DuplicateGenerationDebitError extends Error {
  constructor(generationId: string) {
    super(`Generation ${generationId} has already been debited.`);
    this.name = 'DuplicateGenerationDebitError';
  }
}

/** Does `entry` fall under migration 0029's index (one `generation` debit per generation id)? */
export function isOncePerGenerationDebit(entry: Pick<LedgerEntry, 'reason' | 'generationId'>): boolean {
  return entry.reason === 'generation' && typeof entry.generationId === 'string' && entry.generationId.length > 0;
}

/**
 * Notes whose refund may happen at most once, matching migration 0015's partial index predicate.
 *
 * Narrow on purpose: every other refund note repeats legitimately (one user sees "Generation failed"
 * many times), so widening this rejects refunds users are owed.
 */
export function isSingleRefundNote(reason: LedgerReason, note?: string): boolean {
  return reason === 'refund' && typeof note === 'string' && note.startsWith('project_create:');
}

export interface Ledger {
  /** Append a row, deriving `balanceAfter`. Throws on a duplicate grant or a replayed payment. */
  append(entry: NewLedgerEntry): Promise<LedgerEntry>;

  /**
   * What the user can really spend: the `balanceAfter` of the latest row, without credits whose date has
   * passed. Zero when the user has no rows. Throws when it cannot be read; an outage is not an empty account.
   */
  balance(userId: string): Promise<number>;

  list(userId: string, limit?: number): Promise<LedgerEntry[]>;

  /**
   * Cross-USER listing by reason, newest first — the §4.10 admin refund audit (`spec/fail-loud.md`).
   *
   * Every refund is the platform eating a real provider bill, so "am I refunding people, and why?"
   * is an operator question the ledger must answer without a database console. READ-ONLY and
   * display-scoped: nothing may derive a balance from this (balances come from the per-user chain,
   * ordered by `seq` — migration 0003), which is why the FS backend is allowed to order it by
   * `createdAt`: good enough to sort a report, never good enough to pick "the latest row".
   *
   * `offset` pages deeper into history (newest first) — the audit must be able to reach EVERY row,
   * not only the most recent page: an audit with an invisible tail is a partial audit presenting as
   * a complete one.
   */
  listByReason(reason: LedgerReason, limit?: number, offset?: number): Promise<LedgerEntry[]>;

  /** Has this user ever been granted? Cheap check for the UI; the index is the real guard. */
  hasGrant(userId: string): Promise<boolean>;

  /**
   * Every row of this user's carrying the given audit `note`, oldest first.
   *
   * Exists for the `project_create` charge/refund pair (migration 0015), which has NO generation to
   * anchor to — the note is its only link to the project it paid for. An exact lookup rather than a
   * paged `list()` scan on purpose: a heavy user's charge falls off the end of any page window, and the
   * refund would then silently not happen for exactly the users with the most history. It is also what
   * makes the double-refund check exact ("is there already a refund carrying this note?").
   */
  listByNote(userId: string, note: string): Promise<LedgerEntry[]>;

  /** Batches with credits left that have not expired, the soonest first and never-expiring ones last. */
  listBatches(userId: string): Promise<CreditBatch[]>;

  /** Write the expiry rows that are due for one user. Returns the credits that expired. */
  expireDue(userId: string): Promise<number>;

  /** Users who have credits past their date that still need an expiry row. */
  usersWithDueCredits(limit: number): Promise<string[]>;

  /** Take back a refunded payment's credits that have not expired. `null` when nothing is left to take. */
  takeBackPayment(input: TakeBackInput): Promise<LedgerEntry | null>;

  /** Users with unspent, unwarned credits that expire within `warningDays`. */
  usersToWarn(warningDays: number, limit: number): Promise<string[]>;

  /** Mark a user's credits as warned and queue one email, in one step. `null` when there is nothing to warn about. */
  claimExpiryWarning(userId: string, warningDays: number): Promise<ClaimedWarning | null>;

  /** The batches of a queued warning as they are now. */
  readBatches(batchIds: string[]): Promise<CreditBatch[]>;

  /** Let these batches be warned about again, because their email was never sent. */
  forgetWarning(batchIds: string[]): Promise<void>;

  /** Close the notice for every batch that expires at or before `upTo`. */
  dismissExpiryNotice(userId: string, upTo: string): Promise<void>;
}

function newId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  return `led_${stamp}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Should this entry be refused for driving the balance below zero?
 *
 * A `generation` debit is exempt. We charge AFTER the model has run, and §4.2.1 forbids killing an
 * in-flight generation over balance — so the true cost can legitimately exceed what was there when
 * the gate ran. Refusing to record it would mean we ate the cost AND lost the audit trail. Record the
 * truth, let the balance go negative, and let the gate refuse the NEXT one.
 */
function mayGoNegative(reason: LedgerReason): boolean {
  /*
   * 'search' joins them: it is debited mid-generation after the vendor was already paid, so it cannot
   * be refused without eating the cost AND losing the audit trail (migration 0010).
   *
   * 🔴 'media' and 'project_create' are deliberately ABSENT: each debits BEFORE the spend it pays for,
   * so each must refuse rather than overdraw. Adding one here silently converts a refusal into free
   * work on the platform's bill.
   *
   * 'payment_reversal' joins them: the payment was refunded, whatever the user has spent since.
   */
  return reason === 'generation' || reason === 'adjustment' || reason === 'search' || reason === 'payment_reversal';
}

/** What kind of credits a positive row adds, when the caller does not say. Migration 0036 has the same rule. */
function batchSourceFor(entry: Pick<NewLedgerEntry, 'reason' | 'batchSource'>): CreditSource {
  if (entry.batchSource) {
    return entry.batchSource;
  }

  if (entry.reason === 'purchase') {
    return 'pack';
  }

  return entry.reason === 'adjustment' ? 'staff' : 'grant';
}

/** The audit note of a row the ledger writes about one batch. */
const batchNote = (batchId: string): string => `credit_batch:${batchId}`;

/*
 * ---------------------------------------------------------------------------------------------
 * Filesystem ledger (local mode)
 * ---------------------------------------------------------------------------------------------
 */

/** One user's rows and batches while a change is made. Nothing is on disk until `_save`. */
interface LocalAccount {
  userId: string;
  rows: LedgerEntry[];
  newRows: LedgerEntry[];
  book: BatchBook;
  now: number;
}

const BOOK_SUFFIX = '.batches.json';

/** Whether a file or folder is simply not there, which means "no rows yet". Any other failure is a real one. */
function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

/** The latest `balanceAfter`, before credits whose date has passed are taken off. */
function latestBalance(rows: LedgerEntry[]): number {
  return rows.length ? rows[rows.length - 1].balanceAfter : 0;
}

function storedBatchToBatch(batch: StoredBatch): CreditBatch {
  const { id, source, remaining, createdAt, expiresAt, noticeDismissedAt } = batch;

  return { id, source, remaining, createdAt, expiresAt, noticeDismissedAt };
}

/** Refuse what the database's unique indexes refuse. A real guarantee only inside `_serialize`. */
function assertNotRepeated(entry: NewLedgerEntry, rows: LedgerEntry[]): void {
  if (entry.reason === 'grant' && rows.some((row) => row.reason === 'grant')) {
    throw new DuplicateGrantError();
  }

  if (entry.paymentRef && rows.some((row) => row.paymentRef === entry.paymentRef)) {
    throw new DuplicatePaymentError(entry.paymentRef);
  }

  // Mirrors migration 0029's partial unique index.
  if (
    isOncePerGenerationDebit(entry) &&
    rows.some((row) => row.reason === 'generation' && row.generationId === entry.generationId)
  ) {
    throw new DuplicateGenerationDebitError(entry.generationId!);
  }

  // Mirrors migration 0015's partial unique index.
  if (
    isSingleRefundNote(entry.reason, entry.note) &&
    rows.some((row) => row.note === entry.note && row.reason === 'refund')
  ) {
    throw new DuplicateRefundError(entry.note!);
  }
}

/**
 * The local-development ledger.
 *
 * Real append-only semantics against a JSONL file, with an in-process mutex so concurrent
 * generations cannot interleave a read-compute-write and produce two rows with the same
 * `balanceAfter`. Single-process only — which is exactly what local development is. Production runs
 * on Postgres, where the guarantee comes from a real transaction (below).
 *
 * The batches are in `<user>.batches.json` beside the rows. Every change works on a copy in memory and is
 * saved at the end, rows first, so a refused change leaves nothing behind. If the two files ever disagree,
 * for example after `pnpm credits`, the rows are right and the batches are made to fit them on load.
 */
export class FsLedger implements Ledger {
  private readonly _dir: string;
  private _chain: Promise<unknown> = Promise.resolve();

  /**
   * @param dir - The folder of the ledger files. Absent = the platform's data folder.
   * @param _clock - The time in milliseconds. A test sets it to move past an expiry date.
   */
  constructor(
    dir?: string,
    private readonly _clock: () => number = Date.now,
  ) {
    this._dir = dir ?? path.join(platformDataDir(), 'ledger');
  }

  async append(entry: NewLedgerEntry): Promise<LedgerEntry> {
    return this._change(entry.userId, (account) => {
      assertNotRepeated(entry, account.rows);

      const { batchSource, billingCountry, refundOf, ...fields } = entry;
      const previousBalance = latestBalance(account.rows);
      const balanceAfter = previousBalance + entry.delta;

      // Only a rise can cross zero from below, so a refund into debt is always allowed.
      if (balanceAfter < 0 && entry.delta < 0 && !mayGoNegative(entry.reason)) {
        throw new Error(`Refusing to append ${entry.reason}: it would drive the balance negative.`);
      }

      const row = this._addRow(account, fields);

      if (entry.delta < 0) {
        spendFromBatches(account.book, {
          ledgerId: row.id,
          generationId: entry.generationId ?? null,
          amount: -entry.delta,
        });
      }

      if (entry.delta > 0) {
        this._addCredits(account, entry, previousBalance);
      }

      return row;
    });
  }

  async balance(userId: string): Promise<number> {
    const { rows, book, now } = await this._serialize(() => this._open(userId));

    return latestBalance(rows) - dueCredits(book, now);
  }

  async listBatches(userId: string): Promise<CreditBatch[]> {
    const { book, now } = await this._serialize(() => this._open(userId));

    return spendableInOrder(book)
      .filter((batch) => batch.expiresAt === null || Date.parse(batch.expiresAt) > now)
      .map(storedBatchToBatch);
  }

  async expireDue(userId: string): Promise<number> {
    return this._change(userId, (account) => account.newRows.reduce((total, row) => total - row.delta, 0));
  }

  async usersWithDueCredits(limit: number): Promise<string[]> {
    const now = this._clock();
    const due: Array<{ userId: string; firstExpiry: string }> = [];

    for (const { userId, book } of await this._serialize(() => this._readAllBooks())) {
      const [soonest] = spendableInOrder(book);

      if (soonest?.expiresAt && dueCredits(book, now) > 0) {
        due.push({ userId, firstExpiry: soonest.expiresAt });
      }
    }

    return due
      .sort((first, second) => first.firstExpiry.localeCompare(second.firstExpiry))
      .slice(0, limit)
      .map(({ userId }) => userId);
  }

  async takeBackPayment({ userId, paymentRef, targetCredits }: TakeBackInput): Promise<LedgerEntry | null> {
    return this._change(userId, (account) => {
      const ledgerId = newId();
      const taken = takeBackBatch(account.book, { ledgerId, paymentRef, targetCredits });
      const batch = account.book.batches.find((candidate) => candidate.paymentRef === paymentRef);

      if (!batch || taken === 0) {
        return null;
      }

      return this._addRow(
        account,
        {
          userId,
          delta: -taken,
          reason: 'payment_reversal',
          paymentRef: `${paymentRef}#taken-back-${batch.takenBack}`,
          note: batchNote(batch.id),
        },
        { id: ledgerId },
      );
    });
  }

  /** The local developer has no address, so nobody is warned by email here. */
  async usersToWarn(): Promise<string[]> {
    return [];
  }

  /** The local developer has no address, so no email is ever queued here. */
  async claimExpiryWarning(): Promise<ClaimedWarning | null> {
    return null;
  }

  async readBatches(batchIds: string[]): Promise<CreditBatch[]> {
    const books = await this._serialize(() => this._readAllBooks());

    return books
      .flatMap(({ book }) => book.batches)
      .filter((batch) => batchIds.includes(batch.id))
      .map(storedBatchToBatch);
  }

  /** Nothing to forget: no batch is ever marked as warned here. */
  async forgetWarning(): Promise<void> {
    return undefined;
  }

  async dismissExpiryNotice(userId: string, upTo: string): Promise<void> {
    await this._change(userId, ({ book, now }) => {
      const dismissedAt = new Date(now).toISOString();

      for (const batch of spendableInOrder(book)) {
        const isCovered = batch.expiresAt !== null && Date.parse(batch.expiresAt) <= Date.parse(upTo);

        if (isCovered && batch.noticeDismissedAt === null) {
          batch.noticeDismissedAt = dismissedAt;
        }
      }
    });
  }

  async list(userId: string, limit = 100): Promise<LedgerEntry[]> {
    const rows = await this._read(userId);

    return rows.slice(-limit).reverse();
  }

  async hasGrant(userId: string): Promise<boolean> {
    return (await this._read(userId)).some((r) => r.reason === 'grant');
  }

  async listByNote(userId: string, note: string): Promise<LedgerEntry[]> {
    return (await this._read(userId)).filter((r) => r.note === note);
  }

  async listByReason(reason: LedgerReason, limit = 100, offset = 0): Promise<LedgerEntry[]> {
    let files: string[];

    try {
      files = await fs.readdir(this._dir);
    } catch {
      return []; // No ledger dir yet = no rows, honestly.
    }

    const all: LedgerEntry[] = [];

    for (const file of files.filter((f) => f.endsWith('.jsonl'))) {
      // `_read` keys off the userId→filename mapping; read the file directly to cover every user.
      try {
        const raw = await fs.readFile(path.join(this._dir, file), 'utf8');

        for (const line of raw.split('\n').filter(Boolean)) {
          const row = JSON.parse(line) as LedgerEntry;

          if (row.reason === reason) {
            all.push(row);
          }
        }
      } catch {
        continue; // One unreadable file must not blank the whole audit.
      }
    }

    // Display ordering only (see the interface note) — balances never derive from this.
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(offset, offset + limit);
  }

  private _safeName(userId: string): string {
    // The user id becomes a filename — never let one traverse.
    return userId.replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  private _file(userId: string): string {
    return path.join(this._dir, `${this._safeName(userId)}.jsonl`);
  }

  private _bookFile(userId: string): string {
    return path.join(this._dir, `${this._safeName(userId)}${BOOK_SUFFIX}`);
  }

  /**
   * Serialize every mutation. Without this, two concurrent appends both read the same last row. A read that
   * needs the rows and the batches waits its turn too, so it never sees one file without the other.
   */
  private _serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this._chain.then(fn, fn);
    this._chain = run.catch(() => undefined);

    return run;
  }

  /** Throws when the file is there but cannot be read: a lost history must not look like an empty account. */
  private async _read(userId: string): Promise<LedgerEntry[]> {
    try {
      const raw = await fs.readFile(this._file(userId), 'utf8');

      return raw
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as LedgerEntry);
    } catch (error) {
      if (isMissingFile(error)) {
        return [];
      }

      throw error;
    }
  }

  /**
   * The saved batches, or `null` for a user without any. Read and written without `await`: it is one small
   * file of the one local user, and waiting for the disk eight more times made every change three times slower.
   */
  private _readBook(userId: string): BatchBook | null {
    try {
      return JSON.parse(readFileSync(this._bookFile(userId), 'utf8')) as BatchBook;
    } catch (error) {
      if (isMissingFile(error)) {
        return null;
      }

      throw error;
    }
  }

  private async _readAllBooks(): Promise<Array<{ userId: string; book: BatchBook }>> {
    let fileNames: string[];

    try {
      fileNames = await fs.readdir(this._dir);
    } catch (error) {
      if (isMissingFile(error)) {
        return [];
      }

      throw error;
    }

    const userIds = fileNames
      .filter((name) => name.endsWith(BOOK_SUFFIX))
      .map((name) => name.slice(0, -BOOK_SUFFIX.length));
    const accounts = await Promise.all(
      userIds.map(async (userId) => ({ userId, book: (await this._open(userId)).book })),
    );

    return accounts;
  }

  /** A user's rows and batches as they are now, with the server's present age rules. Writes nothing. */
  private async _open(userId: string): Promise<LocalAccount> {
    const rules = readCreditAgeSettings();
    const now = this._clock();
    const rows = await this._read(userId);
    const book = this._readBook(userId) ?? emptyBatchBook(rules);

    reconcileBatches(book, latestBalance(rows), newId, now);
    applyAgeRules(book, rules, now);

    return { userId, rows, newRows: [], book, now };
  }

  /** Run one change for a user: what is due expires first, then the change, then both files are saved. */
  private _change<T>(userId: string, change: (account: LocalAccount) => T): Promise<T> {
    return this._serialize(async () => {
      const account = await this._open(userId);

      for (const { batchId, credits, expiredAt } of expireBatches(account.book, account.now)) {
        this._addRow(
          account,
          { userId, delta: -credits, reason: 'expiry', note: batchNote(batchId) },
          { createdAt: expiredAt },
        );
      }

      const result = change(account);

      await this._save(account);

      return result;
    });
  }

  private _addRow(
    account: LocalAccount,
    entry: Omit<LedgerEntry, 'id' | 'balanceAfter' | 'createdAt'>,
    given: { id?: string; createdAt?: string } = {},
  ): LedgerEntry {
    const row: LedgerEntry = {
      ...entry,
      id: given.id ?? newId(),
      balanceAfter: latestBalance(account.rows) + entry.delta,
      createdAt: given.createdAt ?? new Date(account.now).toISOString(),
    };

    account.rows.push(row);
    account.newRows.push(row);

    return row;
  }

  /** Put the credits of a positive row in a batch. A debt is paid first; only the rest can be spent. */
  private _addCredits(account: LocalAccount, entry: NewLedgerEntry, previousBalance: number): void {
    const debt = Math.max(0, -previousBalance);
    const spendable = Math.max(0, entry.delta - debt);

    if (entry.reason === 'refund') {
      returnToBatches(
        account.book,
        {
          generationId: entry.generationId ?? null,
          refundOf: entry.refundOf ?? null,
          amount: spendable,
          createId: newId,
        },
        account.now,
      );

      return;
    }

    addBatch(
      account.book,
      {
        id: newId(),
        source: batchSourceFor(entry),
        paymentRef: entry.paymentRef ?? null,
        billingCountry: normalizeBillingCountry(entry.billingCountry),
        amount: entry.delta,
        remaining: spendable,
        originBatchId: null,
      },
      account.now,
    );
  }

  private async _save({ userId, newRows, book }: LocalAccount): Promise<void> {
    await fs.mkdir(this._dir, { recursive: true });

    if (newRows.length > 0) {
      await fs.appendFile(this._file(userId), newRows.map((row) => `${JSON.stringify(row)}\n`).join(''), 'utf8');
    }

    // Through a temporary file: a crash in the middle of a write leaves the old batches, never half of them.
    const bookFile = this._bookFile(userId);
    const temporaryFile = `${bookFile}.${process.pid}.tmp`;

    writeFileSync(temporaryFile, JSON.stringify(book), 'utf8');
    renameSync(temporaryFile, bookFile);
  }
}

/*
 * ---------------------------------------------------------------------------------------------
 * Supabase ledger (production)
 * ---------------------------------------------------------------------------------------------
 */

function rowToEntry(row: Record<string, any>): LedgerEntry {
  return {
    id: row.id,
    userId: row.user_id,
    delta: row.delta,
    reason: row.reason,
    generationId: row.generation_id ?? undefined,
    paymentProvider: row.payment_provider ?? undefined,
    paymentRef: row.payment_ref ?? undefined,
    balanceAfter: row.balance_after,
    note: row.note ?? undefined,
    createdAt: row.created_at,
  };
}

/** The columns of `credit_batches` a `CreditBatch` is made of. */
interface BatchRow {
  id: string;
  source: CreditSource;
  remaining: number;
  created_at: string;
  expires_at: string | null;
  notice_dismissed_at: string | null;
}

/** The dates stay as Postgres wrote them: a shortened one would no longer find its own batch. */
function rowToBatch(row: BatchRow): CreditBatch {
  return {
    id: row.id,
    source: row.source,
    remaining: row.remaining,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    noticeDismissedAt: row.notice_dismissed_at,
  };
}

/**
 * The production ledger.
 *
 * Every append goes through the `append_ledger_entry` Postgres function, NOT through an
 * insert built here. That is deliberate: deriving `balance_after` correctly requires
 * read-latest-then-insert to be ATOMIC, and only the database can promise that. Doing it in
 * TypeScript would reintroduce precisely the lost-update race the append-only design exists to
 * prevent — under `SELECT ... FOR UPDATE` in the function, concurrent generations serialize.
 *
 * The unique-violation codes below are the real enforcement of "one grant per user" and "one credit
 * per payment": both are partial unique indexes, so a race loses at the database rather than
 * double-granting.
 */
export class SupabaseLedger implements Ledger {
  /** The one time this server's credit ages are written to the database. Empty until then, and after a failure. */
  private _settingsSync: Promise<void> | undefined;

  constructor(private readonly _context?: unknown) {}

  /** The database, after it knows this server's credit ages: every date it works out follows from them. */
  private async _db(): Promise<SupabaseClient> {
    const db = await createAdminClient(this._context);

    this._settingsSync ??= this._syncAgeSettings(db);

    try {
      await this._settingsSync;
    } catch (error) {
      this._settingsSync = undefined;
      throw error;
    }

    return db;
  }

  private async _syncAgeSettings(db: SupabaseClient): Promise<void> {
    const { planDays, packDays, countryLimits } = readCreditAgeSettings(this._context);
    const { error } = await db.rpc('sync_credit_age_settings', {
      p_plan_days: planDays,
      p_pack_days: packDays,
      p_country_limits: countryLimits,
    });

    if (error) {
      throw new Error(`Credit ages could not be saved: ${error.message}`);
    }
  }

  /** Call a ledger function and throw when the database refuses it. `what` starts the error message. */
  private async _call<T>(functionName: string, args: Record<string, unknown>, what: string): Promise<T> {
    const db = await this._db();
    const { data, error } = await db.rpc(functionName, args);

    if (error) {
      throw new Error(`${what} failed: ${error.message}`);
    }

    return data as T;
  }

  async append(entry: NewLedgerEntry): Promise<LedgerEntry> {
    const db = await this._db();

    const { data, error } = await db.rpc('append_ledger_entry', {
      p_user_id: entry.userId,
      p_delta: entry.delta,
      p_reason: entry.reason,
      p_generation_id: entry.generationId ?? null,
      p_payment_provider: entry.paymentProvider ?? null,
      p_payment_ref: entry.paymentRef ?? null,
      p_note: entry.note ?? null,
      p_allow_negative: mayGoNegative(entry.reason),
      p_batch_source: entry.batchSource ?? null,
      p_billing_country: normalizeBillingCountry(entry.billingCountry),
      p_refund_of: entry.refundOf ?? null,
    });

    if (error) {
      // 23505 = unique_violation. Which index fired tells us which idempotency guard caught a replay.
      if (error.code === '23505') {
        if (entry.reason === 'grant') {
          throw new DuplicateGrantError();
        }

        if (isSingleRefundNote(entry.reason, entry.note)) {
          throw new DuplicateRefundError(entry.note!);
        }

        if (entry.paymentRef) {
          throw new DuplicatePaymentError(entry.paymentRef);
        }

        if (isOncePerGenerationDebit(entry)) {
          throw new DuplicateGenerationDebitError(entry.generationId!);
        }
      }

      throw new Error(`Ledger append failed: ${error.message}`);
    }

    return rowToEntry(Array.isArray(data) ? data[0] : data);
  }

  /**
   * The latest row, by `seq` — NEVER by `created_at` — without credits whose date has passed.
   *
   * `created_at` is `now()`, the TRANSACTION timestamp, and two ledger rows written back-to-back
   * routinely share one. When they tie, ordering falls through to a random uuid and "the latest row"
   * becomes "a random one of the rows from this millisecond" — so the balance read is wrong, silently.
   * The sequence in migration 0003 exists precisely to make this ordering total. See its header for the
   * reproduction (a generation debit followed by its auto-refund derived the wrong balance).
   */
  async balance(userId: string): Promise<number> {
    return this._call<number>('spendable_balance', { p_user_id: userId }, 'Ledger balance read');
  }

  async listBatches(userId: string): Promise<CreditBatch[]> {
    const rows = await this._call<BatchRow[]>('list_credit_batches', { p_user_id: userId }, 'Credit batch listing');

    return rows.map(rowToBatch);
  }

  async expireDue(userId: string): Promise<number> {
    return this._call<number>('expire_credit_batches', { p_user_id: userId }, 'Credit expiry');
  }

  async usersWithDueCredits(limit: number): Promise<string[]> {
    return this._call<string[]>('users_with_due_credits', { p_limit: limit }, 'Search for due credits');
  }

  async takeBackPayment({ userId, paymentRef, targetCredits }: TakeBackInput): Promise<LedgerEntry | null> {
    const rows = await this._call<Array<Record<string, any>>>(
      'take_back_payment_credits',
      { p_user_id: userId, p_payment_ref: paymentRef, p_target: targetCredits },
      'Taking back a payment',
    );

    return rows.length > 0 ? rowToEntry(rows[0]) : null;
  }

  async usersToWarn(warningDays: number, limit: number): Promise<string[]> {
    return this._call<string[]>(
      'users_to_warn',
      { p_warning_days: warningDays, p_limit: limit },
      'Search for credits to warn about',
    );
  }

  async claimExpiryWarning(userId: string, warningDays: number): Promise<ClaimedWarning | null> {
    // With nothing to warn about, the database answers a row whose members are all null.
    const email = await this._call<{ id: string | null; batch_ids: string[] } | null>(
      'claim_expiry_warning',
      { p_user_id: userId, p_warning_days: warningDays },
      'Queueing an expiry warning',
    );

    return email?.id ? { emailId: email.id, batchIds: email.batch_ids } : null;
  }

  async readBatches(batchIds: string[]): Promise<CreditBatch[]> {
    const db = await this._db();
    const { data, error } = await db.from('credit_batches').select('*').in('id', batchIds);

    if (error) {
      throw new Error(`Credit batch read failed: ${error.message}`);
    }

    return (data as BatchRow[]).map(rowToBatch);
  }

  async forgetWarning(batchIds: string[]): Promise<void> {
    const db = await this._db();
    const { error } = await db.from('credit_batches').update({ warned_at: null }).in('id', batchIds);

    if (error) {
      throw new Error(`Forgetting an expiry warning failed: ${error.message}`);
    }
  }

  async dismissExpiryNotice(userId: string, upTo: string): Promise<void> {
    const db = await this._db();
    const { error } = await db
      .from('credit_batches')
      .update({ notice_dismissed_at: new Date().toISOString() })
      .eq('user_id', userId)
      .lte('expires_at', upTo)
      .gt('remaining', 0)
      .is('notice_dismissed_at', null);

    if (error) {
      throw new Error(`Closing the expiry notice failed: ${error.message}`);
    }
  }

  async list(userId: string, limit = 100): Promise<LedgerEntry[]> {
    const db = await this._db();

    const { data } = await db
      .from('credit_ledger')
      .select()
      .eq('user_id', userId)
      .order('seq', { ascending: false })
      .limit(limit);

    return (data ?? []).map(rowToEntry);
  }

  async hasGrant(userId: string): Promise<boolean> {
    const db = await this._db();

    const { data } = await db
      .from('credit_ledger')
      .select('id')
      .eq('user_id', userId)
      .eq('reason', 'grant')
      .maybeSingle();

    return Boolean(data);
  }

  async listByNote(userId: string, note: string): Promise<LedgerEntry[]> {
    const db = await this._db();

    const { data, error } = await db
      .from('credit_ledger')
      .select('*')
      .eq('user_id', userId)
      .eq('note', note)
      .order('seq', { ascending: true });

    /*
     * THROW rather than return empty. The caller decides whether a row exists AND whether one has
     * already been refunded, so an outage answering "no rows" would both skip a legitimate refund and
     * — worse — report "not yet refunded" for one that was.
     */
    if (error) {
      throw new Error(`Ledger note lookup failed: ${error.message}`);
    }

    return (data ?? []).map(rowToEntry);
  }

  async listByReason(reason: LedgerReason, limit = 100, offset = 0): Promise<LedgerEntry[]> {
    const db = await this._db();

    // Cross-user by design (admin audit) — service-role read; `seq` gives a total order here too.
    const { data, error } = await db
      .from('credit_ledger')
      .select('*')
      .eq('reason', reason)
      .order('seq', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      throw new Error(`Ledger listByReason failed: ${error.message}`);
    }

    return (data ?? []).map(rowToEntry);
  }
}

let _ledger: Ledger | undefined;

export function getLedger(context?: unknown): Ledger {
  if (!_ledger) {
    _ledger = isSupabaseConfigured(context) ? new SupabaseLedger(context) : new FsLedger();
  }

  return _ledger;
}

/** Test seam. */
export function setLedger(ledger: Ledger | undefined) {
  _ledger = ledger;
}

/**
 * Issue the signup grant. Idempotent by construction (§4.5.4).
 *
 * Called on every sign-in, not just the first — re-verification, an OAuth re-link, or two tabs racing
 * would each try to grant. The unique index means exactly one wins and the rest land here as a
 * `DuplicateGrantError`, which is the SUCCESS path: the user has their grant. Swallow it.
 */
export async function ensureSignupGrant(
  userId: string,
  credits: number,
  context?: unknown,
): Promise<LedgerEntry | null> {
  if (credits <= 0) {
    return null;
  }

  try {
    const entry = await getLedger(context).append({
      userId,
      delta: credits,
      reason: 'grant',
      note: 'Welcome — starter credits',
    });

    logger.info(`Granted ${credits} starter credits to ${userId}`);

    return entry;
  } catch (error) {
    if (error instanceof DuplicateGrantError) {
      return null;
    }

    throw error;
  }
}
