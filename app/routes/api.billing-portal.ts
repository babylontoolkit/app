/**
 * Open the page where a subscriber changes their card (SPEC §4.6).
 *
 *   POST /api/billing-portal  → { url }
 *
 * The page belongs to the company of the plan, on that company's own domain: card details must never come near
 * our server. `requireUser`, not `requireVerifiedUser`, because paying for what one already has is not buying.
 * It is also what keeps this door open to someone taken off the closed-beta invite list (closed-beta-whitelist
 * decision 6): they may no longer buy, but must always be able to change their card or stop paying.
 *
 * The plan is found by the SESSION's user, never by anything the client sends. Otherwise this link would be an
 * invitation to manage someone else's billing.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { openCardPage } from '~/lib/.server/payments/manage';
import { enforceBillingRateLimit } from '~/lib/.server/payments/route-helpers';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { requireUser } from '~/lib/.server/supabase/auth';

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    const user = await requireUser(request, context);
    await enforceBillingRateLimit(user.id);

    const { url } = await openCardPage(user.id, `${appUrlForRequest(request, context)}/settings/credits`, context);

    return json({ url });
  } catch (error) {
    return errorResponse(error);
  }
}
