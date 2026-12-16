/**
 * The Shop section's Status tab (supabase-game-backend T26, D21): test or real payments, the last message Xsolla
 * sent to the payment address and the last failure, in plain words with **Replace keys** when the keys or the
 * secret are refused, and **Turn on real payments** with the checks it needs and the free-plan warning.
 *
 * Also `failedLivePaymentChecks`, the checks the kit's tables can answer, which the shop route runs again before
 * it asks the function to turn real payments on.
 */
import type { LivePaymentsCheck, ShopOverview } from '~/routes/api.projects.$projectId.backend.shop';
import { classNames } from '~/utils/classNames';
import {
  PANEL_CARD,
  PANEL_DANGER_BUTTON,
  PANEL_HEADING,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';
import { formatMoment } from './ProductsTab';

/** The mode while real payments are off (D21). */
export const TEST_MODE_TEXT = 'Test mode';

/** The mode once real payments are on. */
export const REAL_PAYMENTS_TEXT = 'Real payments';

/** What test mode means. */
export const TEST_MODE_HELP =
  "Purchases use Xsolla's test cards and nobody is charged. Test purchases stop counting once real payments are on.";

/** The Shop status when Xsolla's messages carry another secret (*Screen text*). */
export const XSOLLA_SECRET_REFUSED_TEXT =
  "Xsolla's messages are being refused: the payment address secret does not match. Paste the secret from Xsolla again.";

/** The Shop status when Xsolla refuses the API key (*Screen text*). */
export const XSOLLA_KEY_REFUSED_TEXT = 'Xsolla refused the API key. Replace the keys.';

/** The warning beside real payments on a free Supabase plan (*Screen text*). */
export const SUPABASE_FREE_PLAN_TEXT =
  'Your Supabase project is on the free plan, which pauses after a week without use. A paused project records no payments.';

/** The warning the function answers for a free Supabase plan. */
const FREE_PLAN_WARNING = 'supabase_free_plan';

/** What each check of real payments asks for. */
export const LIVE_PAYMENT_CHECK_LABELS: Readonly<Record<LivePaymentsCheck, string>> = {
  keys_work: 'Your Xsolla keys are saved and Xsolla accepts them',
  product_for_sale: 'At least one product is for sale and in step with Xsolla',
  message_received: 'Xsolla has sent a message to the payment address (make a test purchase)',
};

/** Every check, in the order the tab lists them. */
const LIVE_PAYMENT_CHECKS: readonly LivePaymentsCheck[] = ['keys_work', 'product_for_sale', 'message_received'];

/** The Xsolla failures the panel explains, with their sentence. */
const FAILURE_TEXTS: Readonly<Record<string, string>> = {
  signature: XSOLLA_SECRET_REFUSED_TEXT,
  xsolla_key_refused: XSOLLA_KEY_REFUSED_TEXT,
};

/**
 * The checks real payments need that the kit's tables can answer; the function checks the keys with Xsolla too.
 * @param overview - The shop as it is now.
 * @returns The checks that fail; empty when all pass.
 */
export function failedLivePaymentChecks(
  overview: Pick<ShopOverview, 'keys' | 'payment' | 'products'>,
): LivePaymentsCheck[] {
  const { keys, payment, products } = overview;
  const areKeysStored = keys.projectId && keys.merchantId && keys.apiKey && keys.webhookSecret;
  const isChecked: Record<LivePaymentsCheck, boolean> = {
    keys_work: areKeysStored && payment.lastFailure !== 'xsolla_key_refused',
    product_for_sale: products.some((product) => product.isForSale && product.syncState === 'in_step'),
    message_received: payment.lastMessageAt !== null,
  };

  return LIVE_PAYMENT_CHECKS.filter((check) => !isChecked[check]);
}

/**
 * The sentence of a payment failure.
 * @param failure - The failure the kit recorded.
 * @returns The sentence; an unknown failure is named as it is.
 */
export function paymentFailureText(failure: string): string {
  return FAILURE_TEXTS[failure] ?? `The last payment message failed: ${failure}.`;
}

/** The props of `StatusTab`. */
interface StatusTabProps {
  overview: ShopOverview;
  isBusy: boolean;

  /** Checks the function refused, from the last attempt to turn real payments on; `null` before one. */
  refusedChecks: readonly LivePaymentsCheck[] | null;

  /** Warnings of the last change of mode. */
  warnings: readonly string[];
  onLivePayments: (on: boolean) => void;
  onReplaceKeys: () => void;
}

/**
 * Test or real payments, the last message and failure, and the switch to real payments.
 * @param props - The shop and what the buttons do.
 * @returns The tab.
 */
export function StatusTab({
  overview,
  isBusy,
  refusedChecks,
  warnings,
  onLivePayments,
  onReplaceKeys,
}: StatusTabProps) {
  const { payment, livePayments } = overview;
  const failedChecks = refusedChecks ?? failedLivePaymentChecks(overview);
  const showsFreePlanWarning = overview.supabasePlan === 'free' || warnings.includes(FREE_PLAN_WARNING);

  return (
    <div className="flex flex-col gap-4">
      <section className={classNames(PANEL_CARD, 'flex flex-col gap-2')} aria-label="Payment mode">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={PANEL_HEADING}>Mode</h3>
          <span
            className={classNames(
              'inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold',
              livePayments
                ? 'bg-green-500/15 text-green-700 dark:text-green-300'
                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
            )}
          >
            {livePayments ? REAL_PAYMENTS_TEXT : TEST_MODE_TEXT}
          </span>
        </div>
        <p className={PANEL_TEXT}>
          {livePayments ? 'Players pay with real money. Test purchases no longer count.' : TEST_MODE_HELP}
        </p>
      </section>

      <section className={classNames(PANEL_CARD, 'flex flex-col gap-2')} aria-label="Payment address">
        <h3 className={PANEL_HEADING}>Payment address</h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-bolt-elements-textTertiary">Last message</dt>
          <dd className="text-bolt-elements-textPrimary">
            {payment.lastMessageAt === null
              ? 'None yet'
              : `${payment.lastMessageType ?? 'message'} · ${formatMoment(payment.lastMessageAt)}`}
          </dd>
          <dt className="text-bolt-elements-textTertiary">Last failure</dt>
          <dd className="text-bolt-elements-textPrimary">
            {payment.lastFailure === null ? 'None' : formatMoment(payment.lastFailureAt)}
          </dd>
        </dl>
        {payment.lastFailure !== null && (
          <div className="flex flex-col items-start gap-2 rounded-md border border-red-500/40 p-3">
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {paymentFailureText(payment.lastFailure)}
            </p>
            <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onReplaceKeys}>
              Replace keys
            </button>
          </div>
        )}
      </section>

      <section className={classNames(PANEL_CARD, 'flex flex-col gap-3')} aria-label="Real money">
        <h3 className={PANEL_HEADING}>Real money</h3>
        {livePayments ? (
          <>
            <p className={PANEL_TEXT}>Real payments are on. Turning them off sends new purchases to test mode.</p>
            <div>
              <button
                type="button"
                className={PANEL_DANGER_BUTTON}
                disabled={isBusy}
                onClick={() => onLivePayments(false)}
              >
                Back to test mode
              </button>
            </div>
          </>
        ) : (
          <>
            <ul className="flex flex-col gap-1.5">
              {LIVE_PAYMENT_CHECKS.map((check) => (
                <CheckLine
                  key={check}
                  isPassed={!failedChecks.includes(check)}
                  label={LIVE_PAYMENT_CHECK_LABELS[check]}
                />
              ))}
            </ul>
            <div>
              <button
                type="button"
                className={PANEL_PRIMARY_BUTTON}
                disabled={isBusy || failedChecks.length > 0}
                onClick={() => onLivePayments(true)}
              >
                Turn on real payments
              </button>
            </div>
          </>
        )}
        {showsFreePlanWarning && (
          <p className="text-sm text-amber-700 dark:text-amber-300">{SUPABASE_FREE_PLAN_TEXT}</p>
        )}
      </section>
    </div>
  );
}

/**
 * One check of real payments, ticked or not.
 * @param props - Whether it passes, and what it asks for.
 * @returns The line.
 */
function CheckLine({ isPassed, label }: { isPassed: boolean; label: string }) {
  return (
    <li className="flex items-center gap-2 text-sm text-bolt-elements-textPrimary">
      <span
        className={classNames(
          'text-base',
          isPassed
            ? 'i-ph:check-circle-fill text-green-600 dark:text-green-400'
            : 'i-ph:circle text-bolt-elements-textTertiary',
        )}
        aria-hidden="true"
      />
      <span>{label}</span>
      <span className="sr-only">{isPassed ? '(done)' : '(not yet)'}</span>
    </li>
  );
}
