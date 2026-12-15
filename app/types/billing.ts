/**
 * What the billing routes send to the browser (SPEC §4.6). Both sides import these shapes from here, because
 * a component may not import anything of the server.
 */

/** A monthly plan that is for sale. */
export interface PlanOffer {
  id: string;
  name: string;
  creditsPerMonth: number;
  priceCents: number;
}

/** A one-time pack of extra credits that is for sale. */
export interface PackOffer {
  id: string;
  name: string;
  credits: number;
  priceCents: number;
}

/** A payment company the buyer can choose. */
export interface ProviderOffer {
  id: 'stripe' | 'xsolla';
  name: string;
}

/** The user's monthly plan. */
export interface SubscriptionView {
  planId: string;
  planName: string;
  creditsPerMonth: number;
  priceCents: number;
  provider: 'stripe' | 'xsolla';
  providerName: string;
  status: 'active' | 'trialing' | 'past_due' | 'unpaid' | 'paused' | 'incomplete' | 'scheduled' | 'canceled';

  /** Whether this plan counts now. An unpaid or paused plan is shown but allows no packs. */
  isActive: boolean;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;

  /** The lower plan that starts at the next renewal. */
  nextPlanName: string | null;
}

/** One payment that added credits. */
export interface PurchaseView {
  id: string;
  title: string;
  credits: number;

  /** What was paid, tax included. */
  paidCents: number;
  currency: string;
  refundedCents: number;
  providerName: string;
  receiptUrl: string | null;
  createdAt: string;
}

/** Credits that expire at one moment. */
export interface ExpiryView {
  credits: number;
  expiresAt: string;
}

/** The warning in the app: how many credits end soon, and between which dates. */
export interface ExpiryNotice {
  credits: number;
  firstExpiresAt: string;
  lastExpiresAt: string;
}

/** One row of the credit history: the ledger's own fields, plus what the turn was and what it saved. */
export interface LedgerHistoryRow {
  id: string;
  delta: number;
  reason: string;
  balanceAfter: number;
  note?: string;
  createdAt: string;

  /** `creation` | `edit` | `repair` | `plan`: what the turn was. Often absent. */
  kind?: string;

  /** Credits this row's gateway saved against Anthropic's list price. Absent when there is nothing to claim. */
  savedCredits?: number;

  /**
   * The same saving as a percentage of the full price. `0` is a real value here (less than half a percent), so
   * test it with `=== undefined`, never for truthiness.
   */
  savedPercent?: number;
}

/** Everything the credits and billing page shows. */
export interface BillingPageData {
  balance: number;

  /** The next credits to expire. `null` when none do. */
  nextExpiry: ExpiryView | null;

  /** `null` means no plan. `'unavailable'` means it could not be read. */
  subscription: SubscriptionView | 'unavailable' | null;
  plans: PlanOffer[];
  packs: PackOffer[];

  /** The companies that can be paid with now. Empty means that nothing can be bought. */
  providers: ProviderOffer[];

  /** How long credits last, in words. `countries` is `null` when no country has a rule of its own. */
  rules: { plan: string; pack: string; countries: string | null };
  purchases: PurchaseView[];
  activity: LedgerHistoryRow[];
}

/** A purchase as the page follows it after the buyer comes back. */
export interface OrderView {
  id: string;
  status: 'pending' | 'processing' | 'paid' | 'scheduled' | 'failed' | 'expired';
  title: string;
  credits: number;
}
