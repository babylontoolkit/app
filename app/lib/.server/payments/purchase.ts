/**
 * Start a purchase (SPEC §4.6): a first plan, a move to another plan, or an extra pack.
 *
 * Nothing about the user's plan changes here before the company confirmed it, and the price and the credits
 * come from our own list, never from the request.
 */
import { createScopedLogger } from '~/utils/logger';
import {
  getCreditPack,
  getSubscriptionPlan,
  isHigherPlan,
  SUBSCRIPTION_PLANS,
  type SubscriptionPlan,
} from '~/lib/.server/billing/catalog';
import { ALERT_SIGNALS, getMonitor } from '~/lib/.server/monitoring';
import { getPaymentGateway } from './gateways';
import { clearScheduledChange } from './manage';
import { availableProviders } from './settings';
import { getPaymentsStore, type NewOrder } from './store';
import { readSubscriberAnswer } from './subscriber';
import {
  PROVIDER_NAMES,
  PurchaseRefusedError,
  type CheckoutPage,
  type CheckoutRequest,
  type OrderKind,
  type PaymentOrder,
  type PaymentProviderId,
  type SubscriptionRecord,
} from './types';

const logger = createScopedLogger('purchase');

const NOT_FOR_SALE = 'That is no longer for sale.';

/** What a signed-in user wants to buy. */
export interface PurchaseRequest {
  user: { id: string; email: string };
  item: { kind: 'plan'; planId: string } | { kind: 'pack'; packId: string };

  /** Only for a first plan. */
  provider?: PaymentProviderId;

  /** The user confirmed moving from their current plan. */
  isPlanChange?: boolean;
  appUrl: string;
  buyerAddress: string | null;
}

/** Either a page to pay on, or a change that needs no payment today. */
export type PurchaseStart =
  | { kind: 'checkout'; url: string; orderId: string }
  | { kind: 'scheduled'; startsAt: string | null };

/** What will be bought, from our own list, and the plan it is bought with. */
interface Offer {
  kind: OrderKind;
  itemId: string;
  credits: number;
  priceCents: number;
  current: SubscriptionRecord | null;
}

/**
 * Start a purchase.
 *
 * @throws PurchaseRefusedError when it is not allowed. The message is for the user.
 * @throws PaymentProviderError when the company does not answer. The order is marked as failed.
 */
export async function startPurchase(request: PurchaseRequest, context?: unknown): Promise<PurchaseStart> {
  const current = await readLivePlan(request.user.id, context);
  const offer = request.item.kind === 'pack' ? offerPack(request.item.packId, current) : offerPlan(request, current);
  const provider = chooseProvider(offer.current?.provider ?? request.provider, context);

  if (offer.kind === 'downgrade' && offer.current?.pendingPlanId) {
    await clearScheduledChange(offer.current, context);
    offer.current = { ...offer.current, pendingPlanId: null, cancelAtPeriodEnd: false };
  }

  const order = await getPaymentsStore(context).createOrder(describeOrder(offer, request.user.id, provider));
  const page = await openCheckout(describeCheckout(request, order, offer.current), context);

  if (!page) {
    return finishScheduledDowngrade(order, offer.current!, context);
  }

  return { kind: 'checkout', url: page.url, orderId: order.id };
}

/** The user's plan when it counts now. An unreadable record stops the purchase: it could start a second plan. */
async function readLivePlan(userId: string, context: unknown): Promise<SubscriptionRecord | null> {
  const answer = await readSubscriberAnswer(userId, context);

  if (answer.state === 'unavailable') {
    throw new PurchaseRefusedError('We could not check your plan just now. Please try again in a minute.', 503);
  }

  return answer.state === 'subscribed' ? answer.subscription : null;
}

function offerPack(packId: string, current: SubscriptionRecord | null): Offer {
  if (!current) {
    throw new PurchaseRefusedError('Extra credits are for subscribers. Choose a monthly plan first.', 403);
  }

  const pack = getCreditPack(packId);

  if (!pack) {
    throw new PurchaseRefusedError(NOT_FOR_SALE, 404);
  }

  return { kind: 'pack', itemId: pack.id, credits: pack.credits, priceCents: pack.priceCents, current };
}

function offerPlan({ item, isPlanChange }: PurchaseRequest, current: SubscriptionRecord | null): Offer {
  const plan = item.kind === 'plan' ? getSubscriptionPlan(item.planId) : undefined;

  if (!plan) {
    throw new PurchaseRefusedError(NOT_FOR_SALE, 404);
  }

  return {
    kind: current ? choosePlanChange(plan, current, isPlanChange === true) : 'plan',
    itemId: plan.id,
    credits: plan.creditsPerMonth,
    priceCents: plan.priceCents,
    current,
  };
}

function choosePlanChange(
  plan: SubscriptionPlan,
  current: SubscriptionRecord,
  isConfirmed: boolean,
): 'upgrade' | 'downgrade' {
  if (!isConfirmed) {
    throw new PurchaseRefusedError('You already have a monthly plan.', 409);
  }

  if (plan.id === current.planId) {
    throw new PurchaseRefusedError('You are already on this plan.', 409);
  }

  if (isHigherPlan(plan, findListedPlan(current))) {
    return 'upgrade';
  }

  if (plan.id === current.pendingPlanId) {
    throw new PurchaseRefusedError('That change is already planned.', 409);
  }

  return 'downgrade';
}

/** The plan as our list has it, also when it is no longer sold. Without it, what the user agreed to pay. */
function findListedPlan({ planId, priceCents, creditsPerMonth }: SubscriptionRecord): SubscriptionPlan {
  const listed = SUBSCRIPTION_PLANS.find(({ id }) => id === planId);

  return listed ?? { id: planId, name: planId, creditsPerMonth, priceCents, isActive: false };
}

/** The wished company when it is on, or the first one that is on when none is wished. */
function chooseProvider(wished: PaymentProviderId | undefined, context: unknown): PaymentProviderId {
  const available = availableProviders(context);

  if (available.length === 0) {
    throw new PurchaseRefusedError('Purchases are not available right now.', 503);
  }

  if (wished && !available.includes(wished)) {
    throw new PurchaseRefusedError(`Paying with ${PROVIDER_NAMES[wished]} is not available right now.`, 503);
  }

  return wished ?? available[0];
}

function describeOrder(
  { kind, itemId, credits, priceCents }: Offer,
  userId: string,
  provider: PaymentProviderId,
): NewOrder {
  return { userId, kind, provider, itemId, credits, priceCents };
}

function describeCheckout(
  { user, appUrl, buyerAddress }: PurchaseRequest,
  order: PaymentOrder,
  current: SubscriptionRecord | null,
): CheckoutRequest {
  const creditsPage = `${appUrl}/settings/credits`;

  return {
    order,
    user,
    current,
    returnUrl: `${creditsPage}?order=${order.id}`,
    cancelUrl: creditsPage,
    buyerAddress,
  };
}

/** Ask the company for its page. `null` means that it planned a downgrade without one. */
async function openCheckout(request: CheckoutRequest, context: unknown): Promise<CheckoutPage | null> {
  const { order, current } = request;
  const store = getPaymentsStore(context);
  const gateway = getPaymentGateway(order.provider, context);

  try {
    const page =
      order.kind === 'downgrade' && current
        ? await gateway.scheduleDowngrade({ ...request, current })
        : await gateway.createCheckout(request);

    if (page) {
      await store.updateOrder(order.id, { providerCheckoutId: page.providerCheckoutId });
    }

    return page;
  } catch (error) {
    await markOrderFailed(order, context);
    throw error;
  }
}

/** The user must see why the company refused, so a failure to write that down only goes to the log. */
async function markOrderFailed(order: PaymentOrder, context: unknown): Promise<void> {
  try {
    await getPaymentsStore(context).updateOrder(order.id, { status: 'failed' });
  } catch (error) {
    logger.error(`Order ${order.id} failed and could not be marked: ${(error as Error).message}`);
  }
}

/**
 * Write down a downgrade the company has already made. The order comes first: it holds the price the next
 * renewal is checked against, and the plan's own mark says that the change is complete.
 */
async function finishScheduledDowngrade(
  order: PaymentOrder,
  current: SubscriptionRecord,
  context: unknown,
): Promise<PurchaseStart> {
  const store = getPaymentsStore(context);

  try {
    await store.updateOrder(order.id, { status: 'scheduled' });
    await store.updateSubscription(current.id, { pendingPlanId: order.itemId, cancelAtPeriodEnd: false });
  } catch (error) {
    getMonitor(context).alert(
      ALERT_SIGNALS.WEBHOOK_FAILURE,
      `${PROVIDER_NAMES[order.provider]} lowered the plan ${current.providerSubscriptionId} to ${order.itemId}, but ` +
        `our record does not say so. Its next payment waits for staff: ${(error as Error).message}`,
      { severity: 'critical', scope: 'payments', userId: order.userId },
    );
    throw error;
  }

  return { kind: 'scheduled', startsAt: current.currentPeriodEnd };
}
