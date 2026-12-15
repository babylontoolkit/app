/**
 * How a purchase is doing, for the page a buyer comes back to (SPEC §4.6).
 *
 *   GET /api/orders/:orderId  → OrderView
 *
 * An unknown order, an id that cannot be one, and somebody else's order get the same 404, so nobody can find
 * out which orders exist.
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { describeOrder } from '~/lib/.server/payments/billing-page';
import { getPaymentsStore } from '~/lib/.server/payments/store';
import { NotFoundError } from '~/lib/.server/projects/ownership';
import { requireUser } from '~/lib/.server/supabase/auth';

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  try {
    const user = await requireUser(request, context);
    const order = await getPaymentsStore(context).getOrder(params.orderId ?? '');

    if (order?.userId !== user.id) {
      throw new NotFoundError();
    }

    return json(describeOrder(order));
  } catch (error) {
    return errorResponse(error);
  }
}
