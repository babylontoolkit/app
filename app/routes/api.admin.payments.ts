/**
 * Payments for staff (SPEC §4.6, §4.10).
 *
 *   GET  /api/admin/payments  → the companies, the payments to check, refunds without a payment, email, credit ages
 *   POST /api/admin/payments  { paymentId, action: 'credit', email, kind, itemId }  → credit a checked payment
 *   POST /api/admin/payments  { paymentId, action: 'dismiss' }                      → close it without credits
 *
 * Admin-only. What a payment gives comes from our own list and records (`creditReviewedPayment`), never from
 * this body.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { findPersonId, readPaymentsOverview } from '~/lib/.server/payments/admin-view';
import { creditReviewedPayment, dismissPayment } from '~/lib/.server/payments/apply-event';
import { badRequest, readBodyFields, readIdField } from '~/lib/.server/payments/route-helpers';
import { requireAdmin } from '~/lib/.server/supabase/auth';

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireAdmin(request, context);

    return json(await readPaymentsOverview(context));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const body = await readBodyFields(request);
    const paymentId = readIdField(body.paymentId);

    if (body.action === 'dismiss') {
      return json({ payment: await dismissPayment(paymentId, context) });
    }

    if (body.action !== 'credit') {
      return badRequest('Need a paymentId and an action (credit|dismiss).');
    }

    const { kind } = body;
    const itemId = readIdField(body.itemId);

    if ((kind !== 'plan' && kind !== 'pack') || !itemId) {
      return badRequest('Choose what was bought.');
    }

    const userId = await findPersonId(body.email, context);

    if (!userId) {
      return json({ error: true, message: 'There is no account with this email address.' }, { status: 404 });
    }

    return json({ payment: await creditReviewedPayment({ paymentId, userId, item: { kind, itemId } }, context) });
  } catch (error) {
    return errorResponse(error);
  }
}
