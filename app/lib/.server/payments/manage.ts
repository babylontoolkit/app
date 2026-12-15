/**
 * Cancel a plan, keep it, change its card, and stop everything when an account goes (SPEC §4.6).
 *
 * The company is always asked before our record changes. If it does not answer, the user sees that and nothing
 * looks cancelled that still charges.
 */
import { isActiveSubscriptionStatus } from '~/lib/.server/licensing/subscription-access';
import { markPlanCanceled } from './apply-event';
import { getPaymentGateway } from './gateways';
import { getPaymentsStore } from './store';
import { PurchaseRefusedError, type SubscriptionRecord } from './types';

/**
 * The plan a user can manage: the current one in every status but `canceled`, so also one on hold. When that
 * one has ended, the lower plan that is about to start, because it can still charge.
 *
 * @throws PurchaseRefusedError when there is none.
 */
async function findManagedPlan(userId: string, context: unknown): Promise<SubscriptionRecord> {
  const plans = await getPaymentsStore(context).listSubscriptions(userId);
  const current = plans.find(({ isCurrent, status }) => isCurrent && status !== 'canceled');
  const plan = current ?? findScheduledPlan(plans);

  if (!plan) {
    throw new PurchaseRefusedError('You do not have a monthly plan.', 404);
  }

  return plan;
}

/** The lower plan that waits at Xsolla. At Stripe a planned change is only a new price, so there is none. */
function findScheduledPlan(plans: SubscriptionRecord[]): SubscriptionRecord | null {
  return plans.find(({ status, stopRequestedAt }) => status === 'scheduled' && stopRequestedAt === null) ?? null;
}

/**
 * Take a planned change to a lower plan back. The current plan then renews as before. Our mark that a change is
 * planned goes last, so after a failure the same call does all of it again.
 *
 * @throws PaymentProviderError when the company does not confirm it. Our records did not change.
 */
export async function clearScheduledChange(current: SubscriptionRecord, context?: unknown): Promise<void> {
  const store = getPaymentsStore(context);
  const scheduled = findScheduledPlan(await store.listSubscriptions(current.userId));

  await getPaymentGateway(current.provider, context).cancelDowngrade(current, scheduled);

  if (scheduled) {
    await markPlanCanceled(scheduled, context);
  }

  await expireScheduledOrders(current.userId, context);
  await store.updateSubscription(current.id, { pendingPlanId: null, cancelAtPeriodEnd: false });
}

async function expireScheduledOrders(userId: string, context: unknown): Promise<void> {
  const store = getPaymentsStore(context);
  let order = await store.findScheduledDowngrade(userId);

  while (order) {
    await store.updateOrder(order.id, { status: 'expired' });
    order = await store.findScheduledDowngrade(userId);
  }
}

async function setPlanRenewal(plan: SubscriptionRecord, renews: boolean, context: unknown): Promise<void> {
  if (plan.pendingPlanId) {
    await clearScheduledChange(plan, context);
  }

  await getPaymentGateway(plan.provider, context).setRenewal(plan, renews);
  await getPaymentsStore(context).updateSubscription(plan.id, { cancelAtPeriodEnd: !renews });
}

/** Cancel one plan at its company, then in our records. */
async function cancelPlan(plan: SubscriptionRecord, context: unknown): Promise<void> {
  await getPaymentGateway(plan.provider, context).cancelNow(plan);
  await markPlanCanceled(plan, context);
}

/** End a plan without a paid month to finish, and the lower plan that would follow it. */
async function endPlanNow(plan: SubscriptionRecord, context: unknown): Promise<void> {
  const scheduled = findScheduledPlan(await getPaymentsStore(context).listSubscriptions(plan.userId));

  if (scheduled && scheduled.id !== plan.id) {
    await cancelPlan(scheduled, context);
  }

  await cancelPlan(plan, context);
  await expireScheduledOrders(plan.userId, context);
}

/**
 * Cancel the plan for the end of its paid month, or take that back. Both also take back a planned change to a
 * lower plan. A plan on hold has no paid month left, so it ends at once.
 *
 * @returns The plan as it is now.
 * @throws PurchaseRefusedError when there is no plan, or it cannot go on before the card is changed.
 * @throws PaymentProviderError when the company does not confirm it.
 */
export async function changeRenewal(
  userId: string,
  action: 'cancel' | 'keep',
  context?: unknown,
): Promise<SubscriptionRecord> {
  const store = getPaymentsStore(context);
  const plan = await findManagedPlan(userId, context);
  const isLive = isActiveSubscriptionStatus(plan.status);
  const renews = action === 'keep';

  if (renews && !isLive) {
    throw new PurchaseRefusedError('Change your card first, then your plan goes on.', 409);
  }

  if (isLive) {
    await setPlanRenewal(plan, renews, context);
  } else {
    await endPlanNow(plan, context);
  }

  return (await store.getSubscription(plan.provider, plan.providerSubscriptionId)) ?? plan;
}

/**
 * The company's own page where the user changes the card of their plan.
 *
 * @throws PurchaseRefusedError when there is no plan.
 */
export async function openCardPage(userId: string, returnUrl: string, context?: unknown): Promise<{ url: string }> {
  const plan = await findManagedPlan(userId, context);

  return getPaymentGateway(plan.provider, context).openCardPage(plan, returnUrl);
}

/**
 * Stop every plan of this user at once, also one that only ends later, and close the orders that are not paid.
 *
 * @throws Error when a company does not confirm it or the records cannot be read. The account must then stay.
 */
export async function stopAllSubscriptions(userId: string, context?: unknown): Promise<void> {
  const store = getPaymentsStore(context);
  const plans = await store.listSubscriptions(userId);

  for (const plan of plans.filter(({ status }) => status !== 'canceled')) {
    await cancelPlan(plan, context);
  }

  for (const order of await store.listOpenOrders(userId)) {
    await store.updateOrder(order.id, { status: 'expired' });
  }

  await expireScheduledOrders(userId, context);
}
