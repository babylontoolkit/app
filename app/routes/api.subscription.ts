/**
 * Cancel the monthly plan, or keep it after all (SPEC §4.6).
 *
 *   POST /api/subscription  { action: 'cancel' | 'keep' }  → { subscription }
 *
 * `requireUser`, not `requireVerifiedUser`: someone who may no longer buy must still be able to stop paying.
 * The plan is found by the session's user, so a body cannot name somebody else's.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { describeSubscription } from '~/lib/.server/payments/billing-page';
import { changeRenewal } from '~/lib/.server/payments/manage';
import { badRequest, enforceBillingRateLimit, readBodyFields } from '~/lib/.server/payments/route-helpers';
import { requireUser } from '~/lib/.server/supabase/auth';

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    const user = await requireUser(request, context);
    await enforceBillingRateLimit(user.id);

    const { action: change } = await readBodyFields(request);

    if (change !== 'cancel' && change !== 'keep') {
      return badRequest('Choose cancel or keep.');
    }

    return json({ subscription: describeSubscription(await changeRenewal(user.id, change, context)) });
  } catch (error) {
    return errorResponse(error);
  }
}
