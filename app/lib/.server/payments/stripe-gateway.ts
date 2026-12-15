/**
 * Stripe behind the `PaymentGateway` interface (SPEC §4.6).
 *
 * A payment message is only a signal: its body has the shape of the endpoint's own API version, so every
 * object is read again by id, in the version this SDK knows. Credits and prices never come from Stripe
 * metadata. It only names our order and our user, and our own records say what was bought.
 */
import type Stripe from 'stripe';
import { brand } from '~/config/brand';
import { getCreditPack, getSubscriptionPlan } from '~/lib/.server/billing/catalog';
import { describeCreditRules, readCreditAgeSettings } from '~/lib/.server/billing/credit-age';
import { getStripeClient } from '~/lib/.server/billing/stripe';
import { env, NotConfiguredError } from '~/lib/.server/env';
import { ALERT_SIGNALS, getMonitor } from '~/lib/.server/monitoring';
import { createScopedLogger } from '~/utils/logger';
import { getPaymentsStore } from './store';
import {
  InvalidPaymentSignatureError,
  PaymentProviderError,
  type CheckoutPage,
  type CheckoutRequest,
  type CompanySubscription,
  type ConfirmedPayment,
  type PaymentEvent,
  type PaymentGateway,
  type PaymentMessage,
  type PaymentOrder,
  type PaymentReversal,
  type SubscriptionChange,
  type SubscriptionRecord,
  type SubscriptionStatus,
} from './types';

const logger = createScopedLogger('stripe-gateway');

const STRIPE_FAILED_MESSAGE = 'Stripe could not be reached. Please try again.';
const RESOURCE_MISSING = 'resource_missing';
const MILLISECONDS_PER_SECOND = 1000;

/** The mark `createAssetCheckoutSession` puts on a store asset, which is not a purchase of credits. */
const ASSET_KIND = 'asset';

const SUBSCRIPTION_STATUSES: Readonly<Record<Stripe.Subscription.Status, SubscriptionStatus>> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  paused: 'paused',
  unpaid: 'unpaid',
  incomplete: 'incomplete',
  incomplete_expired: 'canceled',
  canceled: 'canceled',
};

/** What a user agreed to pay and get each month, from an order or a plan record. Never a newer list price. */
interface AgreedPlan {
  planId: string;
  priceCents: number;
  creditsPerMonth: number;
}

/** The id in a field that Stripe fills with an id or with the whole object. */
function readId(value: string | { id: string } | null | undefined): string | null {
  if (!value) {
    return null;
  }

  return typeof value === 'string' ? value : value.id;
}

/** A Stripe time, in seconds, as an ISO date. */
function toIsoDate(seconds: number): string {
  return new Date(seconds * MILLISECONDS_PER_SECOND).toISOString();
}

function isMissing(error: unknown): boolean {
  return (error as { code?: string }).code === RESOURCE_MISSING;
}

/**
 * Put the real reason in the log and give back an error that is safe to show.
 *
 * @param action - What we were doing, to complete "Stripe could not …".
 */
function toProviderError(action: string, error: unknown): PaymentProviderError {
  logger.error(`Stripe could not ${action}: ${(error as Error).message}`);

  return new PaymentProviderError(STRIPE_FAILED_MESSAGE);
}

/**
 * Wait for a call to Stripe.
 *
 * @throws PaymentProviderError for any failure.
 */
async function ask<Answer>(action: string, call: Promise<Answer>): Promise<Answer> {
  try {
    return await call;
  } catch (error) {
    throw toProviderError(action, error);
  }
}

/** Like `ask`, but `null` when Stripe does not know the object. */
async function askForExisting<Answer>(action: string, call: Promise<Answer>): Promise<Answer | null> {
  try {
    return await call;
  } catch (error) {
    if (isMissing(error)) {
      return null;
    }

    throw toProviderError(action, error);
  }
}

/** A plan's monthly price, created the first time it is needed. The key holds the amount, so a new price gets a new Price. */
async function findOrCreatePrice(stripe: Stripe, agreed: AgreedPlan): Promise<string> {
  const lookupKey = `codewrx_${agreed.planId}_${agreed.priceCents}`;
  const found = await ask('list prices', stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 }));

  if (found.data[0]) {
    return found.data[0].id;
  }

  const planName = getSubscriptionPlan(agreed.planId)?.name ?? agreed.planId;
  const created = await ask(
    'create a price',
    stripe.prices.create({
      currency: 'usd',
      unit_amount: agreed.priceCents,
      recurring: { interval: 'month' },
      lookup_key: lookupKey,

      // Without it Stripe refuses the key when an archived price, or a buyer in the same second, holds it.
      transfer_lookup_key: true,
      product_data: {
        name: `${brand.company} ${planName} — ${agreed.creditsPerMonth.toLocaleString('en-US')} credits a month`,
      },
    }),
  );

  return created.id;
}

function planOfOrder(order: PaymentOrder): AgreedPlan {
  return { planId: order.itemId, priceCents: order.priceCents, creditsPerMonth: order.credits };
}

async function buildLineItem(
  stripe: Stripe,
  order: PaymentOrder,
  packRule: string,
): Promise<Stripe.Checkout.SessionCreateParams.LineItem> {
  if (order.kind !== 'pack') {
    return { price: await findOrCreatePrice(stripe, planOfOrder(order)), quantity: 1 };
  }

  const packName = getCreditPack(order.itemId)?.name ?? order.itemId;

  return {
    quantity: 1,
    price_data: {
      currency: 'usd',
      unit_amount: order.priceCents,
      product_data: {
        name: `${packName}: ${order.credits.toLocaleString('en-US')} credits`,
        description: packRule,
      },
    },
  };
}

function createCustomer(stripe: Stripe, user: CheckoutRequest['user']): Promise<Stripe.Customer> {
  return ask('create a customer', stripe.customers.create({ email: user.email, metadata: { userId: user.id } }));
}

/** The saved customer with the account's present address, or `null` when there is none that still exists. */
async function refreshSavedCustomer(stripe: Stripe, customerId: string | null, email: string): Promise<string | null> {
  if (!customerId) {
    return null;
  }

  const customer = await askForExisting('read a customer', stripe.customers.retrieve(customerId));

  if (!customer || customer.deleted) {
    return null;
  }

  if (customer.email !== email) {
    await ask('update a customer', stripe.customers.update(customerId, { email }));
  }

  return customerId;
}

/** Change what a plan costs from its next renewal on. Nothing is charged or given back today. */
async function changePriceAtRenewal(
  stripe: Stripe,
  subscriptionId: string,
  agreed: AgreedPlan,
  otherChanges: Stripe.SubscriptionUpdateParams = {},
): Promise<void> {
  const subscription = await ask('read a plan', stripe.subscriptions.retrieve(subscriptionId));
  const item = subscription.items.data[0];

  if (!item) {
    throw toProviderError('change a plan', new Error(`${subscriptionId} has no item`));
  }

  const price = await findOrCreatePrice(stripe, agreed);

  await ask(
    'change a plan',
    stripe.subscriptions.update(subscriptionId, {
      ...otherChanges,
      items: [{ id: item.id, price }],
      proration_behavior: 'none',
    }),
  );
}

/** When the paid month of a plan ends. Since 2025 Stripe says it on the item, not on the subscription. */
function readPeriodEnd(subscription: Stripe.Subscription): string | null {
  const periodEnd = subscription.items.data[0]?.current_period_end;

  return periodEnd ? toIsoDate(periodEnd) : null;
}

function describeSubscription(subscription: Stripe.Subscription): SubscriptionChange {
  return {
    kind: 'subscription',
    provider: 'stripe',
    providerSubscriptionId: subscription.id,
    providerCustomerId: readId(subscription.customer),
    userId: subscription.metadata.userId ?? null,
    orderId: subscription.metadata.orderId ?? null,
    planId: null,
    status: SUBSCRIPTION_STATUSES[subscription.status],
    currentPeriodEnd: readPeriodEnd(subscription),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
  };
}

/** A paid store asset. Its checkout carries our user and asset, never an order. */
function readAssetPurchase(session: Stripe.Checkout.Session): PaymentEvent[] {
  if (session.payment_status !== 'paid') {
    return [];
  }

  const { userId, assetId } = session.metadata ?? {};

  if (!userId || !assetId) {
    logger.error(`Paid asset session ${session.id} names no user or asset, so nobody gets it`);
    return [];
  }

  return [{ kind: 'asset', userId, assetId, paymentRef: session.id }];
}

async function readReceiptUrl(stripe: Stripe, paymentIntentId: string | null): Promise<string | null> {
  if (!paymentIntentId) {
    return null;
  }

  const paymentIntent = await ask(
    'read a payment',
    stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] }),
  );
  const charge = paymentIntent.latest_charge;

  return charge && typeof charge !== 'string' ? charge.receipt_url : null;
}

async function readPackPayment(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  isTest: boolean,
): Promise<ConfirmedPayment> {
  const paymentIntentId = readId(session.payment_intent);

  return {
    kind: 'payment',
    provider: 'stripe',
    paymentRef: `stripe:session:${session.id}`,
    providerPaymentId: paymentIntentId,
    orderId: session.metadata?.orderId ?? null,
    providerSubscriptionId: null,
    providerCustomerId: readId(session.customer),
    userId: null,
    itemId: null,
    hasUnexpectedItems: false,
    isRenewal: false,
    priceCents: session.amount_subtotal ?? 0,
    paidCents: session.amount_total ?? 0,
    currency: (session.currency ?? '').toUpperCase(),
    billingCountry: session.customer_details?.address?.country ?? null,
    currentPeriodEnd: null,
    subscriptionStatus: null,
    receiptUrl: await readReceiptUrl(stripe, paymentIntentId),
    isTest,
  };
}

/** `checkout.session.completed` and `checkout.session.async_payment_succeeded`. */
async function readFinishedCheckout(stripe: Stripe, sessionId: string, isTest: boolean): Promise<PaymentEvent[]> {
  const session = await ask('read a checkout', stripe.checkout.sessions.retrieve(sessionId));

  if (session.metadata?.kind === ASSET_KIND) {
    return readAssetPurchase(session);
  }

  // The first month of a plan is announced by its invoice, like every later month.
  if (session.mode !== 'payment') {
    return [];
  }

  if (session.payment_status === 'paid') {
    return [await readPackPayment(stripe, session, isTest)];
  }

  const orderId = session.metadata?.orderId;

  return orderId ? [{ kind: 'order_status', orderId, status: 'processing' }] : [];
}

/** `checkout.session.async_payment_failed` and `checkout.session.expired`. */
async function readUnpaidCheckout(
  stripe: Stripe,
  sessionId: string,
  status: 'failed' | 'expired',
): Promise<PaymentEvent[]> {
  const session = await ask('read a checkout', stripe.checkout.sessions.retrieve(sessionId));
  const orderId = session.metadata?.orderId;

  return orderId ? [{ kind: 'order_status', orderId, status }] : [];
}

/** The buyer's country on an invoice, or the one given at the checkout that started the plan. */
async function readInvoiceCountry(
  stripe: Stripe,
  invoice: Stripe.Invoice,
  subscriptionId: string,
): Promise<string | null> {
  const invoiceCountry = invoice.customer_address?.country;

  if (invoiceCountry) {
    return invoiceCountry;
  }

  const sessions = await ask(
    'list checkouts',
    stripe.checkout.sessions.list({ subscription: subscriptionId, limit: 1 }),
  );

  return sessions.data[0]?.customer_details?.address?.country ?? null;
}

/** The payment intent that paid an invoice. Attempts that did not pay it are listed there too. */
function readInvoicePaymentId(invoice: Stripe.Invoice): string | null {
  const invoicePayments = invoice.payments?.data ?? [];
  const settled = invoicePayments.find(({ status }) => status === 'paid') ?? invoicePayments[0];

  return readId(settled?.payment.payment_intent);
}

/** `invoice.paid`: the first month of a plan and every renewal. */
async function readPaidInvoice(stripe: Stripe, invoiceId: string, isTest: boolean): Promise<PaymentEvent[]> {
  const invoice = await ask('read an invoice', stripe.invoices.retrieve(invoiceId, { expand: ['payments'] }));
  const details = invoice.parent?.subscription_details;
  const subscriptionId = readId(details?.subscription);

  if (invoice.status !== 'paid' || !subscriptionId) {
    return [];
  }

  const subscription = await ask('read a plan', stripe.subscriptions.retrieve(subscriptionId));

  return [
    {
      kind: 'payment',
      provider: 'stripe',
      paymentRef: `stripe:invoice:${invoice.id}`,
      providerPaymentId: readInvoicePaymentId(invoice),
      orderId: details?.metadata?.orderId ?? null,
      providerSubscriptionId: subscriptionId,
      providerCustomerId: readId(invoice.customer),
      userId: details?.metadata?.userId ?? null,
      itemId: null,
      hasUnexpectedItems: false,
      isRenewal: invoice.billing_reason === 'subscription_cycle',
      priceCents: invoice.subtotal,
      paidCents: invoice.amount_paid,
      currency: invoice.currency.toUpperCase(),
      billingCountry: await readInvoiceCountry(stripe, invoice, subscriptionId),
      currentPeriodEnd: readPeriodEnd(subscription),
      subscriptionStatus: SUBSCRIPTION_STATUSES[subscription.status],
      receiptUrl: invoice.hosted_invoice_url ?? null,
      isTest,
    },
  ];
}

/** `customer.subscription.created`, `.updated` and `.deleted`. Stripe still knows a cancelled plan. */
async function readChangedSubscription(stripe: Stripe, subscriptionId: string): Promise<PaymentEvent[]> {
  return [describeSubscription(await ask('read a plan', stripe.subscriptions.retrieve(subscriptionId)))];
}

/** `invoice.payment_failed`: what matters is the state the plan is in now. */
async function readFailedInvoice(stripe: Stripe, invoiceId: string): Promise<PaymentEvent[]> {
  const invoice = await ask('read an invoice', stripe.invoices.retrieve(invoiceId));
  const subscriptionId = readId(invoice.parent?.subscription_details?.subscription);

  return subscriptionId ? readChangedSubscription(stripe, subscriptionId) : [];
}

/** A reversal, unless it belongs to a store asset: that purchase never added credits. */
async function keepCreditReversal(stripe: Stripe, reversal: PaymentReversal): Promise<PaymentEvent[]> {
  const paymentIntent = await ask('read a payment', stripe.paymentIntents.retrieve(reversal.providerPaymentId));

  return paymentIntent.metadata.kind === ASSET_KIND ? [] : [{ kind: 'reversal', reversal }];
}

/** Money went back for a payment we cannot find. The message is still accepted: sent again, it would say the same. */
function alertUnmatchedReversal(what: string, context: unknown): void {
  getMonitor(context).alert(
    ALERT_SIGNALS.WEBHOOK_FAILURE,
    `Stripe reports ${what} without a payment number, so no credits were taken back. Look for it at Stripe.`,
    { severity: 'critical', scope: 'payments' },
  );
}

/** `charge.refunded`. The amount is the running total, so all refunds of one payment share one id. */
async function readRefund(
  stripe: Stripe,
  chargeId: string,
  createdAt: string,
  context: unknown,
): Promise<PaymentEvent[]> {
  const charge = await ask('read a charge', stripe.charges.retrieve(chargeId));
  const paymentIntentId = readId(charge.payment_intent);

  if (!paymentIntentId) {
    alertUnmatchedReversal(`a refund of the charge ${chargeId}`, context);

    return [];
  }

  return keepCreditReversal(stripe, {
    id: `stripe:refund:${paymentIntentId}`,
    provider: 'stripe',
    providerPaymentId: paymentIntentId,
    amountCents: charge.amount_refunded,
    cause: 'refund',
    createdAt,
  });
}

/** `charge.dispute.closed`. Only a lost dispute takes the money away for good. */
async function readClosedDispute(
  stripe: Stripe,
  disputeId: string,
  createdAt: string,
  context: unknown,
): Promise<PaymentEvent[]> {
  const dispute = await ask('read a dispute', stripe.disputes.retrieve(disputeId));
  const paymentIntentId = readId(dispute.payment_intent);

  if (dispute.status !== 'lost') {
    return [];
  }

  if (!paymentIntentId) {
    alertUnmatchedReversal(`the lost dispute ${disputeId}`, context);

    return [];
  }

  return keepCreditReversal(stripe, {
    id: `stripe:dispute:${dispute.id}`,
    provider: 'stripe',
    providerPaymentId: paymentIntentId,
    amountCents: dispute.amount,
    cause: 'dispute',
    createdAt,
  });
}

/** What a checked message means for us. A type we do not use gives an empty list. */
async function readEvent(stripe: Stripe, event: Stripe.Event, context: unknown): Promise<PaymentEvent[]> {
  const isTest = !event.livemode;

  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      return readFinishedCheckout(stripe, event.data.object.id, isTest);
    case 'checkout.session.async_payment_failed':
      return readUnpaidCheckout(stripe, event.data.object.id, 'failed');
    case 'checkout.session.expired':
      return readUnpaidCheckout(stripe, event.data.object.id, 'expired');
    case 'invoice.paid':
      return readPaidInvoice(stripe, event.data.object.id, isTest);
    case 'invoice.payment_failed':
      return readFailedInvoice(stripe, event.data.object.id);
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return readChangedSubscription(stripe, event.data.object.id);
    case 'charge.refunded':
      return readRefund(stripe, event.data.object.id, toIsoDate(event.created), context);
    case 'charge.dispute.closed':
      return readClosedDispute(stripe, event.data.object.id, toIsoDate(event.created), context);
    default:
      return [];
  }
}

/** Sells plans, packs and changes of plan through Stripe's own pages. Card data never reaches this server. */
export class StripeGateway implements PaymentGateway {
  readonly provider = 'stripe';

  constructor(private readonly _context?: unknown) {}

  async createCheckout({ order, user, returnUrl, cancelUrl }: CheckoutRequest): Promise<CheckoutPage> {
    const stripe = await getStripeClient(this._context);
    const customerId = await this._findOrCreateCustomer(stripe, user);
    const rules = describeCreditRules(readCreditAgeSettings(this._context));
    const isPack = order.kind === 'pack';
    const ruleText = [isPack ? rules.pack : rules.plan, rules.countries].filter(Boolean).join(' ');

    const params: Stripe.Checkout.SessionCreateParams = {
      mode: isPack ? 'payment' : 'subscription',
      customer: customerId,
      customer_update: { address: 'auto', name: 'auto' },

      // The country decides how long paid credits last.
      billing_address_collection: 'required',
      client_reference_id: order.id,
      line_items: [await buildLineItem(stripe, order, rules.pack)],
      metadata: { orderId: order.id },
      custom_text: { submit: { message: ruleText } },
      success_url: returnUrl,
      cancel_url: cancelUrl,
    };

    if (!isPack) {
      // Copied to every invoice of the plan, which is how a renewal finds its user.
      params.subscription_data = { metadata: { orderId: order.id, userId: order.userId } };
    }

    const session = await ask('open a checkout', stripe.checkout.sessions.create(params, { idempotencyKey: order.id }));

    if (!session.url) {
      throw toProviderError('open a checkout', new Error(`${session.id} has no address`));
    }

    return { url: session.url, providerCheckoutId: session.id };
  }

  async scheduleDowngrade({ order, current }: CheckoutRequest & { current: SubscriptionRecord }): Promise<null> {
    const stripe = await getStripeClient(this._context);

    await changePriceAtRenewal(stripe, current.providerSubscriptionId, planOfOrder(order), {
      cancel_at_period_end: false,
    });

    return null;
  }

  async cancelDowngrade(current: SubscriptionRecord): Promise<void> {
    const stripe = await getStripeClient(this._context);

    await changePriceAtRenewal(stripe, current.providerSubscriptionId, current);
  }

  async setRenewal({ providerSubscriptionId }: SubscriptionRecord, renews: boolean): Promise<void> {
    const stripe = await getStripeClient(this._context);

    await ask(
      'change the renewal of a plan',
      stripe.subscriptions.update(providerSubscriptionId, { cancel_at_period_end: !renews }),
    );
  }

  async cancelNow({ providerSubscriptionId }: CompanySubscription): Promise<void> {
    const stripe = await getStripeClient(this._context);
    const subscription = await askForExisting('read a plan', stripe.subscriptions.retrieve(providerSubscriptionId));

    if (!subscription || SUBSCRIPTION_STATUSES[subscription.status] === 'canceled') {
      return;
    }

    // `null` when it was cancelled between the two calls: Stripe no longer finds a plan to cancel.
    await askForExisting('cancel a plan', stripe.subscriptions.cancel(providerSubscriptionId));
  }

  async readSubscription({ providerSubscriptionId }: SubscriptionRecord): Promise<SubscriptionChange | null> {
    const stripe = await getStripeClient(this._context);
    const subscription = await askForExisting('read a plan', stripe.subscriptions.retrieve(providerSubscriptionId));

    return subscription && describeSubscription(subscription);
  }

  async openCardPage(subscription: SubscriptionRecord, returnUrl: string): Promise<{ url: string }> {
    const stripe = await getStripeClient(this._context);
    const customer = subscription.providerCustomerId ?? (await this._readCustomerId(stripe, subscription));

    const session = await ask(
      'open the card page',
      stripe.billingPortal.sessions.create({
        customer,
        return_url: returnUrl,
        flow_data: { type: 'payment_method_update' },
      }),
    );

    return { url: session.url };
  }

  async readMessage({ rawBody, signature }: PaymentMessage): Promise<PaymentEvent[]> {
    if (!signature) {
      throw new InvalidPaymentSignatureError('The Stripe message has no signature.');
    }

    const webhookSecret = env(this._context, 'STRIPE_WEBHOOK_SECRET');

    if (!webhookSecret) {
      throw new NotConfiguredError('The Stripe webhook secret', 'Set STRIPE_WEBHOOK_SECRET in the server environment.');
    }

    const stripe = await getStripeClient(this._context);

    const event = await this._checkSignature(stripe, rawBody, signature, webhookSecret);

    return readEvent(stripe, event, this._context);
  }

  private async _checkSignature(
    stripe: Stripe,
    rawBody: string,
    signature: string,
    webhookSecret: string,
  ): Promise<Stripe.Event> {
    try {
      return await stripe.webhooks.constructEventAsync(rawBody, signature, webhookSecret);
    } catch (error) {
      logger.warn(`Refused a message with a bad signature: ${(error as Error).message}`);
      throw new InvalidPaymentSignatureError('The Stripe message has a bad signature.');
    }
  }

  /** One Stripe customer per user, so saved cards, invoices and the portal stay together. */
  private async _findOrCreateCustomer(stripe: Stripe, user: CheckoutRequest['user']): Promise<string> {
    const store = getPaymentsStore(this._context);
    const savedId = await refreshSavedCustomer(stripe, await store.getStripeCustomerId(user.id), user.email);

    if (savedId) {
      return savedId;
    }

    const customer = await createCustomer(stripe, user);
    await store.setStripeCustomerId(user.id, customer.id);

    return customer.id;
  }

  private async _readCustomerId(stripe: Stripe, { providerSubscriptionId }: SubscriptionRecord): Promise<string> {
    const subscription = await ask('read a plan', stripe.subscriptions.retrieve(providerSubscriptionId));

    return readId(subscription.customer)!;
  }
}
