/**
 * Who may run a game server: paying subscribers (SPEC §4.19).
 *
 * This is NOT the rule of `licensing/subscriber-status.ts`. That one also accepts an account with credits
 * left, and reads a Stripe failure as "no subscription". Here only a monthly plan counts, and a failure is
 * its own answer.
 *
 * 🔴 **A Stripe failure is never reported as "not subscribed".** A running game server stops when it is told
 * "no", so a short Stripe outage would otherwise shut down the live games of paying customers.
 */
import { hasLiveSubscription } from '~/lib/.server/billing/stripe';
import { assertNotLocalInProduction, LOCAL_USER } from '~/lib/.server/supabase/auth';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import type { GameServerAccess } from '~/types/game-server-tokens';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-servers.subscriber-access');

/** Shown to someone without an active plan. */
export const SUBSCRIPTION_REQUIRED_MESSAGE =
  'Running a game server needs an active monthly plan. Choose one in the App Builder, then try again.';

/** Shown when the plan could not be checked. */
export const SUBSCRIPTION_UNAVAILABLE_MESSAGE = 'We could not check your plan just now. Please try again in a moment.';

/**
 * Whether this account is a platform admin. Read by user id, because a game server has no session.
 *
 * @throws When the profile cannot be read.
 */
async function isAdminAccount(userId: string, context: unknown): Promise<boolean> {
  const client = await createAdminClient(context);
  const { data, error } = await client.from('profiles').select('is_admin').eq('id', userId).maybeSingle();

  if (error) {
    throw new Error(`Failed to read profiles: ${error.message}`);
  }

  return data?.is_admin === true;
}

/**
 * Decides whether an account may create a game server token and receive leases.
 *
 * Admins pass without a Stripe call. In local mode (no platform database) there is exactly one account, the
 * local developer, and it passes without Stripe.
 *
 * @param userId - An account id the server established itself, from a session or a stored token.
 * @param context - The Remix load context.
 * @returns `unavailable` when the profile or Stripe cannot be read, or Stripe is not configured.
 * @throws When a production server runs without its platform database.
 */
export async function checkGameServerAccess(userId: string, context: unknown): Promise<GameServerAccess> {
  if (!isSupabaseConfigured(context)) {
    assertNotLocalInProduction(context);
    return userId === LOCAL_USER.id ? 'allowed' : 'not_subscribed';
  }

  try {
    const isAllowed = (await isAdminAccount(userId, context)) || (await hasLiveSubscription(userId, context));
    return isAllowed ? 'allowed' : 'not_subscribed';
  } catch (error) {
    logger.error(`Could not check the plan of ${userId}: ${(error as Error).message}`);
    return 'unavailable';
  }
}
