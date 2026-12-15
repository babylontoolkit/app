import { useStore } from '@nanostores/react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { requestSignIn } from '~/lib/stores/auth-gate';
import { isBlockedByClosedBeta, refreshSession, sessionStore } from '~/lib/stores/session';
import type { BillingPageData, SubscriptionView } from '~/types/billing';
import { BalanceSection } from './BalanceSection';
import { readBillingPage } from './billing-requests';
import { BillingButton, ProblemNote } from './billing-ui';
import { CheckoutResult } from './CheckoutResult';
import { PackSection } from './PackSection';
import { PlanSection } from './PlanSection';
import { PurchaseHistory } from './PurchaseHistory';
import { useBillingActions } from './use-billing-actions';

interface CreditsPageProps {
  /** The purchase the buyer comes back from, out of `?order=`. */
  orderId: string | null;
  onResultClosed: () => void;
}

/** Credits and billing: the balance, the plan, extra credits and the history, for whoever is signed in. */
export function CreditsPage({ orderId, onResultClosed }: CreditsPageProps) {
  const session = useStore(sessionStore);
  const [hasBeenSignedIn, setHasBeenSignedIn] = useState(false);

  useEffect(() => {
    if (session.authenticated) {
      setHasBeenSignedIn(true);
    }
  }, [session.authenticated]);

  // A refresh that fails reports an empty session. That must not take away the page the user is reading.
  if (session.authenticated || (session.loadFailed && hasBeenSignedIn)) {
    return <BillingOverview orderId={orderId} onResultClosed={onResultClosed} />;
  }

  if (session.loading) {
    return <LoadingOverview />;
  }

  return session.loadFailed ? (
    <LoadFailure message="We could not load your account just now." onRetry={() => void refreshSession()} />
  ) : (
    <SignInInvitation />
  );
}

function SignInInvitation() {
  const signIn = (): void => {
    requestSignIn({ reason: 'See your credits and plan.', redirectTo: '/settings/credits' });
  };

  return (
    <div className="flex flex-col items-start gap-4">
      <p className="text-bolt-elements-textSecondary">Sign in to see your credits and plan.</p>
      <BillingButton tone="primary" onClick={signIn}>
        Sign in
      </BillingButton>
    </div>
  );
}

function LoadFailure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-4">
      <ProblemNote message={message} />
      <BillingButton onClick={onRetry}>Try again</BillingButton>
    </div>
  );
}

/** Holds the place of the balance and the plans while they load. */
function LoadingOverview() {
  const block = 'rounded-lg bg-bolt-elements-background-depth-3';

  return (
    <div role="status" aria-label="Loading your credits" className="flex flex-col gap-8 motion-safe:animate-pulse">
      <div className={`${block} h-16 w-48`} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={`${block} h-48`} />
        <div className={`${block} h-48`} />
        <div className={`${block} h-48`} />
      </div>
    </div>
  );
}

/** The billing data, and the two ways to change it here: ask the server again, or take a new plan state. */
interface BillingPageState {
  page: BillingPageData | null;
  loadError: string | null;
  reload: () => Promise<void>;
  setPage: (change: (page: BillingPageData | null) => BillingPageData | null) => void;
}

function useBillingPage(): BillingPageState {
  const [page, setPage] = useState<BillingPageData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const lastRequest = useRef(0);

  const reload = useCallback(async (): Promise<void> => {
    lastRequest.current += 1;

    const request = lastRequest.current;

    try {
      const answer = await readBillingPage();

      // An older answer may arrive last, and would show the balance from before the payment.
      if (request === lastRequest.current) {
        setPage(answer);
        setLoadError(null);
      }
    } catch (error) {
      if (request === lastRequest.current) {
        setLoadError((error as Error).message);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { page, loadError, reload, setPage };
}

function BillingOverview({ orderId, onResultClosed }: CreditsPageProps) {
  const { page, loadError, reload, setPage } = useBillingPage();

  const refreshAfterPayment = useCallback((): void => {
    void refreshSession();
    void reload();
  }, [reload]);

  /** What the result says about the plan, such as when a new one starts, is no longer true after this. */
  const showChangedPlan = (changed: SubscriptionView): void => {
    setPage((current) => current && { ...current, subscription: changed.status === 'canceled' ? null : changed });

    if (orderId) {
      onResultClosed();
    }
  };

  useReloadAfterBackButton();

  let content: ReactNode = <LoadingOverview />;

  if (page) {
    content = <BillingSections page={page} onSubscriptionChanged={showChangedPlan} onReload={reload} />;
  } else if (loadError) {
    content = <LoadFailure message={loadError} onRetry={() => void reload()} />;
  }

  return (
    <>
      {orderId && (
        <CheckoutResult
          orderId={orderId}
          nextPlanStartsAt={readPeriodEnd(page)}
          onSettled={refreshAfterPayment}
          onClose={onResultClosed}
        />
      )}
      {page && loadError && <ProblemNote message={`These numbers may be out of date. ${loadError}`} />}
      {content}
    </>
  );
}

/** The browser may bring this page back as it was left: with a busy button, and the numbers of before. */
function useReloadAfterBackButton(): void {
  useEffect(() => {
    const reloadRestoredPage = (event: PageTransitionEvent): void => {
      if (event.persisted) {
        window.location.reload();
      }
    };

    window.addEventListener('pageshow', reloadRestoredPage);

    return () => window.removeEventListener('pageshow', reloadRestoredPage);
  }, []);
}

function readPeriodEnd(page: BillingPageData | null): string | null {
  const subscription = page?.subscription;

  return subscription && subscription !== 'unavailable' ? subscription.currentPeriodEnd : null;
}

interface BillingSectionsProps {
  page: BillingPageData;
  onSubscriptionChanged: (subscription: SubscriptionView) => void;
  onReload: () => Promise<void>;
}

function BillingSections({ page, onSubscriptionChanged, onReload }: BillingSectionsProps) {
  const actions = useBillingActions();
  const { subscription } = page;

  /*
   * Off the closed-beta invite list: nothing new may be bought (the server refuses it anyway), but the plan the
   * person already pays for stays manageable — card, cancel — and the page says why the offers are gone.
   */
  const isClosedBetaBlocked = isBlockedByClosedBeta(useStore(sessionStore));

  return (
    <>
      <BalanceSection balance={page.balance} nextExpiry={page.nextExpiry} />
      <PlanSection
        page={page}
        actions={actions}
        isClosedBetaBlocked={isClosedBetaBlocked}
        onSubscriptionChanged={onSubscriptionChanged}
        onReload={onReload}
      />
      {!isClosedBetaBlocked && subscription && subscription !== 'unavailable' && subscription.isActive && (
        <PackSection page={page} subscription={subscription} actions={actions} />
      )}
      <PurchaseHistory
        purchases={page.purchases}
        activity={page.activity}
        arePurchasesKnown={subscription !== 'unavailable'}
      />
    </>
  );
}
