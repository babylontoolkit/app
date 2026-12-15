/**
 * The shapes every payment module shares (SPEC §4.6).
 *
 * Two companies take our payments, and neither is named outside its own gateway: a gateway turns the
 * company's messages into these events, and everything after that works on our own orders, subscriptions and
 * payments. This file imports no store and no gateway.
 */

export type PaymentProviderId = 'stripe' | 'xsolla';

/** In the order they are offered (D2). */
export const PAYMENT_PROVIDERS: readonly PaymentProviderId[] = ['stripe', 'xsolla'];

export const PROVIDER_NAMES: Readonly<Record<PaymentProviderId, string>> = { stripe: 'Stripe', xsolla: 'Xsolla' };

export type OrderKind = 'plan' | 'upgrade' | 'downgrade' | 'pack';
export type OrderStatus = 'pending' | 'processing' | 'paid' | 'scheduled' | 'failed' | 'expired';

/** What a user set out to buy. It decides the credits, never the payment message. */
export interface PaymentOrder {
  id: string;
  userId: string;
  kind: OrderKind;
  provider: PaymentProviderId;

  /** A plan id or a pack id. */
  itemId: string;
  credits: number;
  priceCents: number;
  status: OrderStatus;
  providerCheckoutId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SubscriptionStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'scheduled'
  | 'paused'
  | 'unpaid'
  | 'incomplete'
  | 'canceled';

export interface SubscriptionRecord {
  id: string;
  userId: string;
  provider: PaymentProviderId;
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  planId: string;

  /** What this user agreed to pay and get each month. A later change to our list does not change it. */
  priceCents: number;
  creditsPerMonth: number;

  /** The lower plan that starts at the next renewal. */
  pendingPlanId: string | null;
  status: SubscriptionStatus;

  /** The one plan of this user that counts. At most one record per user has it. */
  isCurrent: boolean;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  billingCountry: string | null;

  /** Set while this plan must still be cancelled at its company. */
  stopRequestedAt: string | null;
  checkedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type ReviewReason = 'unknown_order' | 'amount_mismatch' | 'item_mismatch' | 'mode_mismatch' | 'account_missing';

export interface PaymentRecord {
  id: string;
  userId: string | null;
  provider: PaymentProviderId;

  /** Unique across both companies (D24). */
  paymentRef: string;

  /** What a later refund names: a Stripe payment intent or an Xsolla transaction. */
  providerPaymentId: string | null;
  orderId: string | null;
  providerSubscriptionId: string | null;
  kind: OrderKind | 'renewal' | 'unknown';
  itemId: string | null;
  credits: number;

  /** What was paid, tax included. A refund's share is worked out from this. */
  paidCents: number;
  currency: string;
  billingCountry: string | null;
  isTest: boolean;
  status: 'received' | 'credited' | 'needs_review' | 'dismissed';
  reviewReason: ReviewReason | null;
  receiptUrl: string | null;
  refundedCents: number;

  /** Staff have seen that this payment came without a billing country. */
  isCountryChecked: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Money a company gave back or lost. Saved even when its payment is not known yet. */
export interface PaymentReversal {
  /** The same refund always has the same id, so a repeat replaces itself. */
  id: string;
  provider: PaymentProviderId;
  providerPaymentId: string;

  /** Cents given back, or `null` for all of it. */
  amountCents: number | null;
  cause: 'refund' | 'dispute';
  createdAt: string;
}

export interface ConfirmedPayment {
  kind: 'payment';
  provider: PaymentProviderId;
  paymentRef: string;
  providerPaymentId: string | null;
  orderId: string | null;
  providerSubscriptionId: string | null;
  providerCustomerId: string | null;

  /** The user id the company holds for us, set by our server at checkout. */
  userId: string | null;

  /** Our plan or pack id, when the message names one. */
  itemId: string | null;

  /** The message lists something else than exactly one item of ours. Such a payment always waits for staff. */
  hasUnexpectedItems: boolean;
  isRenewal: boolean;

  /** The price before tax, compared with our list. */
  priceCents: number;
  paidCents: number;
  currency: string;
  billingCountry: string | null;
  currentPeriodEnd: string | null;

  /** What the company says about the plan now. `null` when the message does not say, and for packs. */
  subscriptionStatus: SubscriptionStatus | null;
  receiptUrl: string | null;
  isTest: boolean;
}

/** What a company needs to find one of its plans. A `SubscriptionRecord` fits. */
export type CompanySubscription = Pick<SubscriptionRecord, 'providerSubscriptionId' | 'userId'>;

export interface SubscriptionChange {
  kind: 'subscription';
  provider: PaymentProviderId;
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  userId: string | null;
  orderId: string | null;

  /** Our plan id, when the message names one. */
  planId: string | null;
  status: SubscriptionStatus;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

export type PaymentEvent =
  | ConfirmedPayment
  | SubscriptionChange
  | { kind: 'order_status'; orderId: string; status: 'processing' | 'failed' | 'expired' }
  | { kind: 'reversal'; reversal: PaymentReversal }
  | { kind: 'asset'; userId: string; assetId: string; paymentRef: string }
  | { kind: 'validate_user'; userId: string };

export interface PaymentMessage {
  rawBody: string;

  /** The `Stripe-Signature` or `Authorization` header. */
  signature: string | null;
}

export interface CheckoutRequest {
  order: PaymentOrder;
  user: { id: string; email: string };

  /** The current plan, for an upgrade or downgrade. */
  current: SubscriptionRecord | null;

  /** Where the buyer comes back to, paid or not. */
  returnUrl: string;
  cancelUrl: string;

  /** The buyer's network address, for companies that choose the country from it. */
  buyerAddress: string | null;
}

export interface CheckoutPage {
  url: string;
  providerCheckoutId: string | null;
}

export interface PaymentGateway {
  readonly provider: PaymentProviderId;
  createCheckout(request: CheckoutRequest): Promise<CheckoutPage>;

  /** Set the lower plan for the next renewal, and take back a planned end. Stripe answers `null`; Xsolla answers a page to confirm on. */
  scheduleDowngrade(request: CheckoutRequest & { current: SubscriptionRecord }): Promise<CheckoutPage | null>;

  /** Take a scheduled downgrade back. */
  cancelDowngrade(current: SubscriptionRecord, scheduled: SubscriptionRecord | null): Promise<void>;

  /** `false` ends the plan when the paid month ends. `true` takes that back. */
  setRenewal(subscription: SubscriptionRecord, renews: boolean): Promise<void>;

  /** Cancel at once. Resolves only when the company confirms it; an already cancelled plan counts. */
  cancelNow(subscription: CompanySubscription): Promise<void>;

  /** The plan as the company has it now, or `null` when it does not know it. */
  readSubscription(subscription: SubscriptionRecord): Promise<SubscriptionChange | null>;

  /** The company's page where the user changes the card. */
  openCardPage(subscription: SubscriptionRecord, returnUrl: string): Promise<{ url: string }>;

  /** Check the signature, then say what happened. An unknown message gives an empty list. */
  readMessage(message: PaymentMessage): Promise<PaymentEvent[]>;
}

/** The message was not signed by the company. Nothing may change. */
export class InvalidPaymentSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPaymentSignatureError';
  }
}

/** The company did not answer or refused our call. Status 502, safe to try again. */
export class PaymentProviderError extends Error {
  readonly statusCode = 502;
  readonly isRetryable = true;

  constructor(message: string) {
    super(message);
    this.name = 'PaymentProviderError';
  }
}

/** The purchase or change is not allowed. The message is shown to the user. */
export class PurchaseRefusedError extends Error {
  readonly isRetryable = false;

  constructor(
    message: string,
    readonly statusCode: 403 | 404 | 409 | 503,
  ) {
    super(message);
    this.name = 'PurchaseRefusedError';
  }
}
