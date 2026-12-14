/**
 * Who may keep a Game Backend running: accounts with an active monthly plan (SPEC §4.19).
 *
 * This is NOT the rule of `licensing/subscriber-status.ts`. That one also accepts an account with credits
 * left, and reads a Stripe failure as "no subscription". Here only a monthly plan counts, and a failure is
 * its own answer.
 *
 * 🔴 **A Stripe failure is never reported as "not subscribed".** A backend goes offline when it is told "no",
 * so a short Stripe outage would otherwise shut down the live games of paying customers.
 */
import { hasLiveSubscription } from '~/lib/.server/billing/stripe';
import { assertNotLocalInProduction, LOCAL_USER } from '~/lib/.server/supabase/auth';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.plan-access');

/** The answer. `unavailable` means the plan could not be checked just now. It never means "no plan". */
export type PlanAccess = 'allowed' | 'not_subscribed' | 'unavailable';

/**
 * Whether this account is a platform admin. Read by user id, because a game's backend has no session.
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
 * Decides whether an account has the plan a Game Backend needs.
 *
 * Admins pass without a Stripe call. In local mode (no platform database) there is exactly one account, the
 * local developer, and it passes without Stripe.
 *
 * @param userId - An account id the server established itself, never one a caller sent.
 * @param context - The Remix load context.
 * @returns `unavailable` when the profile or Stripe cannot be read, or Stripe is not configured.
 * @throws When a production server runs without its platform database.
 */
export async function checkPlanAccess(userId: string, context: unknown): Promise<PlanAccess> {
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
