/**
 * What staff see of people and payments (SPEC §4.6, §4.10). Only reading: every change goes through the ledger
 * or `apply-event.ts`.
 */
import { findAccount } from '~/lib/.server/account/lookup';
import { CREDIT_PACKS, SUBSCRIPTION_PLANS } from '~/lib/.server/billing/catalog';
import { describeCreditRules, readCreditAgeSettings } from '~/lib/.server/billing/credit-age';
import { getEmailOutbox } from '~/lib/.server/email/outbox';
import { isEmailConfigured } from '~/lib/.server/email/resend';
import { envNumber } from '~/lib/.server/env';
import { findUserIdByEmail } from '~/lib/.server/licensing/subscriber-status';
import { normalizeSubscriberEmail } from '~/lib/.server/licensing/subscription-access';
import { LOCAL_USER } from '~/lib/.server/supabase/auth';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import type {
  CreditableItem,
  PaymentsOverview,
  PaymentToCheck,
  PersonView,
  ProviderStatusView,
  UnmatchedRefund,
} from '~/types/admin-payments';
import { buildBillingPage } from './billing-page';
import { describeModeProblem, describeProviders } from './settings';
import { getPaymentsStore } from './store';
import { PROVIDER_NAMES, type PaymentRecord, type ReviewReason } from './types';

/** How many payments and refunds are listed. The oldest come first, so handling them brings up the rest. */
const SHOWN_PAYMENTS = 100;
const SHOWN_EMAIL_PROBLEMS = 20;

/** How far back the payments of one person are searched. */
const SEARCH_LIMIT = 1000;

/** The same as in `billing/credit-expiry.ts`, which keeps to this limit. */
const DEFAULT_EMAIL_DAILY_LIMIT = 80;

const REVIEW_REASONS: Readonly<Record<ReviewReason, string>> = {
  unknown_order: 'We have no order for this payment.',
  amount_mismatch: 'The amount is not the price on our list.',
  item_mismatch: 'The item or the buyer is not the one that was ordered.',
  mode_mismatch: 'A test payment on live keys, or the other way round.',
  account_missing: 'The account was deleted.',
};
const STUCK_REASON = 'Saved, but the credits were not added yet.';
const NO_COUNTRY_REASON = 'The company sent no billing country, so these credits never expire.';

/* ---------------------------------------------------------------------- people */

type Profile = Pick<PersonView, 'displayName' | 'isAdmin' | 'createdAt'>;

/** The account with this email address, in any case and with spaces around it, or `null`. */
export async function findPersonId(email: unknown, context?: unknown): Promise<string | null> {
  const normalizedEmail = typeof email === 'string' ? normalizeSubscriberEmail(email) : null;

  return normalizedEmail ? findUserIdByEmail(normalizedEmail, context) : null;
}

async function readProfile(userId: string, email: string, context: unknown): Promise<Profile> {
  if (!isSupabaseConfigured(context)) {
    return { displayName: LOCAL_USER.displayName, isAdmin: LOCAL_USER.isAdmin, createdAt: null };
  }

  const admin = await createAdminClient(context);
  const { data, error } = await admin
    .from('profiles')
    .select('display_name, is_admin, created_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(`Could not read the profile of ${userId}: ${error.message}`);
  }

  return {
    displayName: data?.display_name || email.split('@')[0],
    isAdmin: Boolean(data?.is_admin),
    createdAt: data?.created_at ?? null,
  };
}

/**
 * Everything staff need about one person, or `null` when there is no such account.
 *
 * @throws Error when the account, the balance or the history cannot be read. An unreadable plan only becomes
 * `'unavailable'`.
 */
export async function readPerson(email: string, context?: unknown): Promise<PersonView | null> {
  const userId = await findPersonId(email, context);
  const account = userId ? await findAccount(userId, context) : null;

  if (!account) {
    return null;
  }

  // The same reading as the person's own page, so staff and the person always see the same numbers.
  const [profile, { balance, subscription, purchases, activity }] = await Promise.all([
    readProfile(account.id, account.email, context),
    buildBillingPage(account.id, context, 'staff'),
  ]);

  return { ...account, ...profile, balance, subscription, purchases, activity };
}

/* -------------------------------------------------------------------- payments */

function describeReason(payment: PaymentRecord): string {
  if (payment.status === 'credited') {
    return NO_COUNTRY_REASON;
  }

  return payment.reviewReason ? REVIEW_REASONS[payment.reviewReason] : STUCK_REASON;
}

/** What was bought, as far as we know. */
function describeTitle({ itemId, kind, providerSubscriptionId }: PaymentRecord): string {
  const pack = CREDIT_PACKS.find(({ id }) => id === itemId);
  const plan = SUBSCRIPTION_PLANS.find(({ id }) => id === itemId);

  if (pack) {
    return `${pack.name} pack`;
  }

  if (plan) {
    return kind === 'renewal' ? `${plan.name} plan, monthly payment` : `${plan.name} plan`;
  }

  return providerSubscriptionId ? 'Unknown plan' : 'Unknown item';
}

/** What dismissing a payment does to its plan: it goes on, it stops, or it charges without an owner. */
type PlanAfterDismissal = 'untouched' | 'stops' | 'not_stoppable';

/**
 * What `dismissPayment` will do to the plan of this payment, so that the button says it before the click. It
 * stops a plan that never counted for a user. One that nobody owns can only be stopped at the company.
 */
async function foreseeDismissal(payment: PaymentRecord, context: unknown): Promise<PlanAfterDismissal> {
  const { provider, providerSubscriptionId, userId } = payment;

  if (!providerSubscriptionId) {
    return 'untouched';
  }

  const store = getPaymentsStore(context);
  const plan = await store.getSubscription(provider, providerSubscriptionId);

  if (!plan) {
    return userId ? 'stops' : 'not_stoppable';
  }

  if (plan.isCurrent || plan.status === 'scheduled' || plan.status === 'canceled') {
    return 'untouched';
  }

  const payments = await store.listPayments(plan.userId, SEARCH_LIMIT);
  const hasCreditedMonth = payments.some(
    (other) => other.providerSubscriptionId === providerSubscriptionId && other.status === 'credited',
  );

  return hasCreditedMonth ? 'untouched' : 'stops';
}

async function describePaymentToCheck(
  payment: PaymentRecord,
  emails: ReadonlyMap<string, string>,
  context: unknown,
): Promise<PaymentToCheck> {
  const isCredited = payment.status === 'credited';
  const planAfterDismissal = isCredited ? 'untouched' : await foreseeDismissal(payment, context);
  const providerName = PROVIDER_NAMES[payment.provider];
  const reason = describeReason(payment);
  const dismissLabel = planAfterDismissal === 'stops' ? 'Dismiss and stop the plan' : 'Dismiss';

  return {
    id: payment.id,
    provider: providerName,
    reference: payment.paymentRef,
    title: describeTitle(payment),
    itemId: payment.itemId,
    paidCents: payment.paidCents,
    currency: payment.currency,
    email: (payment.userId && emails.get(payment.userId)) || null,
    country: payment.billingCountry,
    isTest: payment.isTest,
    createdAt: payment.createdAt,
    reason:
      planAfterDismissal === 'not_stoppable'
        ? `${reason} Dismissing it does not stop the plan: do that at ${providerName}.`
        : reason,
    canApply: !isCredited,
    dismissLabel: isCredited ? 'Mark as seen' : dismissLabel,
  };
}

/** The email addresses of the people behind these payments, by user id. A deleted account has none. */
async function readEmails(payments: PaymentRecord[], context: unknown): Promise<Map<string, string>> {
  const userIds = new Set(payments.flatMap(({ userId }) => (userId ? [userId] : [])));
  const accounts = await Promise.all([...userIds].map((userId) => findAccount(userId, context)));

  return new Map(accounts.flatMap((account) => (account ? [[account.id, account.email] as const] : [])));
}

async function listPaymentsToCheck(context: unknown): Promise<PaymentToCheck[]> {
  const payments = await getPaymentsStore(context).listPaymentsToCheck(SHOWN_PAYMENTS);
  const emails = await readEmails(payments, context);

  return Promise.all(payments.map((payment) => describePaymentToCheck(payment, emails, context)));
}

async function listUnmatchedRefunds(context: unknown): Promise<UnmatchedRefund[]> {
  const reversals = await getPaymentsStore(context).listUnmatchedReversals(SHOWN_PAYMENTS);

  return reversals.map(({ id, provider, providerPaymentId, amountCents, createdAt }) => ({
    id,
    provider: PROVIDER_NAMES[provider],
    paymentId: providerPaymentId,
    amountCents,
    createdAt,
  }));
}

async function readProviderStatuses(context: unknown): Promise<ProviderStatusView[]> {
  const lastMessages = await getPaymentsStore(context).lastMessageTimes();

  return describeProviders(context).map((settings) => ({
    id: settings.provider,
    name: PROVIDER_NAMES[settings.provider],
    state: settings.state,
    missing: settings.missing,
    problem: describeModeProblem(settings, context),
    lastMessageAt: lastMessages[settings.provider] ?? null,
  }));
}

async function readEmailState(context: unknown): Promise<PaymentsOverview['email']> {
  const outbox = getEmailOutbox(context);
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const [sentToday, problems] = outbox
    ? await Promise.all([outbox.countSentSince(startOfDay.toISOString()), outbox.listProblems(SHOWN_EMAIL_PROBLEMS)])
    : [0, []];

  return {
    isConfigured: isEmailConfigured(context),
    sentToday,
    dailyLimit: envNumber(context, 'EMAIL_DAILY_LIMIT', DEFAULT_EMAIL_DAILY_LIMIT),
    problems: problems.map(({ id, status, lastError, createdAt }) => ({ id, status, error: lastError, createdAt })),
  };
}

function listCreditableItems(): CreditableItem[] {
  const plans = SUBSCRIPTION_PLANS.filter(({ isActive }) => isActive).map(
    ({ id, name, creditsPerMonth, priceCents }): CreditableItem => ({
      kind: 'plan',
      itemId: id,
      title: `${name} plan`,
      credits: creditsPerMonth,
      priceCents,
    }),
  );
  const packs = CREDIT_PACKS.filter(({ isActive }) => isActive).map(
    ({ id, name, credits, priceCents }): CreditableItem => ({
      kind: 'pack',
      itemId: id,
      title: `${name} pack`,
      credits,
      priceCents,
    }),
  );

  return [...plans, ...packs];
}

/**
 * The state of the payments on this server. It names missing settings and never shows the value of one.
 *
 * @throws Error when the records cannot be read: an empty list must never hide a payment that waits.
 */
export async function readPaymentsOverview(context?: unknown): Promise<PaymentsOverview> {
  const ageSettings = readCreditAgeSettings(context);
  const [providers, toCheck, unmatchedRefunds, email] = await Promise.all([
    readProviderStatuses(context),
    listPaymentsToCheck(context),
    listUnmatchedRefunds(context),
    readEmailState(context),
  ]);

  return {
    providers,
    toCheck,
    items: listCreditableItems(),
    unmatchedRefunds,
    email,
    ages: { ...describeCreditRules(ageSettings), warningDays: ageSettings.warningDays },
  };
}
