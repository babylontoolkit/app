/**
 * What Xsolla's payment messages and plan answers mean (SPEC §4.6). Pure: no settings, no network, no store.
 *
 * Xsolla names the same thing differently per message type, and leaves fields out on older accounts. So every
 * field is read as "unknown" and a missing or wrong one becomes `null`, never an exception.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { normalizeBillingCountry } from '~/lib/.server/billing/credit-age';
import type {
  CompanySubscription,
  ConfirmedPayment,
  PaymentEvent,
  PaymentReversal,
  SubscriptionChange,
  SubscriptionStatus,
} from './types';

const SIGNATURE_PREFIX = 'Signature ';
const PACK_SKU_PREFIX = 'credits_';
const CENTS_PER_DOLLAR = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A price no item of ours has, so the payment waits for staff. */
const UNREADABLE_PRICE_CENTS = -1;

/** The value of `transaction.dry_run` in a test payment. */
const DRY_RUN = 1;

interface XsollaTransaction {
  id?: unknown;
  external_id?: unknown;
  dry_run?: unknown;
}

interface XsollaUser {
  id?: unknown;
  external_id?: unknown;
  country?: unknown;
}

/** The fields we read from a message. Every value is `unknown`, because nothing about it is checked yet. */
interface XsollaMessage {
  notification_type?: unknown;
  user?: XsollaUser;
  transaction?: XsollaTransaction;
  billing?: { transaction?: XsollaTransaction };
  purchase?: {
    subscription?: {
      subscription_id?: unknown;
      plan_id?: unknown;
      amount?: unknown;
      currency?: unknown;
      date_next_charge?: unknown;
    };
    total?: { amount?: unknown };
  };
  order?: {
    id?: unknown;
    external_id?: unknown;
    invoice_id?: unknown;
    mode?: unknown;
    amount?: unknown;
    currency?: unknown;
  };
  items?: unknown;
  subscription?: {
    subscription_id?: unknown;
    plan_id?: unknown;
    date_next_charge?: unknown;
    date_end?: unknown;
    trial?: { value?: unknown };
  };
  refund_details?: { date?: unknown };
  dispute?: { status?: unknown };
  custom_parameters?: { orderId?: unknown };
}

/** The fields we read when we ask Xsolla for one plan. */
interface XsollaPlanAnswer {
  status?: unknown;
  date_next_charge?: unknown;
  date_end?: unknown;
  user?: XsollaUser;
  plan?: { external_id?: unknown };
}

/** The parts of a plan that the message types say differently. */
type PlanState = Pick<SubscriptionChange, 'status' | 'currentPeriodEnd' | 'cancelAtPeriodEnd'>;

/* ------------------------------------------------------------- reading one value */

/** A text or an id, where a number becomes text. `null` for anything else and for an empty text. */
export function readText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function readNumber(value: unknown): number | null {
  const text = readText(value);
  const parsed = text === null ? NaN : Number(text);

  return Number.isFinite(parsed) ? parsed : null;
}

/** Xsolla's amounts are dollars, as a number or a text. */
function readCents(amount: unknown): number | null {
  const dollars = readNumber(amount);

  return dollars === null ? null : Math.round(dollars * CENTS_PER_DOLLAR);
}

/** A date as ISO text in UTC, so both stores compare it correctly. */
function readDate(value: unknown): string | null {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;

  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/* ------------------------------------------------------------------ the signature */

/** Whether Xsolla signed exactly this text. The header is `Signature <sha1 hex of the body and the secret>`. */
export function isValidXsollaSignature(rawBody: string, authorization: string | null, secret: string): boolean {
  if (!secret || !authorization?.startsWith(SIGNATURE_PREFIX)) {
    return false;
  }

  const given = Buffer.from(authorization.slice(SIGNATURE_PREFIX.length));
  const expected = Buffer.from(
    createHash('sha1')
      .update(rawBody + secret)
      .digest('hex'),
  );

  return given.length === expected.length && timingSafeEqual(given, expected);
}

/* --------------------------------------------------------------------- payments */

/**
 * Both amounts of a payment. When the paid amount cannot be read, the price counts as unreadable too: staff
 * must look at it, because a later refund is worked out from what was paid.
 */
function readAmounts(price: unknown, paid: unknown): Pick<ConfirmedPayment, 'priceCents' | 'paidCents'> {
  const priceCents = readCents(price);
  const paidCents = readCents(paid);

  if (priceCents === null || paidCents === null) {
    return { priceCents: UNREADABLE_PRICE_CENTS, paidCents: paidCents ?? 0 };
  }

  return { priceCents, paidCents };
}

/**
 * The amounts of a plan payment. A trial starts with a payment of nothing. Its price counts as 0 as well,
 * whatever the plan costs, so that no credits are added for it.
 */
function readPlanAmounts(price: unknown, paid: unknown): Pick<ConfirmedPayment, 'priceCents' | 'paidCents'> {
  return readCents(paid) === 0 ? { priceCents: 0, paidCents: 0 } : readAmounts(price, paid);
}

/** A month of a plan: the first one or a renewal, which look the same at Xsolla. */
function readPlanPayment(message: XsollaMessage): PaymentEvent[] {
  const plan = message.purchase?.subscription;
  const transactionId = readText(message.transaction?.id);

  // Without a plan it is a pack, and `order_paid` credits those. Older accounts send both.
  if (!isObject(plan) || !transactionId) {
    return [];
  }

  return [
    {
      kind: 'payment',
      provider: 'xsolla',
      paymentRef: `xsolla:transaction:${transactionId}`,
      providerPaymentId: transactionId,
      orderId: readText(message.custom_parameters?.orderId) ?? readText(message.transaction?.external_id),
      providerSubscriptionId: readText(plan.subscription_id),
      providerCustomerId: null,
      userId: readText(message.user?.id),
      itemId: readText(plan.plan_id),
      hasUnexpectedItems: false,
      isRenewal: false,
      ...readPlanAmounts(plan.amount, message.purchase?.total?.amount),
      currency: readText(plan.currency) ?? '',
      billingCountry: normalizeBillingCountry(readText(message.user?.country)),
      currentPeriodEnd: readDate(plan.date_next_charge),
      subscriptionStatus: null,
      receiptUrl: null,
      isTest: readNumber(message.transaction?.dry_run) === DRY_RUN,
    },
  ];
}

/** Our pack id when the order holds exactly one pack, or `null` for anything else. */
function readPackId(items: unknown): string | null {
  if (!Array.isArray(items) || items.length !== 1) {
    return null;
  }

  const item = items[0] as { sku?: unknown; quantity?: unknown } | null;
  const sku = readText(item?.sku);

  if (!sku?.startsWith(PACK_SKU_PREFIX) || readNumber(item?.quantity) !== 1) {
    return null;
  }

  return sku.slice(PACK_SKU_PREFIX.length) || null;
}

/** The transaction that paid an order. Older accounts only name it as the order's invoice. */
function readOrderTransactionId(message: XsollaMessage): string | null {
  return (
    readText(message.billing?.transaction?.id) ??
    readText(message.transaction?.id) ??
    readText(message.order?.invoice_id)
  );
}

/** A paid order of the shop, which is how packs are sold. */
function readPackPayment(message: XsollaMessage): PaymentEvent[] {
  const { order, user } = message;
  const billingTransaction = message.billing?.transaction;
  const companyOrderId = readText(order?.id);

  if (!companyOrderId) {
    return [];
  }

  const packId = readPackId(message.items);

  return [
    {
      kind: 'payment',
      provider: 'xsolla',
      paymentRef: `xsolla:order:${companyOrderId}`,
      providerPaymentId: readOrderTransactionId(message),
      orderId:
        readText(message.custom_parameters?.orderId) ??
        readText(billingTransaction?.external_id) ??
        readText(order?.external_id),
      providerSubscriptionId: null,
      providerCustomerId: null,
      userId: readText(user?.external_id) ?? readText(user?.id),
      itemId: packId,
      hasUnexpectedItems: packId === null,
      isRenewal: false,
      ...readAmounts(order?.amount, order?.amount),
      currency: readText(order?.currency) ?? '',
      billingCountry: normalizeBillingCountry(readText(user?.country)),
      currentPeriodEnd: null,
      subscriptionStatus: null,
      receiptUrl: null,
      isTest: order?.mode === 'sandbox' || readNumber(billingTransaction?.dry_run) === DRY_RUN,
    },
  ];
}

/* ------------------------------------------------------------------------ plans */

function readPlanChange(message: XsollaMessage, state: PlanState): PaymentEvent[] {
  const providerSubscriptionId = readText(message.subscription?.subscription_id);

  if (!providerSubscriptionId) {
    return [];
  }

  return [
    {
      kind: 'subscription',
      provider: 'xsolla',
      providerSubscriptionId,
      providerCustomerId: null,
      userId: readText(message.user?.id),
      orderId: readText(message.custom_parameters?.orderId),
      planId: readText(message.subscription?.plan_id),
      ...state,
    },
  ];
}

function readStartedPlan(message: XsollaMessage): PaymentEvent[] {
  const trialLength = readNumber(message.subscription?.trial?.value) ?? 0;

  return readPlanChange(message, {
    status: trialLength > 0 ? 'trialing' : 'active',
    currentPeriodEnd: readDate(message.subscription?.date_next_charge),
    cancelAtPeriodEnd: false,
  });
}

function readEndingPlan(message: XsollaMessage): PaymentEvent[] {
  return readPlanChange(message, {
    status: 'active',
    currentPeriodEnd: readDate(message.subscription?.date_next_charge),
    cancelAtPeriodEnd: true,
  });
}

function readCancelledPlan(message: XsollaMessage): PaymentEvent[] {
  return readPlanChange(message, {
    status: 'canceled',
    currentPeriodEnd: readDate(message.subscription?.date_end),
    cancelAtPeriodEnd: false,
  });
}

/* -------------------------------------------------------------------- reversals */

function describeReversal(
  message: XsollaMessage,
  reversal: Pick<PaymentReversal, 'id' | 'providerPaymentId' | 'amountCents' | 'cause'>,
): PaymentEvent[] {
  const createdAt = readDate(message.refund_details?.date) ?? new Date().toISOString();

  return [{ kind: 'reversal', reversal: { provider: 'xsolla', createdAt, ...reversal } }];
}

/** All of the money went back. A refund, a cancelled order and a lost dispute of one payment share one id. */
function readFullReversal(message: XsollaMessage, cause: PaymentReversal['cause']): PaymentEvent[] {
  const transactionId = readOrderTransactionId(message);

  if (!transactionId) {
    return [];
  }

  return describeReversal(message, {
    id: `xsolla:refund:${transactionId}`,
    providerPaymentId: transactionId,
    amountCents: null,
    cause,
  });
}

function readPartialRefund(message: XsollaMessage): PaymentEvent[] {
  const transactionId = readOrderTransactionId(message);
  const amount = message.purchase?.total?.amount;
  const amountCents = readCents(amount);

  // Without an amount there is nothing to take back: `null` would mean all of it.
  if (!transactionId || amountCents === null) {
    return [];
  }

  const refundDate = readText(message.refund_details?.date) ?? '';

  return describeReversal(message, {
    id: `xsolla:partial:${transactionId}:${refundDate}:${readText(amount)}`,
    providerPaymentId: transactionId,
    amountCents,
    cause: 'refund',
  });
}

function isLostDispute(message: XsollaMessage): boolean {
  const status = message.dispute?.status;

  return status === 'lost' || status === 'accepted';
}

function readDispute(message: XsollaMessage): PaymentEvent[] {
  return isLostDispute(message) ? readFullReversal(message, 'dispute') : [];
}

/* ----------------------------------------------------------------- whole messages */

function readUserCheck(message: XsollaMessage): PaymentEvent[] {
  // A question without a user is still a question. The empty id is no user of ours, so the answer is no.
  return [{ kind: 'validate_user', userId: readText(message.user?.id) ?? '' }];
}

/** What happened, from a message whose signature was checked. A message we do not use gives an empty list. */
export function readXsollaMessage(body: unknown): PaymentEvent[] {
  if (!isObject(body)) {
    return [];
  }

  const message: XsollaMessage = body;

  switch (message.notification_type) {
    case 'user_validation':
      return readUserCheck(message);
    case 'payment':
      return readPlanPayment(message);
    case 'order_paid':
      return readPackPayment(message);
    case 'create_subscription':
    case 'update_subscription':
      return readStartedPlan(message);
    case 'non_renewal_subscription':
      return readEndingPlan(message);
    case 'cancel_subscription':
      return readCancelledPlan(message);
    case 'refund':
    case 'order_canceled':
      return readFullReversal(message, 'refund');
    case 'partial_refund':
      return readPartialRefund(message);
    case 'dispute':
      return readDispute(message);
    default:
      return [];
  }
}

/** What each type of message about money must name. Without it nobody can tell whose money it is. */
const REQUIRED_BY_TYPE: ReadonlyMap<unknown, string> = new Map([
  ['order_paid', 'an order number'],
  ['payment', 'a transaction number'],
  ['refund', 'a transaction number'],
  ['order_canceled', 'a transaction number'],
  ['partial_refund', 'a transaction number and an amount'],
  ['dispute', 'a transaction number'],
]);

/** A pack's `payment` on an older account, which `order_paid` credits, or a dispute that took no money. */
function isWithoutEffect(message: XsollaMessage): boolean {
  const isPackPayment = message.notification_type === 'payment' && !isObject(message.purchase?.subscription);
  const isHarmlessDispute = message.notification_type === 'dispute' && !isLostDispute(message);

  return isPackPayment || isHarmlessDispute;
}

/**
 * Why a message about money cannot be matched with anything, in words for staff. `null` when it can be, or when
 * it changes nothing.
 */
export function describeUnmatchedMoney(body: unknown): string | null {
  if (!isObject(body) || readXsollaMessage(body).length > 0) {
    return null;
  }

  const message: XsollaMessage = body;
  const required = REQUIRED_BY_TYPE.get(message.notification_type);

  if (!required || isWithoutEffect(message)) {
    return null;
  }

  const orderId = readText(message.order?.id) ?? 'unknown';
  const transactionId = readOrderTransactionId(message) ?? 'unknown';

  return (
    `Xsolla sent a "${message.notification_type}" message without ${required}, so nothing was changed. ` +
    `Look for it at Xsolla. (order ${orderId}, transaction ${transactionId})`
  );
}

/** An active plan whose next charge is more than a day late was not paid. */
function readActiveStatus(nextCharge: string | null, now: number): SubscriptionStatus {
  return nextCharge !== null && now - Date.parse(nextCharge) > DAY_MS ? 'past_due' : 'active';
}

function readPlanStatus(status: unknown, nextCharge: string | null, now: number): SubscriptionStatus | null {
  switch (status) {
    case 'new':
      return 'incomplete';
    case 'active':
      return readActiveStatus(nextCharge, now);
    case 'non_renewing':
      return 'active';
    case 'freeze':
      return 'paused';
    case 'canceled':
      return 'canceled';
    default:
      return null;
  }
}

/** Xsolla's answer about one plan, or `null` when it is not an answer we understand. */
export function readXsollaPlan(
  body: unknown,
  subscription: CompanySubscription,
  now: number,
): SubscriptionChange | null {
  if (!isObject(body)) {
    return null;
  }

  const answer: XsollaPlanAnswer = body;
  const nextCharge = readDate(answer.date_next_charge);
  const status = readPlanStatus(answer.status, nextCharge, now);

  if (!status) {
    return null;
  }

  return {
    kind: 'subscription',
    provider: 'xsolla',
    providerSubscriptionId: subscription.providerSubscriptionId,
    providerCustomerId: null,
    userId: readText(answer.user?.id) ?? subscription.userId,
    orderId: null,
    planId: readText(answer.plan?.external_id),
    status,
    currentPeriodEnd: status === 'canceled' ? (readDate(answer.date_end) ?? nextCharge) : nextCharge,
    cancelAtPeriodEnd: answer.status === 'non_renewing',
  };
}
