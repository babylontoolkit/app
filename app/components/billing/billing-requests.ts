/** What the billing screens ask the server (SPEC §4.6). Every function throws the server's own sentence. */
import type { BillingPageData, OrderView, ProviderOffer, SubscriptionView } from '~/types/billing';

const NO_ANSWER = 'We could not reach the server. Please check your connection and try again.';
const NO_SENTENCE = 'Something went wrong on our end. Please try again.';

/** A plan purchase either has a page to pay on, or is planned and costs nothing today. */
export type PurchaseAnswer = { url: string; orderId: string } | { scheduled: true; startsAt: string | null };

/** A refused billing request. `status` is 0 when the server did not answer at all. */
export class BillingRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'BillingRequestError';
  }
}

/** Ask one billing route. With a `body` it is a POST. */
async function askBilling<Answer>(url: string, body?: object): Promise<Answer> {
  const request: RequestInit | undefined = body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };

  const response = await fetch(url, request).catch(() => {
    throw new BillingRequestError(NO_ANSWER, 0);
  });

  // A proxy in front of a restarting server answers with a page instead of JSON.
  const answer: unknown = await response.json().catch(() => null);

  if (!response.ok || answer === null) {
    throw new BillingRequestError((answer as { message?: string } | null)?.message || NO_SENTENCE, response.status);
  }

  return answer as Answer;
}

/** Everything the credits page shows. */
export function readBillingPage(): Promise<BillingPageData> {
  return askBilling('/api/billing');
}

/**
 * Start a monthly plan, or change to another one.
 *
 * @param input.provider - Only for a first plan. A change stays with the company of the current plan.
 * @param input.isPlanChange - The user confirmed that their current plan is replaced.
 */
export function requestPlan(input: {
  planId: string;
  provider?: ProviderOffer['id'];
  isPlanChange?: boolean;
}): Promise<PurchaseAnswer> {
  return askBilling('/api/subscribe', input);
}

/** Start the purchase of one extra pack. */
export function requestPack(packId: string): Promise<{ url: string; orderId: string }> {
  return askBilling('/api/checkout', { packId });
}

/** Stop the plan at the end of the paid month, or let it go on after all. */
export async function changePlanRenewal(action: 'cancel' | 'keep'): Promise<SubscriptionView> {
  const { subscription } = await askBilling<{ subscription: SubscriptionView }>('/api/subscription', { action });

  return subscription;
}

/** The page of the plan's company where the card is changed. */
export function requestCardPage(): Promise<{ url: string }> {
  return askBilling('/api/billing-portal', {});
}

/** How a purchase is doing. */
export function readOrder(orderId: string): Promise<OrderView> {
  return askBilling(`/api/orders/${encodeURIComponent(orderId)}`);
}

/** Leave for a page of the payment company. */
export function openCompanyPage(url: string): void {
  window.location.assign(url);
}
