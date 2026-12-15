/**
 * The way on for someone who is out of credits (SPEC §4.6).
 *
 * What fits depends on the plan: extra credits are only for people with a plan, so someone without one is
 * led to the plans. Everything opens in a new tab, so the open project stays where it is.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@nanostores/react';
import { CLOSED_BETA_MESSAGE } from '~/lib/auth/closed-beta';
import { isBlockedByClosedBeta, refreshSession, sessionStore } from '~/lib/stores/session';
import type { BillingPageData } from '~/types/billing';
import { classNames } from '~/utils/classNames';
import { formatCredits } from './format-billing';

/** The part of `GET /api/credits` this needs. */
interface CreditsAnswer extends Pick<BillingPageData, 'balance' | 'subscription' | 'plans'> {
  /** Whether any payment company is on. */
  purchasable: boolean;
}

/** What to offer when the answer itself is missing: the page, and no claim about the plan. */
const UNREADABLE_ANSWER: CreditsAnswer = { balance: 0, subscription: 'unavailable', plans: [], purchasable: true };

/** Reads the balance, the plan and what is for sale. A failed read is an answer of its own. */
async function readCredits(): Promise<CreditsAnswer> {
  try {
    const response = await fetch('/api/credits');

    return response.ok ? ((await response.json()) as CreditsAnswer) : UNREADABLE_ANSWER;
  } catch {
    return UNREADABLE_ANSWER;
  }
}

/** The links that fit this person, the most useful one first. Empty when nothing can be bought. */
function chooseLinks({ subscription, plans, purchasable }: CreditsAnswer): string[] {
  if (!purchasable) {
    return [];
  }

  // "See the plans" would tell a subscriber that they have no plan.
  if (subscription === 'unavailable') {
    return ['Credits and billing'];
  }

  if (!subscription?.isActive) {
    return ['See the plans'];
  }

  const hasLargerPlan = plans.some((plan) => plan.creditsPerMonth > subscription.creditsPerMonth);

  return hasLargerPlan ? ['Buy extra credits', 'Upgrade your plan'] : ['Buy extra credits'];
}

/** Asks for the new balance each time the person comes back to this tab, which is when they may have paid. */
function useRefreshOnReturn() {
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshSession();
      }
    };

    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => document.removeEventListener('visibilitychange', refreshWhenVisible);
  }, []);
}

/** Links to the billing page, replaced by the new balance once credits have arrived. */
export function OutOfCreditsActions() {
  const session = useStore(sessionStore);
  const { credits } = session;
  const [answer, setAnswer] = useState<CreditsAnswer | null>(null);

  useRefreshOnReturn();

  useEffect(() => {
    void readCredits().then(setAnswer);
  }, []);

  if (!answer) {
    return null;
  }

  /*
   * Compared with the balance at the refusal, not only with zero: a project can cost more than what is left,
   * and those few credits are no reason to say "go on".
   */
  const hasNewCredits = credits.balanceKnown && credits.balance > 0 && credits.balance > answer.balance;

  if (hasNewCredits) {
    return (
      <p role="status" className="w-full text-sm font-medium text-green-700 dark:text-green-400">
        You have {formatCredits(credits.balance)} credits. You can go on.
      </p>
    );
  }

  // Off the closed-beta invite list, every purchase would be refused: say why instead of offering one.
  if (isBlockedByClosedBeta(session)) {
    return <p className="w-full text-sm text-bolt-elements-textSecondary">{CLOSED_BETA_MESSAGE}</p>;
  }

  return (
    <>
      {chooseLinks(answer).map((label, index) => (
        <a
          key={label}
          href="/settings/credits"
          target="_blank"
          rel="noopener noreferrer"
          className={classNames(
            'px-2 py-1.5 rounded-md text-sm font-medium transition-colors',
            index === 0
              ? 'bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text hover:bg-bolt-elements-button-primary-backgroundHover'
              : 'bg-bolt-elements-button-secondary-background text-bolt-elements-button-secondary-text hover:bg-bolt-elements-button-secondary-backgroundHover',
          )}
        >
          {label}
        </a>
      ))}
    </>
  );
}
