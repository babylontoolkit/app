/**
 * The local copy of the credit batch rules (SPEC §4.6).
 *
 * Production keeps batches in Postgres (migration 0036). Local development has no database, so `FsLedger`
 * uses these functions on a `BatchBook` it keeps beside the ledger file. The two must give the same answers:
 * one table of scenarios runs against both.
 *
 * Every function changes the book it is given and takes the time as milliseconds. The rule that must always
 * hold: the latest balance equals the sum of `remaining` minus the user's debt, and a debt exists only when
 * every batch is at 0.
 */
import type { CreditBatch } from './ledger';
import { creditLifetimeDays, type CreditAgeSettings, type CreditSource } from './credit-age';

const DAY_MS = 86_400_000;

/** A batch as the local ledger stores it. */
export interface StoredBatch extends CreditBatch {
  paymentRef: string | null;
  billingCountry: string | null;
  amount: number;
  expired: number;
  takenBack: number;

  /** For credits returned after their batch had expired: the batch they came from. */
  originBatchId: string | null;
}

/** Credits one charge took from one batch. */
export interface BatchUse {
  ledgerId: string;
  generationId: string | null;
  batchId: string;
  amount: number;
  returned: number;
}

/** The settings that decide when a batch expires. */
export type AgeRules = Pick<CreditAgeSettings, 'planDays' | 'packDays' | 'countryLimits'>;

/** Everything the local ledger remembers about one user's credits. */
export interface BatchBook {
  rules: AgeRules;
  batches: StoredBatch[];
  uses: BatchUse[];
}

/** Credits to add. The book sets the dates. */
export interface NewBatch {
  id: string;
  source: CreditSource;
  paymentRef: string | null;
  billingCountry: string | null;
  amount: number;

  /** Less than `amount` when part of it paid off a debt. */
  remaining: number;
  originBatchId: string | null;
}

/** What one batch lost when its date passed. */
export interface ExpiredCredits {
  batchId: string;
  credits: number;
  expiredAt: string;
}

/** A book without credits, for a user the ledger has not seen yet. */
export function emptyBatchBook(rules: AgeRules): BatchBook {
  return { rules: pickAgeRules(rules), batches: [], uses: [] };
}

/** Add a batch. Its end follows from where the credits came from, the country and the book's rules. */
export function addBatch(book: BatchBook, batch: NewBatch, now: number): void {
  book.batches.push({
    ...batch,
    expired: 0,
    takenBack: 0,
    createdAt: new Date(now).toISOString(),
    expiresAt: expiryDate(batch, now, book.rules),
    noticeDismissedAt: null,
  });
}

/** Empty every batch that is due, and say what each one lost. */
export function expireBatches(book: BatchBook, now: number): ExpiredCredits[] {
  return dueBatches(book, now).map((batch) => {
    const credits = batch.remaining;
    const origin = batch.originBatchId ? findBatch(book, batch.originBatchId) : undefined;

    batch.expired += credits;
    batch.remaining = 0;

    if (origin) {
      // Returned credits that expire count for the purchase they came from, so a refund never takes them again.
      origin.expired += credits;
    }

    return { batchId: batch.id, credits, expiredAt: batch.expiresAt! };
  });
}

/** Take credits out of the batches, the soonest to expire first. What no batch covers is debt. */
export function spendFromBatches(
  book: BatchBook,
  charge: { ledgerId: string; generationId: string | null; amount: number },
): void {
  let creditsLeft = charge.amount;

  for (const batch of spendableInOrder(book)) {
    if (creditsLeft === 0) {
      return;
    }

    const taken = Math.min(batch.remaining, creditsLeft);

    batch.remaining -= taken;
    creditsLeft -= taken;
    book.uses.push({
      ledgerId: charge.ledgerId,
      generationId: charge.generationId,
      batchId: batch.id,
      amount: taken,
      returned: 0,
    });
  }
}

/** Give spendable credits back to the batches the charge used. */
export function returnToBatches(
  book: BatchBook,
  refund: { generationId: string | null; refundOf: string | null; amount: number; createId: () => string },
  now: number,
): void {
  let creditsLeft = refund.amount;

  for (const { use, batch } of openUsesOfCharge(book, refund)) {
    if (creditsLeft === 0) {
      return;
    }

    const returned = Math.min(use.amount - use.returned, creditsLeft);

    use.returned += returned;
    creditsLeft -= returned;

    if (batch.expiresAt === null || Date.parse(batch.expiresAt) > now) {
      batch.remaining += returned;
      continue;
    }

    addBatch(
      book,
      {
        id: refund.createId(),
        source: 'late_refund',
        paymentRef: null,
        billingCountry: batch.billingCountry,
        amount: returned,
        remaining: returned,
        originBatchId: batch.originBatchId ?? batch.id,
      },
      now,
    );
  }

  if (creditsLeft > 0) {
    addBatch(
      book,
      {
        id: refund.createId(),
        source: 'refund',
        paymentRef: null,
        billingCountry: null,
        amount: creditsLeft,
        remaining: creditsLeft,
        originBatchId: null,
      },
      now,
    );
  }
}

/**
 * Take back a refunded payment's credits that have not expired: its own first, then the user's other
 * credits. The rest is debt.
 *
 * @returns The credits taken now. 0 when the target was already reached.
 */
export function takeBackBatch(
  book: BatchBook,
  reversal: { ledgerId: string; paymentRef: string; targetCredits: number },
): number {
  const batch = book.batches.find((candidate) => candidate.paymentRef === reversal.paymentRef);

  if (!batch) {
    return 0;
  }

  const untaken = batch.amount - batch.expired - batch.takenBack;
  const taken = Math.min(reversal.targetCredits - batch.takenBack, untaken);

  if (taken <= 0) {
    return 0;
  }

  const ownCredits = Math.min(batch.remaining, taken);

  batch.remaining -= ownCredits;
  batch.takenBack += taken;
  spendFromBatches(book, { ledgerId: reversal.ledgerId, generationId: null, amount: taken - ownCredits });

  return taken;
}

/** Give held credits the new rules where that is better for the user. Expired credits stay expired. */
export function applyAgeRules(book: BatchBook, rules: AgeRules, now: number): void {
  if (haveSameAges(book.rules, rules)) {
    return;
  }

  book.rules = pickAgeRules(rules);

  for (const batch of book.batches) {
    if (batch.expiresAt === null || Date.parse(batch.expiresAt) <= now) {
      continue;
    }

    const newExpiry = expiryDate(batch, Date.parse(batch.createdAt), book.rules);

    if (newExpiry === null || Date.parse(newExpiry) > Date.parse(batch.expiresAt)) {
      batch.expiresAt = newExpiry;
      batch.noticeDismissedAt = null;
    }
  }
}

/** Make the batches fit a balance that changed outside the app, for example by `pnpm credits`. */
export function reconcileBatches(book: BatchBook, balance: number, createId: () => string, now: number): void {
  const held = book.batches.reduce((total, batch) => total + batch.remaining, 0);
  const missing = Math.max(0, balance) - held;

  if (missing > 0) {
    addBatch(
      book,
      {
        id: createId(),
        source: 'opening',
        paymentRef: null,
        billingCountry: null,
        amount: missing,
        remaining: missing,
        originBatchId: null,
      },
      now,
    );
  }

  if (missing < 0) {
    spendFromBatches(book, { ledgerId: createId(), generationId: null, amount: -missing });
  }
}

/** Credits that are due but not cleaned up yet. */
export function dueCredits(book: BatchBook, now: number): number {
  return dueBatches(book, now).reduce((total, batch) => total + batch.remaining, 0);
}

/** Batches with credits left, the soonest to expire first and never-expiring ones last. */
export function spendableInOrder(book: BatchBook): StoredBatch[] {
  return book.batches.filter((batch) => batch.remaining > 0).sort(bySoonestExpiry);
}

function dueBatches(book: BatchBook, now: number): StoredBatch[] {
  return spendableInOrder(book).filter((batch) => batch.expiresAt !== null && Date.parse(batch.expiresAt) <= now);
}

function findBatch(book: BatchBook, batchId: string): StoredBatch | undefined {
  return book.batches.find((batch) => batch.id === batchId);
}

/** The uses of one charge that were not fully returned, with the batch that keeps its credits longest first. */
function openUsesOfCharge(
  book: BatchBook,
  charge: { generationId: string | null; refundOf: string | null },
): Array<{ use: BatchUse; batch: StoredBatch }> {
  const belongsToCharge = (use: BatchUse) =>
    charge.refundOf !== null
      ? use.ledgerId === charge.refundOf
      : charge.generationId !== null && use.generationId === charge.generationId;

  return book.uses
    .filter((use) => use.amount > use.returned && belongsToCharge(use))
    .flatMap((use) => {
      const batch = findBatch(book, use.batchId);

      return batch ? [{ use, batch }] : [];
    })
    .reverse()
    .sort((first, second) => expiryTime(second.batch) - expiryTime(first.batch));
}

/** A batch's end as a number that sorts: never is later than every date. */
function expiryTime(batch: StoredBatch): number {
  return batch.expiresAt === null ? Number.MAX_SAFE_INTEGER : Date.parse(batch.expiresAt);
}

function bySoonestExpiry(first: StoredBatch, second: StoredBatch): number {
  return (
    expiryTime(first) - expiryTime(second) ||
    Date.parse(first.createdAt) - Date.parse(second.createdAt) ||
    first.id.localeCompare(second.id)
  );
}

function expiryDate(
  batch: Pick<StoredBatch, 'source' | 'billingCountry'>,
  createdAt: number,
  rules: AgeRules,
): string | null {
  const days = creditLifetimeDays(batch.source, batch.billingCountry, rules);

  return days === null ? null : new Date(createdAt + days * DAY_MS).toISOString();
}

/** Only the rules, so a book never stores the other settings. */
function pickAgeRules({ planDays, packDays, countryLimits }: AgeRules): AgeRules {
  return { planDays, packDays, countryLimits };
}

function haveSameAges(first: AgeRules, second: AgeRules): boolean {
  const firstCountries = Object.keys(first.countryLimits);

  return (
    first.planDays === second.planDays &&
    first.packDays === second.packDays &&
    firstCountries.length === Object.keys(second.countryLimits).length &&
    firstCountries.every((country) => first.countryLimits[country] === second.countryLimits[country])
  );
}
