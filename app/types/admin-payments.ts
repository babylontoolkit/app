/**
 * What the admin routes for people and payments send to the browser (SPEC §4.6, §4.10). Both sides import these
 * shapes from here, because a component may not import anything of the server.
 */
import type { LedgerHistoryRow, PurchaseView, SubscriptionView } from './billing';

/** One account as staff see it. */
export interface PersonView {
  id: string;
  email: string;
  displayName: string;
  isEmailVerified: boolean;
  isAdmin: boolean;

  /** `null` for the local developer, who never signed up. */
  createdAt: string | null;
  balance: number;

  /** `null` means no plan. `'unavailable'` means it could not be read. */
  subscription: SubscriptionView | 'unavailable' | null;
  purchases: PurchaseView[];
  activity: LedgerHistoryRow[];
}

/** Whether one payment company can be used on this server. */
export interface ProviderStatusView {
  id: 'stripe' | 'xsolla';
  name: string;
  state: 'off' | 'incomplete' | 'test' | 'live';

  /** Names of the missing settings. Never a value. */
  missing: string[];

  /** Set when the keys do not fit the site, for example test keys on the live one. */
  problem: string | null;
  lastMessageAt: string | null;
}

/** Something staff can credit a payment as. */
export interface CreditableItem {
  kind: 'plan' | 'pack';
  itemId: string;

  /** For example `Pro pack`. */
  title: string;
  credits: number;
  priceCents: number;
}

/** A payment that staff should look at. */
export interface PaymentToCheck {
  id: string;
  provider: string;
  reference: string;
  title: string;

  /** Our plan or pack id when it is known, to start the choice with. */
  itemId: string | null;
  paidCents: number;
  currency: string;
  email: string | null;
  country: string | null;
  isTest: boolean;
  createdAt: string;

  /** A sentence saying what is wrong. */
  reason: string;
  canApply: boolean;

  /** `null` when there is nothing to dismiss. */
  dismissLabel: 'Dismiss' | 'Dismiss and stop the plan' | 'Mark as seen' | null;
}

/** Money a company gave back for a payment we do not know. */
export interface UnmatchedRefund {
  id: string;
  provider: string;
  paymentId: string;

  /** Cents given back, or `null` for all of it. */
  amountCents: number | null;
  createdAt: string;
}

/** An email that was not sent, or of which nobody knows whether it arrived. */
export interface EmailProblem {
  id: string;
  status: string;
  error: string | null;
  createdAt: string;
}

/** Everything the Payments part of Admin shows. */
export interface PaymentsOverview {
  providers: ProviderStatusView[];
  toCheck: PaymentToCheck[];

  /** What is for sale now. */
  items: CreditableItem[];
  unmatchedRefunds: UnmatchedRefund[];
  email: { isConfigured: boolean; sentToday: number; dailyLimit: number; problems: EmailProblem[] };

  /** How long credits last, in words. */
  ages: { plan: string; pack: string; countries: string | null; warningDays: number };
}
