/**
 * What a payment company's message does to our records (SPEC §4.6). The only code that adds purchased credits,
 * also when staff apply a payment by hand.
 *
 * A message is only a signal. What it gives comes from our own order or plan record, and every message can come
 * twice, late, or after a run that stopped halfway. So every step can run again with the same result, and the
 * step that marks the work as done comes last.
 */
import { createScopedLogger } from '~/utils/logger';
import { findAccount } from '~/lib/.server/account/lookup';
import { getAssetEntitlementStore } from '~/lib/.server/assets/entitlements';
import {
  CREDIT_PACKS,
  getCreditPack,
  getSubscriptionPlan,
  SUBSCRIPTION_PLANS,
  type CreditPack,
} from '~/lib/.server/billing/catalog';
import { normalizeBillingCountry } from '~/lib/.server/billing/credit-age';
import { DuplicatePaymentError, getLedger, type LedgerEntry } from '~/lib/.server/billing/ledger';
import { isActiveSubscriptionStatus } from '~/lib/.server/licensing/subscription-access';
import { ALERT_SIGNALS, FUNNEL_EVENTS, getMonitor, type AlertSeverity } from '~/lib/.server/monitoring';
import { isUuid } from '~/lib/.server/uuid';
import { getPaymentGateway } from './gateways';
import { describeProviders } from './settings';
import { getPaymentsStore, type NewPayment, type SubscriptionFields, type SubscriptionUpdate } from './store';
import { OPEN_ORDER_STATUSES } from './supabase-store';
import {
  PROVIDER_NAMES,
  PurchaseRefusedError,
  type ConfirmedPayment,
  type PaymentEvent,
  type PaymentMessage,
  type PaymentOrder,
  type PaymentProviderId,
  type PaymentRecord,
  type PaymentReversal,
  type ReviewReason,
  type SubscriptionChange,
  type SubscriptionRecord,
  type SubscriptionStatus,
} from './types';

const logger = createScopedLogger('payments');

/** How far back a user's ledger and payments are searched. */
const SEARCH_LIMIT = 1000;

const ALREADY_HANDLED = 'This payment was already handled.';

/** What one message did. */
export interface MessageOutcome {
  events: number;

  /** Payments whose credits were added now, without repeats. */
  credited: number;
}

/** Staff's answer to "who bought what?" for a payment that waits for them. */
export interface ReviewedPayment {
  paymentId: string;
  userId: string;
  item: { kind: 'plan' | 'pack'; itemId: string };
}

/** Xsolla asked about a user we do not have. */
export class UnknownBuyerError extends Error {
  constructor() {
    super('There is no account with this user id.');
    this.name = 'UnknownBuyerError';
  }
}

/** What was bought, as our own records have it. */
interface Purchase {
  userId: string;
  kind: PaymentRecord['kind'];
  isPlan: boolean;
  itemId: string;
  priceCents: number;
  credits: number;

  /** The order this payment completes. `null` for a normal renewal. */
  orderId: string | null;

  /** This renewal is the first month of the lower plan the user chose. */
  startsLowerPlan: boolean;
}

/** What a company said about the plan when it was paid. */
type PaidPlanFacts = Pick<
  ConfirmedPayment,
  | 'provider'
  | 'providerSubscriptionId'
  | 'providerCustomerId'
  | 'currentPeriodEnd'
  | 'billingCountry'
  | 'subscriptionStatus'
>;

/** A plan staff chose, saved but not yet current, and what its company says about it. */
interface ReviewedPlan {
  plan: SubscriptionRecord;
  reportedStatus: SubscriptionStatus | null;
}

/** What a company's event says to find the order it belongs to. */
interface OrderHint {
  provider: PaymentProviderId;
  orderId: string | null;
  userId: string | null;
  itemId: string | null;
}

/* ------------------------------------------------------------------ the message */

/**
 * Check a company's message and do everything it says, in order.
 *
 * @throws InvalidPaymentSignatureError when the company did not sign it. Nothing was changed.
 * @throws UnknownBuyerError when the company asks about a user we do not have.
 * @throws Error when our side failed. The company must send the message again; nothing is done twice.
 */
export async function receivePaymentMessage(
  provider: PaymentProviderId,
  message: PaymentMessage,
  context?: unknown,
): Promise<MessageOutcome> {
  const events = await getPaymentGateway(provider, context).readMessage(message);

  await getPaymentsStore(context).recordMessage(provider, new Date().toISOString());

  let credited = 0;

  for (const event of events) {
    if (event.kind === 'payment') {
      const hasAddedCredits = await applyPayment(event, context);
      credited += hasAddedCredits ? 1 : 0;
    } else {
      await applyOtherEvent(event, context);
    }
  }

  return { events: events.length, credited };
}

async function applyOtherEvent(event: Exclude<PaymentEvent, ConfirmedPayment>, context: unknown): Promise<void> {
  switch (event.kind) {
    case 'subscription':
      await applySubscriptionChange(event, context);
      break;
    case 'order_status':
      await applyOrderStatus(event.orderId, event.status, context);
      break;
    case 'reversal':
      await applyReversal(event.reversal, context);
      break;
    case 'asset':
      await getAssetEntitlementStore(context).grant(event.userId, event.assetId, event.paymentRef);
      break;
    case 'validate_user':
      await validateBuyer(event.userId, context);
      break;
  }
}

async function validateBuyer(userId: string, context: unknown): Promise<void> {
  if (!(await findAccount(userId, context))) {
    throw new UnknownBuyerError();
  }
}

/** Only an open order changes: a company may say `processing` again after the payment failed or arrived. */
async function applyOrderStatus(
  orderId: string,
  status: 'processing' | 'failed' | 'expired',
  context: unknown,
): Promise<void> {
  const store = getPaymentsStore(context);
  const order = await store.getOrder(orderId);

  if (order && OPEN_ORDER_STATUSES.includes(order.status)) {
    await store.updateOrder(order.id, { status });
  }
}

/** Tell staff about something only a person can put right. */
function alertStaff(detail: string, severity: AlertSeverity, userId: string | null, context: unknown): void {
  getMonitor(context).alert(ALERT_SIGNALS.WEBHOOK_FAILURE, detail, {
    severity,
    scope: 'payments',
    userId: userId ?? undefined,
  });
}

/* --------------------------------------------------------------------- payments */

/** An id of ours, or `null` when a company sent something that cannot be one. */
function readOwnId(id: string | null): string | null {
  return id && isUuid(id) ? id.toLowerCase() : null;
}

/**
 * Add the credits of one confirmed payment, once.
 *
 * @returns Whether the credits were added by this call.
 */
async function applyPayment(event: ConfirmedPayment, context: unknown): Promise<boolean> {
  // An Xsolla trial starts with a payment of nothing.
  if (event.priceCents === 0) {
    return false;
  }

  const store = getPaymentsStore(context);
  const paid: ConfirmedPayment = {
    ...event,
    userId: readOwnId(event.userId),
    orderId: readOwnId(event.orderId),
    billingCountry: normalizeBillingCountry(event.billingCountry),
  };
  const plan = paid.providerSubscriptionId
    ? await store.getSubscription(paid.provider, paid.providerSubscriptionId)
    : null;
  const found = await identifyPurchase(paid, plan, context);
  const payment = await store.savePayment(describePayment(paid, found));

  if (payment.status === 'needs_review' || payment.status === 'dismissed') {
    return false;
  }

  if (payment.status === 'credited') {
    await finishPayment(payment, context);
    return false;
  }

  const purchase = await recallPurchase(payment, found, paid, plan, context);
  const reviewReason = await findReviewReason(paid, purchase, context);

  if (!purchase || reviewReason) {
    await holdForReview(payment, purchase, plan, reviewReason ?? 'unknown_order', context);
    return false;
  }

  if (purchase.isPlan) {
    const paidPlan = await store.saveSubscription(describePaidPlan(purchase, paid, plan));
    await makePaidPlanCurrent(paidPlan, purchase, paid.subscriptionStatus, context);
  }

  await addPurchasedCredits(payment, purchase, context);
  await finishPayment(await markCredited(payment, purchase, context), context);

  return true;
}

/** The order an event is about: the one it names, else the newest open one for the same user, company and item. */
async function findOrder(hint: OrderHint, context: unknown): Promise<PaymentOrder | null> {
  const store = getPaymentsStore(context);
  const orderId = readOwnId(hint.orderId);
  const userId = readOwnId(hint.userId);
  const named = orderId ? await store.getOrder(orderId) : null;

  if (named) {
    return named.provider === hint.provider ? named : null;
  }

  if (!userId || !hint.itemId) {
    return null;
  }

  const openOrders = await store.listOpenOrders(userId);

  return openOrders.find((order) => order.provider === hint.provider && order.itemId === hint.itemId) ?? null;
}

/** What was bought, or `null` when neither a plan record nor an order of ours knows it. */
async function identifyPurchase(
  event: ConfirmedPayment,
  plan: SubscriptionRecord | null,
  context: unknown,
): Promise<Purchase | null> {
  if (plan) {
    return (await identifyLowerPlanStart(event, plan, context)) ?? identifyPlanMonth(event, plan, context);
  }

  const order = await findOrder(event, context);

  return order && purchaseOfOrder(order);
}

function purchaseOfOrder(order: PaymentOrder): Purchase {
  const { userId, kind, itemId, priceCents, credits } = order;

  return {
    userId,
    kind,
    isPlan: kind !== 'pack',
    itemId,
    priceCents,
    credits,
    orderId: order.id,
    startsLowerPlan: false,
  };
}

/**
 * The first month of a planned lower plan at Stripe, where the same subscription goes on at the lower price.
 * The price tells it from an invoice Stripe wrote before the change, which is still for the old plan.
 */
async function identifyLowerPlanStart(
  event: ConfirmedPayment,
  plan: SubscriptionRecord,
  context: unknown,
): Promise<Purchase | null> {
  if (!plan.pendingPlanId || plan.provider !== 'stripe' || !event.isRenewal) {
    return null;
  }

  const order = await getPaymentsStore(context).findScheduledDowngrade(plan.userId);

  return order && order.priceCents === event.priceCents
    ? { ...purchaseOfOrder(order), kind: 'renewal', startsLowerPlan: true }
    : null;
}

/** A month of a plan we know, at the price and credits this user agreed to. */
async function identifyPlanMonth(
  event: ConfirmedPayment,
  plan: SubscriptionRecord,
  context: unknown,
): Promise<Purchase> {
  const purchase: Purchase = {
    userId: plan.userId,
    kind: 'renewal',
    isPlan: true,
    itemId: plan.planId,
    priceCents: plan.priceCents,
    credits: plan.creditsPerMonth,
    orderId: null,
    startsLowerPlan: false,
  };

  if (plan.status !== 'scheduled') {
    return purchase;
  }

  const namedOrder = await findOrder(event, context);
  const order = namedOrder ?? (await getPaymentsStore(context).findScheduledDowngrade(plan.userId));
  const isOrderOfPlan = order?.provider === plan.provider && order.itemId === plan.planId;

  return { ...purchase, kind: 'downgrade', orderId: isOrderOfPlan ? order.id : null };
}

function describePayment(event: ConfirmedPayment, purchase: Purchase | null): NewPayment {
  return {
    userId: purchase?.userId ?? event.userId,
    provider: event.provider,
    paymentRef: event.paymentRef,
    providerPaymentId: event.providerPaymentId,
    orderId: purchase?.orderId ?? null,
    providerSubscriptionId: event.providerSubscriptionId,
    kind: purchase?.kind ?? 'unknown',
    itemId: purchase?.itemId ?? event.itemId,
    credits: purchase?.credits ?? 0,
    paidCents: event.paidCents,
    currency: event.currency,
    billingCountry: event.billingCountry,
    isTest: event.isTest,
    status: 'received',
    reviewReason: null,
    receiptUrl: event.receiptUrl,
  };
}

/**
 * The purchase this payment was saved with. It matters when an earlier run stopped halfway: by then the order
 * may no longer be open and the plan is no longer new, so looking again could find something else.
 */
async function recallPurchase(
  payment: PaymentRecord,
  found: Purchase | null,
  event: ConfirmedPayment,
  plan: SubscriptionRecord | null,
  context: unknown,
): Promise<Purchase | null> {
  const isSameOrder = !payment.orderId || payment.orderId === found?.orderId;
  const purchase = isSameOrder ? found : await identifyPurchase({ ...event, orderId: payment.orderId }, plan, context);

  if (!purchase || payment.kind === 'unknown') {
    return purchase;
  }

  return { ...purchase, kind: payment.kind, orderId: payment.orderId };
}

/** Why a payment must wait for staff, or `null` when everything adds up. The order of the checks is the order staff need. */
async function findReviewReason(
  event: ConfirmedPayment,
  purchase: Purchase | null,
  context: unknown,
): Promise<ReviewReason | null> {
  if (event.hasUnexpectedItems) {
    return 'item_mismatch';
  }

  if (!purchase) {
    return 'unknown_order';
  }

  if (event.isTest !== isTestProvider(event.provider, context)) {
    return 'mode_mismatch';
  }

  if (!isSamePurchase(event, purchase)) {
    return 'item_mismatch';
  }

  if (event.currency !== 'USD' || event.priceCents !== purchase.priceCents) {
    return 'amount_mismatch';
  }

  return (await findAccount(purchase.userId, context)) ? null : 'account_missing';
}

function isTestProvider(provider: PaymentProviderId, context: unknown): boolean {
  return describeProviders(context).some((settings) => settings.provider === provider && settings.state === 'test');
}

/** Whether what the message names is what we have. A `null` there only means that it does not say. */
function isSamePurchase(event: ConfirmedPayment, purchase: Purchase): boolean {
  const isSameUser = event.userId === null || event.userId === purchase.userId;
  const isSameItem = event.itemId === null || event.itemId === purchase.itemId;
  const isPaidAsPlan = event.providerSubscriptionId !== null;

  return isSameUser && isSameItem && isPaidAsPlan === purchase.isPlan;
}

/** Keep a payment for staff. It adds no credits, and a repeat of the message changes nothing. */
async function holdForReview(
  payment: PaymentRecord,
  purchase: Purchase | null,
  plan: SubscriptionRecord | null,
  reviewReason: ReviewReason,
  context: unknown,
): Promise<void> {
  const store = getPaymentsStore(context);
  const latest = await store.getPayment(payment.id);

  // The same message may have been handled by another request while this one was looking.
  if (latest?.status !== 'received') {
    return;
  }

  // Before the mark, so a run that stops in between cancels it when the message comes again.
  if (reviewReason === 'account_missing' && purchase && payment.providerSubscriptionId) {
    await cancelPlanWithoutAccount(payment.provider, payment.providerSubscriptionId, purchase.userId, plan, context);
  }

  alertStaff(
    `${PROVIDER_NAMES[payment.provider]} payment ${payment.paymentRef} was not credited (${reviewReason}). Look at it in Admin.`,
    'warning',
    payment.userId,
    context,
  );
  await store.updatePayment(payment.id, { status: 'needs_review', reviewReason });
}

/** Nobody is left who could stop this plan. A failure is told to staff and never sent back to the company. */
async function cancelPlanWithoutAccount(
  provider: PaymentProviderId,
  providerSubscriptionId: string,
  userId: string,
  plan: SubscriptionRecord | null,
  context: unknown,
): Promise<void> {
  if (plan) {
    await getPaymentsStore(context).updateSubscription(plan.id, { stopRequestedAt: new Date().toISOString() });
    await stopPlan(plan, context);

    return;
  }

  try {
    await getPaymentGateway(provider, context).cancelNow({ providerSubscriptionId, userId });
  } catch (error) {
    alertStaff(
      `The plan ${providerSubscriptionId} of a deleted account still charges at ${PROVIDER_NAMES[provider]} and ` +
        `could not be cancelled: ${(error as Error).message}`,
      'critical',
      userId,
      context,
    );
  }
}

/* ------------------------------------------------------------------- paid plans */

/** The status of a plan that was just paid for. Only a cancelled plan is not brought to life by a payment. */
function statusAfterPayment(known: SubscriptionRecord | null, reported: SubscriptionStatus | null): SubscriptionStatus {
  if (known?.status === 'canceled') {
    return 'canceled';
  }

  // "Incomplete" is how a plan waits for exactly this payment.
  return reported === null || reported === 'incomplete' ? 'active' : reported;
}

/** The later of two dates: a month that was paid late must not shorten a plan. */
function laterDate(first: string | null, second: string | null): string | null {
  if (!first || !second) {
    return first ?? second;
  }

  return Date.parse(first) > Date.parse(second) ? first : second;
}

function describePaidPlan(
  purchase: Purchase,
  facts: PaidPlanFacts,
  known: SubscriptionRecord | null,
): SubscriptionFields {
  return {
    userId: purchase.userId,
    provider: facts.provider,
    providerSubscriptionId: facts.providerSubscriptionId!,
    providerCustomerId: facts.providerCustomerId ?? known?.providerCustomerId ?? null,
    planId: purchase.itemId,
    priceCents: purchase.priceCents,
    creditsPerMonth: purchase.credits,
    pendingPlanId: purchase.startsLowerPlan ? null : (known?.pendingPlanId ?? null),
    status: statusAfterPayment(known, facts.subscriptionStatus),
    currentPeriodEnd: laterDate(facts.currentPeriodEnd, known?.currentPeriodEnd ?? null),
    cancelAtPeriodEnd: known?.cancelAtPeriodEnd ?? false,
    billingCountry: facts.billingCountry ?? known?.billingCountry ?? null,
    checkedAt: new Date().toISOString(),
  };
}

/** Make a paid plan the one that counts. A plan that was cancelled or replaced never becomes it again. */
async function makePaidPlanCurrent(
  plan: SubscriptionRecord,
  purchase: Purchase,
  reportedStatus: SubscriptionStatus | null,
  context: unknown,
): Promise<void> {
  const store = getPaymentsStore(context);

  if (plan.status === 'canceled' || plan.stopRequestedAt) {
    // It charged, so unless the company says that it is cancelled, it has to be cancelled again.
    if (!plan.stopRequestedAt && reportedStatus !== 'canceled') {
      await store.updateSubscription(plan.id, { stopRequestedAt: new Date().toISOString() });
    }

    const whatHappened = plan.isCurrent ? 'cancelled' : 'replaced';

    alertStaff(
      `A plan that was ${whatHappened} charged once more. Look at a refund. (${plan.providerSubscriptionId})`,
      'warning',
      plan.userId,
      context,
    );

    return;
  }

  if (plan.isCurrent) {
    return;
  }

  await alertAboutSecondPlan(purchase, context);
  await store.makeCurrent(plan.id);
}

/** Two plans paid in two tabs: the newest stays, and the user paid for both. */
async function alertAboutSecondPlan(purchase: Purchase, context: unknown): Promise<void> {
  const store = getPaymentsStore(context);
  const replaced = await store.getCurrentSubscription(purchase.userId);

  if (!replaced || !isActiveSubscriptionStatus(replaced.status)) {
    return;
  }

  const order = purchase.orderId ? await store.getOrder(purchase.orderId) : null;
  const isPlannedChange =
    order !== null && order.kind !== 'plan' && Date.parse(replaced.createdAt) <= Date.parse(order.createdAt);

  if (!isPlannedChange) {
    alertStaff(
      `This user paid for a second monthly plan. The newest one stays, the other is stopped. Look at a refund. (${replaced.providerSubscriptionId})`,
      'warning',
      purchase.userId,
      context,
    );
  }
}

/* --------------------------------------------------------------------- credits */

function nameItem(purchase: Purchase): string {
  const list: ReadonlyArray<Pick<CreditPack, 'id' | 'name'>> = purchase.isPlan ? SUBSCRIPTION_PLANS : CREDIT_PACKS;
  const name = list.find(({ id }) => id === purchase.itemId)?.name ?? purchase.itemId;

  return `${name} ${purchase.isPlan ? 'plan' : 'pack'}`;
}

/** Write the one ledger row of a payment. The payment's reference is unique there, so a second try adds nothing. */
async function addPurchasedCredits(payment: PaymentRecord, purchase: Purchase, context: unknown): Promise<void> {
  try {
    await getLedger(context).append({
      userId: purchase.userId,
      delta: purchase.credits,
      reason: 'purchase',
      paymentProvider: payment.provider,
      paymentRef: payment.paymentRef,
      note: nameItem(purchase),
      batchSource: purchase.isPlan ? 'plan' : 'pack',
      billingCountry: payment.billingCountry,
    });
  } catch (error) {
    if (!(error instanceof DuplicatePaymentError)) {
      throw error;
    }
  }
}

/** The order first and the payment last: a payment that is not `credited` yet is worked on again. */
async function markCredited(payment: PaymentRecord, purchase: Purchase, context: unknown): Promise<PaymentRecord> {
  const store = getPaymentsStore(context);
  const { userId, kind, itemId, credits, orderId } = purchase;

  if (orderId) {
    await store.updateOrder(orderId, { status: 'paid' });
  }

  const credited = await store.updatePayment(payment.id, {
    status: 'credited',
    reviewReason: null,
    userId,
    kind,
    itemId,
    credits,
    orderId,
  });

  getMonitor(context).track(FUNNEL_EVENTS.PURCHASE_COMPLETED, {
    userId,
    provider: payment.provider,
    kind,
    itemId,
    credits,
    paidCents: payment.paidCents,
  });

  return credited;
}

/** What follows a credited payment. It runs on every repeat too, so a step that failed is done then. */
async function finishPayment(payment: PaymentRecord, context: unknown): Promise<void> {
  await applyReversalsOf(payment, context);

  if (payment.providerSubscriptionId && payment.userId) {
    await stopReplacedPlans(payment.userId, context);
  }
}

/* ------------------------------------------------------------------- reversals */

/** The reversal is saved before its payment is looked for, so whichever of the two comes last finds the other. */
async function applyReversal(reversal: PaymentReversal, context: unknown): Promise<void> {
  const store = getPaymentsStore(context);

  await store.saveReversal(reversal);

  const payment = await store.findPaymentByProviderId(reversal.provider, reversal.providerPaymentId);

  if (payment?.status === 'credited') {
    await applyReversalsOf(payment, context);
  }
}

/** Cents given back in all, never more than was paid. */
function sumRefundedCents(reversals: PaymentReversal[], paidCents: number): number {
  if (reversals.some(({ amountCents }) => amountCents === null)) {
    return paidCents;
  }

  const total = reversals.reduce((sum, { amountCents }) => sum + (amountCents ?? 0), 0);

  return Math.min(paidCents, total);
}

/** Take back the share of a payment's credits that was refunded. It works with totals, so a repeat takes nothing. */
async function applyReversalsOf(payment: PaymentRecord, context: unknown): Promise<void> {
  if (!payment.userId || !payment.providerPaymentId) {
    return;
  }

  const store = getPaymentsStore(context);
  const reversals = await store.listReversals(payment.provider, payment.providerPaymentId);
  const refundedCents = sumRefundedCents(reversals, payment.paidCents);

  // The amount is saved after the credits were taken, so an amount we already have is done.
  if (refundedCents <= payment.refundedCents) {
    return;
  }

  await getLedger(context).takeBackPayment({
    userId: payment.userId,
    paymentRef: payment.paymentRef,
    targetCredits: Math.floor((payment.credits * refundedCents) / payment.paidCents),
  });
  await store.updatePayment(payment.id, { refundedCents });
}

/* --------------------------------------------------------------- plan messages */

async function applySubscriptionChange(event: SubscriptionChange, context: unknown): Promise<void> {
  const known = await getPaymentsStore(context).getSubscription(event.provider, event.providerSubscriptionId);
  const order = await findOrder({ ...event, itemId: event.planId }, context);
  const downgrade = order?.kind === 'downgrade' ? order : null;
  const plan = known
    ? await updateKnownPlan(known, event, context)
    : await saveScheduledPlan(event, downgrade, context);

  if (downgrade && plan?.status === 'scheduled' && !plan.stopRequestedAt) {
    await finishDowngrade(plan, downgrade, context);
  }
}

/**
 * Update a plan we know from a message about it. An Xsolla message can be older than our record, so only the plan
 * as Xsolla has it now counts. Stripe's was already read again by its gateway, and a cancelled plan is final.
 *
 * @throws Error when Xsolla does not answer, so that the message comes again.
 */
async function updateKnownPlan(
  known: SubscriptionRecord,
  event: SubscriptionChange,
  context: unknown,
): Promise<SubscriptionRecord> {
  const isFinal = known.status === 'canceled' || event.status === 'canceled';

  if (known.provider === 'stripe' || isFinal) {
    return updatePlanRecord(known, event, context);
  }

  const present = await getPaymentGateway(known.provider, context).readSubscription(known);

  // A plan Xsolla cannot find is left to the sweep: a message that may be old is no reason to end it for good.
  return present ? updatePlanRecord(known, present, context) : known;
}

/**
 * Save the lower plan a buyer just confirmed at Xsolla. It is free until the paid month ends. Any other plan we
 * do not know is ignored, because its payment creates the record.
 */
async function saveScheduledPlan(
  event: SubscriptionChange,
  downgrade: PaymentOrder | null,
  context: unknown,
): Promise<SubscriptionRecord | null> {
  if (!downgrade || event.status === 'canceled') {
    return null;
  }

  return getPaymentsStore(context).saveSubscription({
    userId: downgrade.userId,
    provider: event.provider,
    providerSubscriptionId: event.providerSubscriptionId,
    providerCustomerId: event.providerCustomerId,
    planId: downgrade.itemId,
    priceCents: downgrade.priceCents,
    creditsPerMonth: downgrade.credits,
    pendingPlanId: null,
    status: 'scheduled',
    currentPeriodEnd: event.currentPeriodEnd,
    cancelAtPeriodEnd: event.cancelAtPeriodEnd,
    billingCountry: null,
    checkedAt: new Date().toISOString(),
  });
}

/**
 * The lower plan waits at the company, so the current one must not renew. The order is marked last: while it is
 * open, a message that comes again does all of this again.
 */
async function finishDowngrade(plan: SubscriptionRecord, order: PaymentOrder, context: unknown): Promise<void> {
  if (order.status === 'scheduled' || order.status === 'paid') {
    return;
  }

  const store = getPaymentsStore(context);
  const plans = await store.listSubscriptions(plan.userId);
  const current = plans.find(({ isCurrent, status }) => isCurrent && status !== 'canceled');

  for (const other of plans.filter(({ id, status }) => id !== plan.id && status === 'scheduled')) {
    await store.updateSubscription(other.id, { stopRequestedAt: other.stopRequestedAt ?? new Date().toISOString() });
  }

  if (current) {
    await getPaymentGateway(current.provider, context).setRenewal(current, false);
    await store.updateSubscription(current.id, { pendingPlanId: plan.planId, cancelAtPeriodEnd: true });
  }

  await store.updateOrder(order.id, { status: 'scheduled' });
  await stopReplacedPlans(plan.userId, context);
}

/**
 * The status a plan has after its company reported one.
 *
 * A record exists only because a payment came or a lower plan was planned. So `incomplete`, the company's word
 * for a first payment it has not counted yet, is old news and changes nothing.
 */
function statusAfterReport(
  saved: SubscriptionRecord['status'],
  reported: SubscriptionRecord['status'],
): SubscriptionRecord['status'] {
  if (reported === 'canceled') {
    return 'canceled';
  }

  return saved === 'scheduled' || reported === 'incomplete' ? saved : reported;
}

/**
 * Bring a plan record up to date with what its company says.
 *
 * A cancelled plan stays cancelled, whatever arrives later. A lower plan that waits for the paid month to end
 * stays `scheduled` until its first payment. The end of the paid month never moves back.
 */
export async function updatePlanRecord(
  plan: SubscriptionRecord,
  change: Pick<SubscriptionChange, 'status' | 'currentPeriodEnd' | 'cancelAtPeriodEnd'>,
  context?: unknown,
): Promise<SubscriptionRecord> {
  if (plan.status === 'canceled') {
    return plan;
  }

  const isCanceled = change.status === 'canceled';
  const update: SubscriptionUpdate = {
    status: statusAfterReport(plan.status, change.status),
    currentPeriodEnd: laterDate(change.currentPeriodEnd, plan.currentPeriodEnd),
    cancelAtPeriodEnd: change.cancelAtPeriodEnd,
    checkedAt: new Date().toISOString(),
    ...(isCanceled ? { pendingPlanId: null, stopRequestedAt: null } : {}),
  };

  await getPaymentsStore(context).updateSubscription(plan.id, update);

  return { ...plan, ...update };
}

/** Mark a plan as cancelled, after its company confirmed that. */
export async function markPlanCanceled(plan: SubscriptionRecord, context?: unknown): Promise<void> {
  await getPaymentsStore(context).updateSubscription(plan.id, {
    status: 'canceled',
    pendingPlanId: null,
    stopRequestedAt: null,
  });
}

/**
 * Cancel one plan that must stop at its company. A failure alerts staff and leaves the mark, so the next sweep
 * tries again. Never throws.
 *
 * @returns Whether the company confirmed it and our record says so.
 */
export async function stopPlan(plan: SubscriptionRecord, context?: unknown): Promise<boolean> {
  try {
    await getPaymentGateway(plan.provider, context).cancelNow(plan);
    await markPlanCanceled(plan, context);

    return true;
  } catch (error) {
    alertStaff(
      `The plan ${plan.providerSubscriptionId} at ${PROVIDER_NAMES[plan.provider]} must stop and could not be ` +
        `cancelled. The sweep tries again: ${(error as Error).message}`,
      'critical',
      plan.userId,
      context,
    );

    return false;
  }
}

/** Cancel every plan of this user that was replaced. A failure alerts and is left to the sweep. Never throws. */
export async function stopReplacedPlans(
  userId: string,
  context?: unknown,
): Promise<{ stopped: number; failed: number }> {
  const outcome = { stopped: 0, failed: 0 };

  try {
    const plans = await getPaymentsStore(context).listSubscriptions(userId);

    for (const plan of plans.filter(({ stopRequestedAt }) => stopRequestedAt !== null)) {
      const isStopped = await stopPlan(plan, context);
      outcome[isStopped ? 'stopped' : 'failed'] += 1;
    }
  } catch (error) {
    logger.error(`Could not look for replaced plans of ${userId}: ${(error as Error).message}`);
    alertStaff('Replaced plans of a user could not be read. The sweep tries again.', 'critical', userId, context);
    outcome.failed += 1;
  }

  return outcome;
}

/* ----------------------------------------------------------------------- staff */

async function readPaymentForStaff(paymentId: string, context: unknown): Promise<PaymentRecord> {
  const payment = await getPaymentsStore(context).getPayment(paymentId);

  if (!payment) {
    throw new PurchaseRefusedError('We do not have this payment.', 404);
  }

  return payment;
}

function isWaitingForStaff(payment: PaymentRecord): boolean {
  return payment.status === 'needs_review' || payment.status === 'received';
}

/** The ledger row a payment already has. A run that stopped after it left the payment `received`. */
async function findPurchaseRow(
  userId: string | null,
  paymentRef: string,
  context: unknown,
): Promise<LedgerEntry | null> {
  const rows = userId ? await getLedger(context).list(userId, SEARCH_LIMIT) : [];

  return rows.find((row) => row.reason === 'purchase' && row.paymentRef === paymentRef) ?? null;
}

/** The price and credits of an item: those of the order, else of the plan the user has, else of our list. */
function findReviewedTerms(
  { kind, itemId }: ReviewedPayment['item'],
  known: SubscriptionRecord | null,
  order: PaymentOrder | null,
): Pick<Purchase, 'priceCents' | 'credits'> {
  // First, because an apply that stopped halfway may have saved the plan with today's price.
  if (order) {
    return { priceCents: order.priceCents, credits: order.credits };
  }

  if (known?.planId === itemId) {
    return { priceCents: known.priceCents, credits: known.creditsPerMonth };
  }

  const plan = kind === 'plan' ? getSubscriptionPlan(itemId) : undefined;
  const pack = kind === 'pack' ? getCreditPack(itemId) : undefined;
  const credits = plan?.creditsPerMonth ?? pack?.credits;
  const priceCents = plan?.priceCents ?? pack?.priceCents;

  if (credits === undefined || priceCents === undefined) {
    throw new PurchaseRefusedError('That is no longer for sale.', 404);
  }

  return { priceCents, credits };
}

/** What staff say was bought. `known` is our record of the plan this payment is for. */
async function identifyReviewedPurchase(
  payment: PaymentRecord,
  { userId, item }: Omit<ReviewedPayment, 'paymentId'>,
  known: SubscriptionRecord | null,
  context: unknown,
): Promise<Purchase> {
  const namedOrder = payment.orderId ? await getPaymentsStore(context).getOrder(payment.orderId) : null;
  const order = namedOrder?.userId === userId && namedOrder.itemId === item.itemId ? namedOrder : null;

  return {
    userId,
    kind: payment.kind === 'unknown' ? item.kind : payment.kind,
    isPlan: item.kind === 'plan',
    itemId: item.itemId,
    ...findReviewedTerms(item, known, order),
    orderId: order?.id ?? null,
    startsLowerPlan: false,
  };
}

/** Whether a plan gave credits for any month. A record without one can be what a run left that stopped halfway. */
async function hasCreditedMonth(plan: SubscriptionRecord, context: unknown): Promise<boolean> {
  const payments = await getPaymentsStore(context).listPayments(plan.userId, SEARCH_LIMIT);

  for (const payment of payments.filter((other) => other.providerSubscriptionId === plan.providerSubscriptionId)) {
    if (payment.status === 'credited' || (await findPurchaseRow(plan.userId, payment.paymentRef, context))) {
      return true;
    }
  }

  return false;
}

/**
 * Whether staff can still decide whose plan this is. Not once it counted for its user: it gave credits, it is
 * their current plan, or it is the lower plan they chose for next month.
 */
async function isPlanUndecided(plan: SubscriptionRecord, context: unknown): Promise<boolean> {
  return !plan.isCurrent && plan.status !== 'scheduled' && !(await hasCreditedMonth(plan, context));
}

/** Our record of the plan a payment is for, when the chosen user can have it. */
async function readReviewedPlan(
  payment: PaymentRecord,
  { userId, item }: Omit<ReviewedPayment, 'paymentId'>,
  context: unknown,
): Promise<SubscriptionRecord | null> {
  if (item.kind !== 'plan' || !payment.providerSubscriptionId) {
    return null;
  }

  const known = await getPaymentsStore(context).getSubscription(payment.provider, payment.providerSubscriptionId);

  if (known && known.userId !== userId && !(await isPlanUndecided(known, context))) {
    throw new PurchaseRefusedError('This plan belongs to another account.', 409);
  }

  return known;
}

/** A plan we have no record of yet, in the shape a gateway is asked with. */
function asUnsavedPlan(fields: SubscriptionFields): SubscriptionRecord {
  const { checkedAt } = fields;

  return { ...fields, id: '', isCurrent: false, stopRequestedAt: null, createdAt: checkedAt, updatedAt: checkedAt };
}

/** Save the plan staff chose, in the state its company has it now. It is not the user's current plan yet. */
async function saveReviewedPlan(
  payment: PaymentRecord,
  purchase: Purchase,
  known: SubscriptionRecord | null,
  context: unknown,
): Promise<ReviewedPlan> {
  const facts: PaidPlanFacts = {
    provider: payment.provider,
    providerSubscriptionId: payment.providerSubscriptionId,
    providerCustomerId: null,
    currentPeriodEnd: null,
    billingCountry: payment.billingCountry,
    subscriptionStatus: null,
  };
  const isLowerPlan = known?.pendingPlanId === purchase.itemId;
  const fields = describePaidPlan({ ...purchase, startsLowerPlan: isLowerPlan }, facts, known);

  /*
   * Days may have passed. A plan that was cancelled meanwhile must not replace the one the user has now. The
   * company is asked before anything is saved, so when it does not answer, nothing has happened.
   */
  const change = await getPaymentGateway(payment.provider, context).readSubscription(known ?? asUnsavedPlan(fields));
  const saved = await getPaymentsStore(context).saveSubscription(fields);
  const plan = change ? await updatePlanRecord(saved, change, context) : saved;

  return { plan, reportedStatus: change?.status ?? null };
}

/**
 * Credit a payment that waits for staff, with the user and the item they chose.
 *
 * @throws PurchaseRefusedError when it was already handled, or the user or item does not exist.
 */
export async function creditReviewedPayment(input: ReviewedPayment, context?: unknown): Promise<PaymentRecord> {
  const store = getPaymentsStore(context);
  const payment = await readPaymentForStaff(input.paymentId, context);

  if (!isWaitingForStaff(payment)) {
    throw new PurchaseRefusedError(ALREADY_HANDLED, 409);
  }

  if (!(await findAccount(input.userId, context))) {
    throw new PurchaseRefusedError('There is no account with this user id.', 404);
  }

  const known = await readReviewedPlan(payment, input, context);
  const purchase = await identifyReviewedPurchase(payment, input, known, context);

  await refuseOtherCredits(payment, purchase, context);

  const isPlanPayment = purchase.isPlan && payment.providerSubscriptionId !== null;
  const reviewed = isPlanPayment ? await saveReviewedPlan(payment, purchase, known, context) : null;

  // Before the credits, so that trying again after a failure finds whose they are.
  await store.updatePayment(payment.id, {
    userId: purchase.userId,
    itemId: purchase.itemId,
    credits: purchase.credits,
  });
  await addPurchasedCredits(payment, purchase, context);

  // After the credits: until then staff can still choose another user, whose plans must not have changed.
  if (reviewed) {
    await makePaidPlanCurrent(reviewed.plan, purchase, reviewed.reportedStatus, context);
  }

  /*
   * A credited payment cannot be applied a second time, so its refunds are taken back before it is marked. No
   * company sends this again when something fails. They are looked for once more after the mark, for a refund
   * that came in between.
   */
  await applyReversalsOf({ ...payment, userId: purchase.userId, credits: purchase.credits }, context);
  await finishPayment(await markCredited(payment, purchase, context), context);

  return readPaymentForStaff(payment.id, context);
}

/** When an earlier run already added this payment's credits, staff may only finish it as it was. */
async function refuseOtherCredits(payment: PaymentRecord, purchase: Purchase, context: unknown): Promise<void> {
  const row = await findPurchaseRow(payment.userId, payment.paymentRef, context);

  if (row && (row.userId !== purchase.userId || row.delta !== purchase.credits)) {
    throw new PurchaseRefusedError(
      'The credits of this payment were already added. Choose the same user and item to finish it.',
      409,
    );
  }
}

/**
 * Close a payment without credits, or note that a missing billing country was seen.
 *
 * A plan payment also cancels its plan, unless that plan already counted for a user. When the company does not confirm that, the
 * payment stays as it is.
 *
 * @throws PurchaseRefusedError when it was already handled.
 */
export async function dismissPayment(paymentId: string, context?: unknown): Promise<PaymentRecord> {
  const store = getPaymentsStore(context);
  const payment = await readPaymentForStaff(paymentId, context);

  if (payment.status === 'credited' && payment.billingCountry === null && !payment.isCountryChecked) {
    return store.updatePayment(payment.id, { isCountryChecked: true });
  }

  if (!isWaitingForStaff(payment)) {
    throw new PurchaseRefusedError(ALREADY_HANDLED, 409);
  }

  if (await findPurchaseRow(payment.userId, payment.paymentRef, context)) {
    throw new PurchaseRefusedError('The credits of this payment were already added. Apply it to finish it.', 409);
  }

  await cancelUndecidedPlan(payment, context);

  return store.updatePayment(payment.id, { status: 'dismissed' });
}

/** Cancel the plan of a dismissed payment at its company. One that counted for a user goes on. */
async function cancelUndecidedPlan(payment: PaymentRecord, context: unknown): Promise<void> {
  const { provider, providerSubscriptionId, userId } = payment;

  if (!providerSubscriptionId) {
    return;
  }

  const known = await getPaymentsStore(context).getSubscription(provider, providerSubscriptionId);

  if (known && (await isPlanUndecided(known, context))) {
    await getPaymentGateway(provider, context).cancelNow(known);
    await markPlanCanceled(known, context);
  }

  if (!known && userId) {
    await getPaymentGateway(provider, context).cancelNow({ providerSubscriptionId, userId });
  }
}
