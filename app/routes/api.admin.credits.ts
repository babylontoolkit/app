/**
 * Admin credit adjustments (SPEC §4.6, §4.10).
 *
 *   POST /api/admin/credits  { userId, delta, note }  → append an adjustment to a user's ledger
 *
 * `delta` is a whole number, and `note` says why in at least 3 characters.
 *
 * Admin-only. For manual grants (a goodwill top-up) and manual refunds (a support case). It goes
 * through the SAME append-only ledger as every other credit movement (`reason: 'adjustment'`) — never
 * a direct balance write, because the balance is DERIVED and there is no counter to poke (§4.6,
 * spec/billing.md). The adjustment is auditable forever, with the admin's note attached.
 *
 * `adjustment` is one of the two reasons allowed to drive a balance negative (the other is
 * `generation`) — a support refund that a later generation already spent must not be blocked by the
 * balance it would leave. The ledger enforces that rule; this route just names the reason correctly.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { requireAdmin } from '~/lib/.server/supabase/auth';
import { getLedger } from '~/lib/.server/billing/ledger';
import { errorResponse } from '~/lib/.server/http';
import { badRequest, readBodyFields } from '~/lib/.server/payments/route-helpers';

const MIN_REASON_LENGTH = 3;

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    const admin = await requireAdmin(request, context);

    const { userId, delta, note } = await readBodyFields(request);

    if (typeof userId !== 'string' || !userId) {
      return badRequest('Need a userId.');
    }

    if (typeof delta !== 'number' || !Number.isSafeInteger(delta) || delta === 0) {
      return badRequest('Type a whole number of credits, and not 0.');
    }

    const reason = typeof note === 'string' ? note.trim() : '';

    if (reason.length < MIN_REASON_LENGTH) {
      return badRequest('Say why. The reason is kept with the change.');
    }

    const entry = await getLedger(context).append({
      userId,
      delta,
      reason: 'adjustment',

      // Who did it and why — the audit trail a manual credit movement must carry.
      note: `admin:${admin.id} — ${reason}`,
    });

    return json({ ok: true, balanceAfter: entry.balanceAfter });
  } catch (error) {
    return errorResponse(error);
  }
}
