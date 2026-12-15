/**
 * Buy an extra pack of credits (SPEC §4.6).
 *
 *   POST /api/checkout  { packId }  → { url, orderId }
 *
 * The client picks a PACK ID and nothing else. The price and the credits come from our own list
 * (`billing/catalog.ts`), the user from the session and the company from the user's plan, so a body that also
 * names a price, credits or a country changes nothing. Packs are for subscribers only.
 */
import type { ActionFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { readClientAddress } from '~/lib/.server/net/client-address';
import { startPurchase } from '~/lib/.server/payments/purchase';
import {
  answerPurchaseStart,
  enforceBillingRateLimit,
  readBodyFields,
  readIdField,
} from '~/lib/.server/payments/route-helpers';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    await enforceBillingRateLimit(user.id);

    const { packId } = await readBodyFields(request);

    const start = await startPurchase(
      {
        // Server-asserted, and kept on our order. A payment can never land on another account.
        user: { id: user.id, email: user.email },
        item: { kind: 'pack', packId: readIdField(packId) },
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
