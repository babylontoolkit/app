/**
 * The data of the credits and billing page (SPEC §4.6), from our own records. No payment company is asked, so
 * the page loads while one of them is down.
 */
import { isActiveSubscriptionStatus } from '~/lib/.server/licensing/subscription-access';
import { CREDIT_PACKS, SUBSCRIPTION_PLANS } from '~/lib/.server/billing/catalog';
import { describeCreditRules, readCreditAgeSettings } from '~/lib/.server/billing/credit-age';
import { getGenerationStore } from '~/lib/.server/billing/generations';
import { getLedger, type CreditBatch } from '~/lib/.server/billing/ledger';
import { buildLedgerView, type LedgerReader, type LedgerView } from '~/lib/.server/billing/ledger-view';
import type {
  BillingPageData,
  ExpiryView,
  OrderView,
  PackOffer,
  PlanOffer,
  ProviderOffer,
  PurchaseView,
  SubscriptionView,
} from '~/types/billing';
import { createScopedLogger } from '~/utils/logger';
import { availableProviders } from './settings';
import { getPaymentsStore } from './store';
import { PROVIDER_NAMES, type PaymentOrder, type PaymentRecord, type SubscriptionRecord } from './types';

const logger = createScopedLogger('billing-page');

const ACTIVITY_ROWS = 100;
const SHOWN_PURCHASES = 50;

/** How many payments are read to find the shown ones: those that wait for staff are read but not shown. */
const READ_PAYMENTS = 200;

/** The length of `2027-03-12` in an ISO date. */
const ISO_DAY_LENGTH = 10;

/** A plan's name, also when it is no longer sold. */
function readPlanName(planId: string): string {
  return SUBSCRIPTION_PLANS.find(({ id }) => id === planId)?.name ?? planId;
}

/** What was bought, as the buyer reads it: `Pro plan` or `Pro pack`. */
function describeItem(itemId: string): string {
  const pack = CREDIT_PACKS.find(({ id }) => id === itemId);

  return pack ? `${pack.name} pack` : `${readPlanName(itemId)} plan`;
}

/** A plan record as the browser sees it. */
export function describeSubscription(record: SubscriptionRecord): SubscriptionView {
  return {
    planId: record.planId,
    planName: readPlanName(record.planId),
    creditsPerMonth: record.creditsPerMonth,
    priceCents: record.priceCents,
    provider: record.provider,
    providerName: PROVIDER_NAMES[record.provider],
    status: record.status,
    isActive: isActiveSubscriptionStatus(record.status),
    currentPeriodEnd: record.currentPeriodEnd,
    cancelAtPeriodEnd: record.cancelAtPeriodEnd,
    nextPlanName: record.pendingPlanId ? readPlanName(record.pendingPlanId) : null,
  };
}

/** An order as the buyer follows it. */
export function describeOrder(order: PaymentOrder): OrderView {
  return { id: order.id, status: order.status, title: describeItem(order.itemId), credits: order.credits };
}

/**
 * The user's plan: the current one in every status but `canceled`. Never throws: "could not be read" is its
 * own answer, because `null` would tell a paying user that they have no plan.
 */
export async function readSubscriptionView(
  userId: string,
  context?: unknown,
): Promise<SubscriptionView | 'unavailable' | null> {
  try {
    const record = await getPaymentsStore(context).getCurrentSubscription(userId);

    return record && record.status !== 'canceled' ? describeSubscription(record) : null;
  } catch (error) {
    logger.error(`Could not read the plan of ${userId}: ${(error as Error)?.message ?? error}`);

    return 'unavailable';
  }
}

/** The latest credit history, with what each turn was and what it saved. */
export async function readActivity(
  userId: string,
  context?: unknown,
  reader: LedgerReader = 'user',
): Promise<LedgerView> {
  const entries = await getLedger(context).list(userId, ACTIVITY_ROWS);
  const generationIds = entries.map(({ generationId }) => generationId).filter((id): id is string => Boolean(id));
  const generations = generationIds.length > 0 ? await getGenerationStore(context).listByIds(generationIds) : [];

  return buildLedgerView(entries, generations, reader);
}

function describePurchase(payment: PaymentRecord): PurchaseView {
  const item = describeItem(payment.itemId ?? '');

  return {
    id: payment.id,
    title: payment.kind === 'renewal' ? `${item}, monthly payment` : item,
    credits: payment.credits,
    paidCents: payment.paidCents,
    currency: payment.currency,
    refundedCents: payment.refundedCents,
    providerName: PROVIDER_NAMES[payment.provider],
    receiptUrl: payment.receiptUrl,
    createdAt: payment.createdAt,
  };
}

/** The payments that added credits, newest first. */
async function readPurchases(userId: string, context: unknown): Promise<PurchaseView[]> {
  const payments = await getPaymentsStore(context).listPayments(userId, READ_PAYMENTS);

  return payments
    .filter(({ status }) => status === 'credited')
    .slice(0, SHOWN_PURCHASES)
    .map(describePurchase);
}

/**
 * The purchases next to a plan that was already read. When the plan could not be read either, the records are
 * down and the page says so; the balance must still load then.
 */
async function readPurchasesBeside(
  subscription: BillingPageData['subscription'],
  userId: string,
  context: unknown,
): Promise<PurchaseView[]> {
  try {
    return await readPurchases(userId, context);
  } catch (error) {
    if (subscription !== 'unavailable') {
      throw error;
    }

    logger.error(`Could not read the purchases of ${userId}: ${(error as Error)?.message ?? error}`);

    return [];
  }
}

/** The credits that go first. Batches that end on the same calendar day (UTC) count as one. */
function describeNextExpiry(batches: CreditBatch[]): ExpiryView | null {
  const expiring = batches
    .flatMap(({ remaining, expiresAt }) => (expiresAt ? [{ remaining, expiresAt: toIsoDate(expiresAt) }] : []))
    .sort((first, second) => first.expiresAt.localeCompare(second.expiresAt));

  if (expiring.length === 0) {
    return null;
  }

  const [{ expiresAt }] = expiring;
  const day = expiresAt.slice(0, ISO_DAY_LENGTH);
  const credits = expiring
    .filter((batch) => batch.expiresAt.startsWith(day))
    .reduce((total, { remaining }) => total + remaining, 0);

  return { credits, expiresAt };
}

/** Postgres may write the same moment with another offset, and days are compared as text. */
function toIsoDate(date: string): string {
  return new Date(date).toISOString();
}

function listPlanOffers(): PlanOffer[] {
  return SUBSCRIPTION_PLANS.filter(({ isActive }) => isActive).map(({ id, name, creditsPerMonth, priceCents }) => ({
    id,
    name,
    creditsPerMonth,
    priceCents,
  }));
}

function listPackOffers(): PackOffer[] {
  return CREDIT_PACKS.filter(({ isActive }) => isActive).map(({ id, name, credits, priceCents }) => ({
    id,
    name,
    credits,
    priceCents,
  }));
}

function listProviderOffers(context: unknown): ProviderOffer[] {
  return availableProviders(context).map((id) => ({ id, name: PROVIDER_NAMES[id] }));
}

/**
 * Everything the credits page shows.
 *
 * @param reader - Staff also get what staff wrote beside a change of the credits.
 * @throws Error when the balance, the batches or the history cannot be read. An unreadable plan only becomes
 * `'unavailable'`.
 */
export async function buildBillingPage(
  userId: string,
  context?: unknown,
  reader: LedgerReader = 'user',
): Promise<BillingPageData> {
  const ledger = getLedger(context);
  const subscription = await readSubscriptionView(userId, context);

  const [balance, batches, purchases, activity] = await Promise.all([
    ledger.balance(userId),
    ledger.listBatches(userId),
    readPurchasesBeside(subscription, userId, context),
    readActivity(userId, context, reader),
  ]);

  return {
    balance,
    nextExpiry: describeNextExpiry(batches),
    subscription,
    plans: listPlanOffers(),
    packs: listPackOffers(),
    providers: listProviderOffers(context),
    rules: describeCreditRules(readCreditAgeSettings(context)),
    purchases,
    activity: activity.rows,
  };
}
