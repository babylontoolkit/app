/**
 * Who may keep a Game Backend running: accounts with an active monthly plan (SPEC §4.19).
 *
 * This is NOT the rule of `licensing/subscriber-status.ts`. That one also accepts an account with credits
 * left, and falls back to them when the plan cannot be read. Here only a monthly plan counts, from either
 * payment company, and a failure is its own answer.
 *
 * 🔴 **A plan that cannot be read is never reported as "not subscribed".** A backend goes offline when it is
 * told "no", so a short database outage would otherwise shut down the live games of paying customers.
 */
import { readSubscriberAnswer, type SubscriberAnswer } from '~/lib/.server/payments/subscriber';
import { assertNotLocalInProduction, LOCAL_USER } from '~/lib/.server/supabase/auth';
import { createAdminClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.plan-access');

/** The answer. `unavailable` means the plan could not be checked just now. It never means "no plan". */
export type PlanAccess = 'allowed' | 'not_subscribed' | 'unavailable';

const ACCESS_BY_ANSWER: Readonly<Record<SubscriberAnswer['state'], PlanAccess>> = {
  subscribed: 'allowed',
  not_subscribed: 'not_subscribed',
  unavailable: 'unavailable',
};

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
 * Admins pass without a plan. In local mode (no platform database) there is exactly one account, the local
 * developer, and it passes without one too.
 *
 * @param userId - An account id the server established itself, never one a caller sent.
 * @param context - The Remix load context.
 * @returns `unavailable` when the profile or the plan cannot be read.
 * @throws When a production server runs without its platform database.
 */
export async function checkPlanAccess(userId: string, context: unknown): Promise<PlanAccess> {
  if (!isSupabaseConfigured(context)) {
    assertNotLocalInProduction(context);
    return userId === LOCAL_USER.id ? 'allowed' : 'not_subscribed';
  }

  try {
    if (await isAdminAccount(userId, context)) {
      return 'allowed';
    }

    const answer = await readSubscriberAnswer(userId, context);

    return ACCESS_BY_ANSWER[answer.state];
  } catch (error) {
    logger.error(`Could not check the plan of ${userId}: ${(error as Error).message}`);
    return 'unavailable';
  }
}
