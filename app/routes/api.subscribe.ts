/**
 * Start a monthly plan, or move to another one (SPEC §4.6).
 *
 *   POST /api/subscribe  { planId, provider?, isPlanChange? }  → { url, orderId } or { scheduled: true, startsAt }
 *
 * The same rule as `api.checkout` and for the same reason: the client picks a PLAN ID, never a price or a
 * credit amount. `provider` only counts for a first plan; a change stays with the company of the current plan.
 *
 * Note what this does NOT do: grant anything. Credits arrive when the company says the month is paid
 * (`payments/apply-event.ts`), never when the browser comes back from the payment page.
 */
import type { ActionFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { readClientAddress } from '~/lib/.server/net/client-address';
import { startPurchase } from '~/lib/.server/payments/purchase';
import {
  answerPurchaseStart,
  badRequest,
  enforceBillingRateLimit,
  readBodyFields,
  readIdField,
} from '~/lib/.server/payments/route-helpers';
import { PAYMENT_PROVIDERS } from '~/lib/.server/payments/types';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    await enforceBillingRateLimit(user.id);

    const { planId, provider: wishedProvider, isPlanChange } = await readBodyFields(request);
    const provider = PAYMENT_PROVIDERS.find((id) => id === wishedProvider);

    if (wishedProvider != null && !provider) {
      return badRequest('We do not know that payment company.');
    }

    const start = await startPurchase(
      {
        // Server-asserted, and kept on our order. A payment can never land on another account.
        user: { id: user.id, email: user.email },
        item: { kind: 'plan', planId: readIdField(planId) },
        provider,
        isPlanChange: isPlanChange === true,
        appUrl: appUrlForRequest(request, context),
        buyerAddress: readClientAddress(request),
      },
      context,
    );

    return answerPurchaseStart(start);
  } catch (error) {
    return errorResponse(error);
  }
}
