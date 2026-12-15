/**
 * Everything the credits and billing page shows (SPEC §4.6).
 *
 *   GET /api/billing  → BillingPageData
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { buildBillingPage } from '~/lib/.server/payments/billing-page';
import { requireUser } from '~/lib/.server/supabase/auth';

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    const user = await requireUser(request, context);

    return json(await buildBillingPage(user.id, context));
  } catch (error) {
    return errorResponse(error);
  }
}
