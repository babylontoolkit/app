/**
 * Credit balance and recent activity (SPEC §4.6, §4.6.1).
 *
 * The whole surface a credits user gets for "what is this costing me" — a balance, the plan, a history,
 * and the way to the billing page, the one place that sells anything. Deliberately NOT a model picker, a token counter, or a provider name: the promise
 * of credits mode is that none of that is your problem (§4.1).
 *
 * Renders nothing at all when there is nothing to say (local dev with billing off), rather than
 * showing a meaningless "∞".
 */
import { useStore } from '@nanostores/react';
import { useEffect, useState } from 'react';
import { formatCredits, formatDay } from '~/components/billing/format-billing';
import { classNames } from '~/utils/classNames';
import { isBlockedByClosedBeta, sessionStore } from '~/lib/stores/session';
import { CLOSED_BETA_MESSAGE } from '~/lib/auth/closed-beta';
import { creditsPanelOpenStore } from '~/lib/stores/credits-panel';
import { describeCreditShortage } from '~/lib/billing/credit-shortage';
import { compactAge, describeLedgerEntry, formatSavings, type LedgerTone } from '~/lib/billing/ledger-display';
import type { BillingPageData, LedgerHistoryRow, SubscriptionView } from '~/types/billing';

/** The headline savings figure and — inseparably — the scope it covers (`billing/ledger-view.ts`). */
interface LedgerSavings {
  savedCredits: number;
  referenceCredits: number;
  percent: number;
  comparedRows: number;
}

/** Refunds stand out (fail-loud rule 5: a refund the user cannot find might as well not exist). */
const TONE_CLASS: Record<LedgerTone, string> = {
  refund: 'text-bolt-elements-icon-success font-medium',
  credit: 'text-bolt-elements-icon-success',
  debit: 'text-bolt-elements-textSecondary',
  neutral: 'text-bolt-elements-textTertiary',
};

/** What happens to the plan next, in a few words. `null` when its record holds no date. */
function describePlanFuture(plan: SubscriptionView): string | null {
  if (plan.status === 'unpaid' || plan.status === 'paused') {
    return 'On hold';
  }

  if (plan.status === 'past_due') {
    return 'Last payment failed';
  }

  if (!plan.currentPeriodEnd) {
    return null;
  }

  const date = formatDay(plan.currentPeriodEnd);

  // First: at one company a planned change also ends the current plan, and that is not a cancellation.
  if (plan.nextPlanName) {
    return `Changes to ${plan.nextPlanName} on ${date}`;
  }

  return `${plan.cancelAtPeriodEnd ? 'Ends' : 'Renews'} on ${date}`;
}

/** The plan on one line, or why it is not there. Nothing for someone without a plan. */
function PlanSummary({ subscription }: Pick<BillingPageData, 'subscription'>) {
  if (subscription === null) {
    return null;
  }

  if (subscription === 'unavailable') {
    return <p className="text-xs text-bolt-elements-textSecondary mb-2">Your plan could not be loaded.</p>;
  }

  const future = describePlanFuture(subscription);

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs mb-2">
      <span className="text-bolt-elements-textPrimary">
        {subscription.planName}, {formatCredits(subscription.creditsPerMonth)} a month
      </span>
      {future && <span className="text-bolt-elements-textSecondary">{future}</span>}
    </div>
  );
}

/** The balance in the header. Pressing it opens the plan, the way to the billing page and recent activity. */
export function CreditsIndicator() {
  const session = useStore(sessionStore);
  const open = useStore(creditsPanelOpenStore);
  const [subscription, setSubscription] = useState<BillingPageData['subscription']>(null);
  const [history, setHistory] = useState<LedgerHistoryRow[] | null>(null);
  const [savings, setSavings] = useState<LedgerSavings | null>(null);

  // The header mounts a new indicator when a chat starts. The panel starts closed there.
  useEffect(() => () => creditsPanelOpenStore.set(false), []);

  /*
   * Resolved only when the panel is actually opened: the plan and the history are not in the session, and
   * reading them on every page load, for every user, would answer a question nobody asked.
   */
  useEffect(() => {
    if (!open) {
      return;
    }

    fetch('/api/credits')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!data) {
          return;
        }

        const payload = data as {
          subscription: BillingPageData['subscription'];
          history?: LedgerHistoryRow[];
          savings?: LedgerSavings;
        };
        setSubscription(payload.subscription);

        /*
         * Server-computed, never derived here from the rows — the same rule as the balance. The client
         * holds a page of the ledger, not the price tables, so any figure it worked out itself would be
         * a second opinion about money sitting next to the first one.
         */
        setSavings(payload.savings ?? null);

        /*
         * The ledger history (SPEC §4.6, `spec/fail-loud.md` rule 5). This response always carried it;
         * until 2026-07-25 the panel fetched it and rendered nothing — so a refund ("you have not been
         * charged") was a claim the user had no way to verify. `null` means "not loaded yet"; an empty
         * array is a real answer and renders as one.
         */
        setHistory(Array.isArray(payload.history) ? payload.history : []);
      })
      .catch(() => undefined);
  }, [open]);

  if (session.loading || !session.authenticated) {
    return null;
  }

  /*
   * BYOK users pay with their own key — a credit balance is meaningless to them, and showing one
   * would imply we are metering something we are not (§4.6.1).
   */
  if (session.pro.byokUnlocked) {
    return (
      <div className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs text-bolt-elements-textSecondary">
        <div className="i-ph:key-duotone text-sm" />
        <span>Pro — your key</span>
      </div>
    );
  }

  const { balance, balanceKnown, enforced, purchasable } = session.credits;

  /*
   * Off the invite list (closed-beta-whitelist T4): the server refuses every purchase, so the panel says why instead
   * of offering one. The way to billing stays, renamed: a plan already paid for must still be cancellable.
   */
  const closedBetaBlocked = isBlockedByClosedBeta(session);

  // A balance that could not be read says nothing, so it never counts as "out of credits".
  const shortage = enforced && balanceKnown && !closedBetaBlocked ? describeCreditShortage(balance) : null;

  const describeButton = () => {
    if (!balanceKnown) {
      return 'Your balance could not be loaded';
    }

    return enforced ? 'Credits remaining' : 'Usage (credits are not enforced on this server)';
  };

  /*
   * On a phone the brand's band (`.header-brand::before`, 340 px wide) reaches under this button and hid the
   * first digits of the balance. The same layer as the brand keeps the number whole. Only on a phone: anywhere
   * else that layer would lift the button above the dialogs.
   */
  return (
    <div className="relative max-sm:z-[998]">
      <button
        onClick={() => creditsPanelOpenStore.set(!open)}
        className={classNames(
          'flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-colors',
          'hover:bg-bolt-elements-item-backgroundActive',
          shortage
            ? 'text-bolt-elements-icon-error bg-bolt-elements-item-backgroundDanger'
            : 'text-bolt-elements-textSecondary',
        )}
        title={describeButton()}
      >
        <div className="i-ph:lightning-duotone text-sm" />
        <span className="font-medium">{balanceKnown ? formatCredits(balance) : '—'}</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 w-80 z-50 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 shadow-lg p-3">
          <div className="flex items-baseline justify-between mb-2">
            <span className="text-sm font-medium text-bolt-elements-textPrimary">
              {balanceKnown ? `${formatCredits(balance)} credits` : 'Your balance could not be loaded'}
            </span>
            {!enforced && <span className="text-[10px] text-bolt-elements-textTertiary">not enforced</span>}
          </div>

          {/*
           * WHAT THE GATEWAY LADDER HAS BEEN WORTH (§4.2a, `billing/savings.ts`).
           *
           * Sits with the BALANCE rather than down in the history, because it is the same kind of fact:
           * how much building this user has left. Credits are cost-proportional, so a cheaper gateway
           * does not widen our margin — it is purchasing power the user got for free and could not see.
           *
           * ⚠️ The scope is printed WITH the number, and a PERCENTAGE needs it more than the credits
           * figure did (owner, 2026-08-11). This covers the page of ledger rows below, not the
           * account's lifetime — and a bare percentage is a rate over an unstated set, so without
           * "last N charges" beside it a reader supplies their own denominator and it is usually the
           * wrong one. The whole value of this panel is that its numbers can be trusted.
           *
           * It is a WEIGHTED figure, not a mean of the per-row percentages: `ledger-view.ts` sums the
           * charged and reference credits across the page and divides once, so a single large build
           * counts for more than a 4-credit edit. Averaging the row percentages would let a handful of
           * trivial turns dominate the headline.
           */}
          {savings && savings.savedCredits > 0 && (
            <p className="text-[11px] text-bolt-elements-icon-success mb-2">
              Saved {formatSavings(savings)} vs full price
              <span className="text-bolt-elements-textTertiary">
                {' '}
                · last {savings.comparedRows} {savings.comparedRows === 1 ? 'charge' : 'charges'}
              </span>
            </p>
          )}

          {shortage && <p className="text-xs text-bolt-elements-icon-error mb-2">{shortage}</p>}

          <PlanSummary subscription={subscription} />

          {closedBetaBlocked && <p className="text-xs text-bolt-elements-textSecondary mb-2">{CLOSED_BETA_MESSAGE}</p>}

          {/* Not configured is a describable state, never a crash and never a dead button (§1.3). */}
          {!purchasable && !closedBetaBlocked && (
            <p className="text-xs text-bolt-elements-textTertiary mb-2">Purchasing is not configured on this server.</p>
          )}

          <a
            href="/settings/credits"
            className="flex items-center justify-between px-2 py-1.5 rounded text-xs
              bg-bolt-elements-background-depth-3 hover:bg-bolt-elements-item-backgroundActive
              text-bolt-elements-textPrimary"
          >
            {closedBetaBlocked ? 'Manage billing' : 'Credits and billing'}
            <span className="i-ph:caret-right text-bolt-elements-textSecondary" />
          </a>

          {/*
           * Recent activity — the ledger, verbatim (SPEC §4.6; `spec/fail-loud.md` rule 5).
           *
           * Server-reported rows only: the client never recomputes a balance or infers a charge
           * (the enhancer-drift lesson — the screen's numbers are the LEDGER's numbers or they are
           * nobody's). Refunds render in the success tone so "you have not been charged" is a claim
           * the user can verify in two clicks. The tooltip carries the note + running balance.
           */}
          {history !== null && (
            <div className="mt-2 pt-2 border-t border-bolt-elements-borderColor">
              <p className="text-[10px] text-bolt-elements-textTertiary uppercase tracking-wide mb-1">
                Recent activity
              </p>
              {history.length === 0 ? (
                <p className="text-[11px] text-bolt-elements-textTertiary">No activity yet.</p>
              ) : (
                <div className="max-h-44 overflow-y-auto flex flex-col gap-0.5 pr-0.5">
                  {history.map((entry) => {
                    const view = describeLedgerEntry(entry);

                    return (
                      <div
                        key={entry.id}
                        className="flex items-baseline justify-between gap-2 px-1 py-0.5 rounded text-[11px] hover:bg-bolt-elements-background-depth-3"
                        title={`${entry.note ?? view.label} — balance ${entry.balanceAfter.toLocaleString()} (${new Date(entry.createdAt).toLocaleString()})`}
                      >
                        <span className="truncate text-bolt-elements-textSecondary">
                          {view.label}
                          <span className="text-bolt-elements-textTertiary">
                            {' '}
                            · {compactAge(entry.createdAt, new Date())}
                          </span>
                        </span>
                        <span className="shrink-0 flex items-baseline gap-1.5">
                          {/*
                           * The per-turn discount, beside the charge it discounts. Its own element rather
                           * than text appended to the label, so the label keeps the `truncate` — a long
                           * label must eat itself, never the money figure next to it.
                           */}
                          {entry.savedPercent === undefined ? null : (
                            <span className="text-bolt-elements-icon-success tabular-nums">
                              saved {formatSavings({ percent: entry.savedPercent })}
                            </span>
                          )}
                          <span className={classNames('tabular-nums', TONE_CLASS[view.tone])}>{view.amount}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
