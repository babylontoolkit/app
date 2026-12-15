/**
 * Credits that expire: the clean-up, the notice in the app, and the one email before it happens (SPEC §4.6).
 *
 * Credits end on time without any of this, because a balance never counts a credit whose date has passed. The
 * job only writes the history rows and warns people. It runs on every billing sweep.
 *
 * The warning marks the credits and queues the email in one step in the database, so the same credits are never
 * queued twice. The text is written when the email goes out, from the credits as they are then.
 */
import { DEFAULT_APP_URL } from '~/config/brand';
import { findAccount } from '~/lib/.server/account/lookup';
import { buildExpiryEmail } from '~/lib/.server/email/expiry-email';
import { getEmailOutbox, type EmailOutbox, type OutgoingEmail } from '~/lib/.server/email/outbox';
import { isEmailConfigured, sendEmail, type EmailMessage, type EmailResult } from '~/lib/.server/email/resend';
import { envNumber } from '~/lib/.server/env';
import { configuredAppUrl } from '~/lib/.server/platform-urls';
import type { ExpiryNotice } from '~/types/billing';
import { createScopedLogger } from '~/utils/logger';
import { readCreditAgeSettings, WARNING_GROUP_DAYS } from './credit-age';
import { getLedger, type CreditBatch } from './ledger';

const logger = createScopedLogger('credit-expiry');

const DAY_MS = 24 * 60 * 60 * 1000;

/** Users and emails handled per run. The rest have their turn on the next one. */
const PER_RUN = 500;

/** Emails a day, so that sign-up emails keep room in the 100 that Resend's free plan allows. */
const DEFAULT_EMAIL_DAILY_LIMIT = 80;

/** An email that is being sent for longer than this belongs to a run that died. */
const SENDING_LIMIT_MS = 15 * 60 * 1000;

/** Emails without an answer before the run stops. An outage at Resend must not cost everybody their warning. */
const MAX_UNANSWERED_PER_RUN = 3;

const CREDITS_PAGE_PATH = '/settings/credits';

/** What one run did. */
export interface ExpiryJobReport {
  expiredUsers: number;
  queued: number;
  sent: number;

  /** Emails that still wait after this run. */
  waiting: number;
  failed: number;
}

/** A batch of credits that has an end date. */
interface DatedBatch extends CreditBatch {
  expiresAt: string;
}

/** A warning that is ready to go out. */
interface WrittenWarning {
  message: EmailMessage;

  /** Batches of this email it does not mention, because their credits were spent in the meantime. */
  leftOutBatchIds: string[];
}

/** What became of one email in this run. */
type Delivery = 'sent' | 'skipped' | 'failed' | 'unanswered' | 'busy' | 'daily_limit';

/** Until when Resend takes no more email from us. Its quota starts again with the UTC day. */
let quotaUsedUpUntil = 0;

/** Specs only. */
export function resetCreditExpiryForTests(): void {
  quotaUsedUpUntil = 0;
}

const hasDate = (batch: CreditBatch): batch is DatedBatch => batch.expiresAt !== null;

const startOfUtcDay = (time: number): number => Math.floor(time / DAY_MS) * DAY_MS;

const sumCredits = (batches: CreditBatch[]): number => batches.reduce((total, { remaining }) => total + remaining, 0);

/**
 * The warning to show in the app, or `null` when warnings are off or nothing ends soon.
 *
 * It is worked out on every read, so it follows the credits and the settings at once. The dates are the ledger's
 * own text: a shortened one would no longer close the notice for its batch.
 */
export async function readExpiryNotice(
  userId: string,
  context?: unknown,
  now: number = Date.now(),
): Promise<ExpiryNotice | null> {
  const { warningDays } = readCreditAgeSettings(context);

  if (warningDays === 0) {
    return null;
  }

  const openBatches = (await getLedger(context).listBatches(userId))
    .filter(hasDate)
    .filter((batch) => batch.noticeDismissedAt === null && Date.parse(batch.expiresAt) > now);
  const [firstBatch] = openBatches;

  if (!firstBatch || Date.parse(firstBatch.expiresAt) > now + warningDays * DAY_MS) {
    return null;
  }

  const groupEnd = Date.parse(firstBatch.expiresAt) + WARNING_GROUP_DAYS * DAY_MS;
  const endingTogether = openBatches.filter((batch) => Date.parse(batch.expiresAt) <= groupEnd);

  return {
    credits: sumCredits(endingTogether),
    firstExpiresAt: firstBatch.expiresAt,
    lastExpiresAt: endingTogether[endingTogether.length - 1].expiresAt,
  };
}

/** Write off what has expired, queue the warnings that are due, and send what waits. Never throws. */
export async function runCreditExpiryJob(context?: unknown, now: number = Date.now()): Promise<ExpiryJobReport> {
  const report: ExpiryJobReport = { expiredUsers: 0, queued: 0, sent: 0, waiting: 0, failed: 0 };

  await countFailures(report, 'look for expired credits', () => expireDueCredits(report, context));
  await countFailures(report, 'look at the email outbox', async () => {
    const outbox = getEmailOutbox(context);

    if (!outbox) {
      return;
    }

    await countFailures(report, 'queue warnings', () => queueWarnings(report, context));
    report.failed += await outbox.releaseStuck(new Date(now - SENDING_LIMIT_MS).toISOString());

    if (isEmailConfigured(context)) {
      await countFailures(report, 'send the waiting emails', () => sendWaitingEmails(outbox, report, context, now));
    }

    report.waiting = (await outbox.listPending(PER_RUN)).length;
  });

  return report;
}

async function expireDueCredits(report: ExpiryJobReport, context: unknown): Promise<void> {
  const ledger = getLedger(context);

  for (const userId of await ledger.usersWithDueCredits(PER_RUN)) {
    await countFailures(report, `expire the credits of ${userId}`, async () => {
      const expiredCredits = await ledger.expireDue(userId);
      report.expiredUsers += expiredCredits > 0 ? 1 : 0;
    });
  }
}

/** Without email nothing is queued, so the same credits are still warned about once it is set up. */
async function queueWarnings(report: ExpiryJobReport, context: unknown): Promise<void> {
  const { warningDays } = readCreditAgeSettings(context);

  if (warningDays === 0 || !isEmailConfigured(context)) {
    return;
  }

  const ledger = getLedger(context);

  for (const userId of await ledger.usersToWarn(warningDays, PER_RUN)) {
    await countFailures(report, `queue a warning for ${userId}`, async () => {
      const warning = await ledger.claimExpiryWarning(userId, warningDays);
      report.queued += warning ? 1 : 0;
    });
  }
}

/** Send what waits, the oldest first, until our own limit or Resend's is reached. */
async function sendWaitingEmails(
  outbox: EmailOutbox,
  report: ExpiryJobReport,
  context: unknown,
  now: number,
): Promise<void> {
  if (now < quotaUsedUpUntil) {
    return;
  }

  const dailyLimit = envNumber(context, 'EMAIL_DAILY_LIMIT', DEFAULT_EMAIL_DAILY_LIMIT);
  const startOfDay = startOfUtcDay(now);
  let unansweredEmails = 0;

  for (const email of await outbox.listPending(PER_RUN)) {
    // Counted again for every email: another server may be sending too.
    if ((await outbox.countSentSince(new Date(startOfDay).toISOString())) >= dailyLimit) {
      return;
    }

    if (!(await outbox.claim(email.id))) {
      continue;
    }

    const delivery = await deliver(email, outbox, context, now);

    report.sent += delivery === 'sent' ? 1 : 0;
    report.failed += delivery === 'failed' || delivery === 'unanswered' ? 1 : 0;
    unansweredEmails += delivery === 'unanswered' ? 1 : 0;

    if (delivery === 'daily_limit') {
      quotaUsedUpUntil = startOfDay + DAY_MS;
    }

    if (delivery === 'busy' || delivery === 'daily_limit' || unansweredEmails >= MAX_UNANSWERED_PER_RUN) {
      return;
    }
  }
}

/**
 * Write and send one claimed email, and save what became of it. Never throws.
 *
 * An email that went out but could not be saved stays `sending`. It becomes `unknown` later and is not sent again.
 */
async function deliver(email: OutgoingEmail, outbox: EmailOutbox, context: unknown, now: number): Promise<Delivery> {
  try {
    const warning = await writeClaimedWarning(email, outbox, context, now);

    if (!warning) {
      await outbox.finish(email.id, { status: 'skipped', lastError: null });
      return 'skipped';
    }

    const result = await sendWithOneRepeat(warning.message, `${email.id}-${email.attempts}`, context);
    const delivery = await saveResult(email, result, outbox);

    if (delivery === 'sent' && warning.leftOutBatchIds.length > 0) {
      await getLedger(context).forgetWarning(warning.leftOutBatchIds);
    }

    return delivery;
  } catch (error) {
    logger.error(`Could not send the email ${email.id}: ${(error as Error).message}`);
    return 'failed';
  }
}

/** Write the email. When that fails nothing was sent, so it goes back to the queue. */
async function writeClaimedWarning(
  email: OutgoingEmail,
  outbox: EmailOutbox,
  context: unknown,
  now: number,
): Promise<WrittenWarning | null> {
  try {
    return await writeWarning(email, context, now);
  } catch (error) {
    await outbox.finish(email.id, { status: 'pending', lastError: (error as Error).message });
    throw error;
  }
}

/**
 * The warning about the credits as they are now, or `null` when there is nothing to say or nobody to say it to.
 * When the credits are gone their warning is forgotten, so that credits that come back are warned about after all.
 */
async function writeWarning(email: OutgoingEmail, context: unknown, now: number): Promise<WrittenWarning | null> {
  const { warningDays } = readCreditAgeSettings(context);

  if (warningDays === 0) {
    return null;
  }

  // A date beyond this one was moved by new age settings. Those credits get their warning when their time comes.
  const lastWarnedExpiry = now + (warningDays + WARNING_GROUP_DAYS) * DAY_MS;
  const expiringBatches = (await getLedger(context).readBatches(email.batchIds)).filter(hasDate).filter((batch) => {
    const expiry = Date.parse(batch.expiresAt);

    return batch.remaining > 0 && expiry > now && expiry <= lastWarnedExpiry;
  });

  if (expiringBatches.length === 0) {
    await getLedger(context).forgetWarning(email.batchIds);
    return null;
  }

  const account = await findAccount(email.userId, context);

  if (!account?.email) {
    return null;
  }

  const expiringIds = new Set(expiringBatches.map(({ id }) => id));
  const content = buildExpiryEmail({
    items: expiringBatches.map(({ remaining, expiresAt }) => ({ credits: remaining, expiresAt })),
    creditsPageUrl: `${configuredAppUrl(context) ?? DEFAULT_APP_URL}${CREDITS_PAGE_PATH}`,
  });

  return {
    message: { to: account.email, ...content },
    leftOutBatchIds: email.batchIds.filter((batchId) => !expiringIds.has(batchId)),
  };
}

/**
 * Send an email, and once more when there is no answer. The same key makes the repeat safe. After that only
 * "sent" is certain: a refusal of the repeat says nothing about the first try.
 */
async function sendWithOneRepeat(
  message: EmailMessage,
  idempotencyKey: string,
  context: unknown,
): Promise<EmailResult> {
  const firstResult = await sendEmail(message, idempotencyKey, context);

  if (firstResult.outcome !== 'unknown') {
    return firstResult;
  }

  const secondResult = await sendEmail(message, idempotencyKey, context);

  return secondResult.outcome === 'sent' ? secondResult : { outcome: 'unknown', detail: secondResult.detail };
}

async function saveResult(email: OutgoingEmail, result: EmailResult, outbox: EmailOutbox): Promise<Delivery> {
  if (result.outcome === 'sent') {
    await outbox.finish(email.id, { status: 'sent', lastError: null });
    return 'sent';
  }

  logger.warn(`The email ${email.id} was not confirmed: ${result.detail}`);

  if (result.outcome === 'unknown') {
    await outbox.finish(email.id, { status: 'unknown', lastError: result.detail });
    return 'unanswered';
  }

  if (result.reason === 'rejected') {
    await outbox.finish(email.id, { status: 'failed', lastError: result.detail });
    return 'failed';
  }

  await outbox.finish(email.id, { status: 'pending', lastError: result.detail });

  return result.reason;
}

async function countFailures(report: ExpiryJobReport, what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    logger.error(`Could not ${what}: ${(error as Error).message}`);
    report.failed += 1;
  }
}
