/**
 * Balance and ledger history (SPEC §4.6).
 *
 * The user can always see exactly where their credits went — that is the payoff of an append-only
 * ledger, and the reason a mutable counter was never an option.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireUser } from '~/lib/.server/supabase/auth';
import { getLedger } from '~/lib/.server/billing/ledger';
import { getBillingConfigSafe } from '~/lib/.server/billing/rates';
import { CREDIT_PACKS, SUBSCRIPTION_PLANS } from '~/lib/.server/billing/catalog';
import { errorResponse } from '~/lib/.server/http';
import { readActivity, readSubscriptionView } from '~/lib/.server/payments/billing-page';
import { badRequest, readBodyFields } from '~/lib/.server/payments/route-helpers';
import { availableProviders } from '~/lib/.server/payments/settings';

/** Postgres keeps dates finer than a browser does, so a date that went there and back is a little too early. */
const DATE_ROUNDING_MS = 1;

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    const user = await requireUser(request, context);

    /*
     * A READ path: the balance and the ledger history are what this route exists for, and neither
     * needs the pricing configuration. A misconfigured price variable (`getBillingConfig` refuses a
     * retired `CREATION_FLAT_CREDITS`, §4.4a) must not blank the page that shows a user where their
     * credits went — `enforced` degrades to the conservative `true` exactly as it does in `/api/me`.
     * Spending paths keep calling `getBillingConfig` and keep throwing.
     */
    const config = getBillingConfigSafe(context);

    /*
     * The plan comes from OUR record, like on the billing page. An unreadable record is `'unavailable'`, never
     * `null`: the balance still shows, and nobody with a plan is told that they have none.
     */
    const [balance, view, subscription] = await Promise.all([
      getLedger(context).balance(user.id),
      readActivity(user.id, context),
      readSubscriptionView(user.id, context),
    ]);

    return json({
      balance,
      enforced: config?.enforced ?? true,
      purchasable: availableProviders(context).length > 0,
      packs: CREDIT_PACKS.filter((p) => p.isActive),
      plans: SUBSCRIPTION_PLANS.filter((p) => p.isActive),

      subscription,
      history: view.rows,

      /*
       * WHAT THE GATEWAY LADDER IS WORTH, over the rows above (`billing/ledger-view.ts`).
       *
       * Credits are cost-proportional, so a cheaper gateway is not our margin — it is the user's pack
       * going further, and that had been completely invisible. `comparedRows` travels with the totals
       * because they cover THIS PAGE of the ledger, not the account's lifetime, and a headline number
       * without its scope is a claim the data does not support.
       */
      savings: view.savings,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Close the expiry notice (`dismiss-expiry-notice`) for every credit that ends at or before `upTo`. */
export async function action({ request, context }: ActionFunctionArgs) {
  try {
    const user = await requireUser(request, context);
    const { action: requested, upTo } = await readBodyFields(request);

    if (requested !== 'dismiss-expiry-notice') {
      return badRequest('Unknown action.');
    }

    const lastExpiry = typeof upTo === 'string' ? Date.parse(upTo) : NaN;

    if (Number.isNaN(lastExpiry)) {
      return badRequest('That date is not valid.');
    }

    await getLedger(context).dismissExpiryNotice(user.id, new Date(lastExpiry + DATE_ROUNDING_MS).toISOString());

    return json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
