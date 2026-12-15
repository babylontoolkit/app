/**
 * "Is this user a subscriber now?" (SPEC §4.6). The only place that answers it, for both payment companies.
 *
 * There are three answers. "We cannot tell" is never reported as "no": a paying user would lose what they
 * paid for each time our database has a bad moment.
 */
import { createScopedLogger } from '~/utils/logger';
import { isActiveSubscriptionStatus } from '~/lib/.server/licensing/subscription-access';
import { getPaymentsStore } from './store';
import type { SubscriptionRecord } from './types';

const logger = createScopedLogger('subscriber');

export type SubscriberAnswer =
  | { state: 'subscribed'; subscription: SubscriptionRecord }
  | { state: 'not_subscribed' }
  | { state: 'unavailable' };

/**
 * Whether the user's current plan counts now. A plan that ends with the paid month counts until then, and so
 * does one whose last payment failed while its company still tries again. Never throws.
 */
export async function readSubscriberAnswer(userId: string, context?: unknown): Promise<SubscriberAnswer> {
  try {
    const subscription = await getPaymentsStore(context).getCurrentSubscription(userId);

    if (subscription && isActiveSubscriptionStatus(subscription.status)) {
      return { state: 'subscribed', subscription };
    }

    return { state: 'not_subscribed' };
  } catch (error) {
    logger.error(`Could not read the plan of ${userId}: ${(error as Error)?.message ?? error}`);

    return { state: 'unavailable' };
  }
}
