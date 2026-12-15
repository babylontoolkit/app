import { useState } from 'react';
import { CLOSED_BETA_MESSAGE } from '~/lib/auth/closed-beta';
import type { BillingPageData, PlanOffer, ProviderOffer, SubscriptionView } from '~/types/billing';
import { classNames } from '~/utils/classNames';
import { changePlanRenewal, openCompanyPage, requestCardPage, requestPlan } from './billing-requests';
import {
  BillingButton,
  BillingNote,
  BillingSection,
  ConfirmDialog,
  CreditRules,
  NotForSaleNote,
  OfferCard,
  ProblemNote,
} from './billing-ui';
import { formatCredits, formatDay, formatPrice, formatPricePerCredit } from './format-billing';
import type { BillingActions } from './use-billing-actions';

const FAILED_RENEWAL =
  "Your last payment did not go through, so this month's credits were not added. Update your card to keep your plan.";
const ON_HOLD =
  'Your plan is on hold because a payment did not go through. Change your card to go on, or cancel the plan.';

/** Action ids of what is not a plan. A plan's own id stands for buying it. */
const CARD_ACTION = 'card';
const CANCEL_ACTION = 'cancel';
const KEEP_ACTION = 'keep';

interface PlanSectionProps {
  page: BillingPageData;
  actions: BillingActions;

  /** Off the closed-beta invite list: show no plan to buy or switch to, only the plan already paid for. */
  isClosedBetaBlocked: boolean;

  /** The plan changed without a payment page. */
  onSubscriptionChanged: (subscription: SubscriptionView) => void;

  /** Load the page data again, after a change whose result only the server knows. */
  onReload: () => Promise<void>;
}

/** The monthly plan: the offers for someone without one, and everything a subscriber can do with theirs. */
export function PlanSection({ page, actions, isClosedBetaBlocked, onSubscriptionChanged, onReload }: PlanSectionProps) {
  const { subscription, rules, providers } = page;

  if (subscription === 'unavailable') {
    return (
      <BillingSection title="Monthly plan">
        <BillingNote tone="warning">We could not load your plan just now. Please reload the page.</BillingNote>
      </BillingSection>
    );
  }

  return (
    <BillingSection title={subscription ? 'Your plan' : 'Choose a monthly plan'}>
      {subscription && (
        <CurrentPlan subscription={subscription} actions={actions} onSubscriptionChanged={onSubscriptionChanged} />
      )}
      {isClosedBetaBlocked && <BillingNote tone="neutral">{CLOSED_BETA_MESSAGE}</BillingNote>}
      {!isClosedBetaBlocked &&
        (subscription?.isActive ? (
          <PlanChanges page={page} subscription={subscription} actions={actions} onReload={onReload} />
        ) : (
          <FirstPlanOffers page={page} actions={actions} />
        ))}
      {actions.problem?.area === 'plan' && <ProblemNote message={actions.problem.message} />}
      {providers.length === 0 && <NotForSaleNote />}
      <CreditRules rule={rules.plan} countries={rules.countries} />
    </BillingSection>
  );
}

/* ---------------------------------------------------------------- without a plan */

/** The plans for someone who has none, or whose plan is on hold. */
function FirstPlanOffers({ page, actions }: { page: BillingPageData; actions: BillingActions }) {
  const { plans, providers } = page;
  const [chosenProvider, setChosenProvider] = useState<ProviderOffer['id'] | undefined>(providers[0]?.id);

  const subscribe = (plan: PlanOffer): void => {
    void actions.run('plan', plan.id, async () => {
      const answer = await requestPlan({ planId: plan.id, provider: chosenProvider });

      if ('url' in answer) {
        openCompanyPage(answer.url);
        return 'leaving';
      }

      return 'done';
    });
  };

  return (
    <>
      {providers.length > 1 && (
        <ProviderChoice providers={providers} chosen={chosenProvider} onChoose={setChosenProvider} />
      )}
      <ul className="grid gap-3 sm:grid-cols-3">
        {plans.map((plan) => (
          <PlanCard
            key={plan.id}
            plan={plan}
            footer={
              providers.length > 0 && (
                <BillingButton
                  tone="primary"
                  aria-label={`Subscribe to ${plan.name}`}
                  isBusy={actions.busyAction === plan.id}
                  disabled={actions.busyAction !== null}
                  onClick={() => subscribe(plan)}
                >
                  Subscribe
                </BillingButton>
              )
            }
          />
        ))}
      </ul>
    </>
  );
}

interface ProviderChoiceProps {
  providers: ProviderOffer[];
  chosen: ProviderOffer['id'] | undefined;
  onChoose: (provider: ProviderOffer['id']) => void;
}

function ProviderChoice({ providers, chosen, onChoose }: ProviderChoiceProps) {
  return (
    <fieldset className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Pay with">
      <legend className="float-left mr-1 text-sm text-bolt-elements-textSecondary">Pay with</legend>
      {providers.map(({ id, name }) => (
        <label
          key={id}
          className={classNames(
            'flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm text-bolt-elements-textPrimary transition-colors',
            'has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-500',
            id === chosen
              ? 'border-bolt-elements-borderColorActive bg-bolt-elements-item-backgroundAccent'
              : 'border-bolt-elements-borderColor hover:bg-bolt-elements-item-backgroundActive',
          )}
        >
          <input
            type="radio"
            name="payment-company"
            value={id}
            checked={id === chosen}
            onChange={() => onChoose(id)}
            className="m-0 accent-accent-500 outline-none"
          />
          {name}
        </label>
      ))}
    </fieldset>
  );
}

function PlanCard({ plan, footer }: { plan: PlanOffer; footer: React.ReactNode }) {
  return (
    <OfferCard
      name={plan.name}
      price={formatPrice(plan.priceCents)}
      priceUnit="a month"
      credits={`${formatCredits(plan.creditsPerMonth)} credits a month`}
      pricePerCredit={formatPricePerCredit(plan.priceCents, plan.creditsPerMonth)}
      footer={footer}
    />
  );
}

/* ------------------------------------------------------------------- with a plan */

interface CurrentPlanProps {
  subscription: SubscriptionView;
  actions: BillingActions;
  onSubscriptionChanged: (subscription: SubscriptionView) => void;
}

/** The plan the user has, what happens to it next, and the buttons to change the card, stop it or keep it. */
function CurrentPlan({ subscription, actions, onSubscriptionChanged }: CurrentPlanProps) {
  const [isAskingToCancel, setIsAskingToCancel] = useState(false);
  const { planName, priceCents, creditsPerMonth, providerName, isActive, cancelAtPeriodEnd, nextPlanName } =
    subscription;
  const isEnding = cancelAtPeriodEnd && !nextPlanName;
  const paymentProblem = describePaymentProblem(subscription);
  const nextStep = describeNextStep(subscription);

  const openCard = (): void => {
    void actions.run('plan', CARD_ACTION, async () => {
      const { url } = await requestCardPage();
      openCompanyPage(url);

      return 'leaving';
    });
  };

  const changeRenewal = (change: 'cancel' | 'keep'): Promise<void> =>
    actions.run('plan', change, async () => {
      onSubscriptionChanged(await changePlanRenewal(change));

      return 'done';
    });

  const cancelPlan = async (): Promise<void> => {
    await changeRenewal('cancel');
    setIsAskingToCancel(false);
  };

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-bolt-elements-borderColorActive bg-bolt-elements-background-depth-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div>
          <h3 className="text-xl font-semibold text-bolt-elements-textPrimary">{planName}</h3>
          <p className="text-sm text-bolt-elements-textSecondary">
            {formatCredits(creditsPerMonth)} credits a month · {formatPricePerCredit(priceCents, creditsPerMonth)}
          </p>
        </div>
        <div className="sm:text-right">
          <p className="text-bolt-elements-textPrimary">
            <span className="text-xl font-semibold tabular-nums">{formatPrice(priceCents)}</span>{' '}
            <span className="text-sm text-bolt-elements-textSecondary">a month</span>
          </p>
          <p className="text-sm text-bolt-elements-textSecondary">Paid with {providerName}</p>
        </div>
      </div>
      <p className="text-sm font-medium text-bolt-elements-textPrimary empty:hidden" aria-live="polite">
        {nextStep}
      </p>
      {paymentProblem && <BillingNote tone="warning">{paymentProblem}</BillingNote>}
      <div className="flex flex-wrap gap-2">
        {(isEnding || nextPlanName) && isActive && (
          <BillingButton
            tone="primary"
            isBusy={actions.busyAction === KEEP_ACTION}
            disabled={actions.busyAction !== null}
            onClick={() => void changeRenewal('keep')}
          >
            {nextPlanName ? `Keep ${planName}` : 'Keep plan'}
          </BillingButton>
        )}
        <BillingButton
          tone={paymentProblem ? 'primary' : 'secondary'}
          isBusy={actions.busyAction === CARD_ACTION}
          disabled={actions.busyAction !== null}
          onClick={openCard}
        >
          Change card
        </BillingButton>
        {!isEnding && (
          <BillingButton disabled={actions.busyAction !== null} onClick={() => setIsAskingToCancel(true)}>
            Cancel plan
          </BillingButton>
        )}
      </div>
      {isAskingToCancel && (
        <ConfirmDialog
          title={`Cancel your ${planName} plan?`}
          description={describeCancelling(subscription)}
          confirmLabel="Cancel plan"
          tone="danger"
          isBusy={actions.busyAction === CANCEL_ACTION}
          onConfirm={() => void cancelPlan()}
          onClose={() => setIsAskingToCancel(false)}
        />
      )}
    </div>
  );
}

function describePaymentProblem({ status, isActive }: SubscriptionView): string | null {
  if (!isActive) {
    return ON_HOLD;
  }

  return status === 'past_due' ? FAILED_RENEWAL : null;
}

/**
 * What happens to the plan next, with its date. `null` when nothing is certain: for a plan on hold, and after a
 * failed renewal, when the company's date is already that of the month after.
 */
function describeNextStep(subscription: SubscriptionView): string | null {
  const { status, isActive, currentPeriodEnd, cancelAtPeriodEnd, nextPlanName } = subscription;

  if (!isActive || !currentPeriodEnd) {
    return null;
  }

  const day = formatDay(currentPeriodEnd);

  if (nextPlanName) {
    return `Changes to ${nextPlanName} on ${day}`;
  }

  if (cancelAtPeriodEnd) {
    return `Ends on ${day}`;
  }

  return status === 'past_due' ? null : `Renews on ${day}`;
}

function describeCancelling(subscription: SubscriptionView): string {
  const creditsStay = 'Credits that were already added stay until they expire.';

  if (!subscription.isActive) {
    return `Your plan ends now. ${creditsStay}`;
  }

  return `Your plan runs ${describeUntil(subscription)} and is not renewed. ${creditsStay}`;
}

/** After a failed renewal the date is that of the month nobody paid for, so it is left out. */
function describeUntil({ currentPeriodEnd, status }: SubscriptionView): string {
  return currentPeriodEnd && status !== 'past_due'
    ? `until ${formatDay(currentPeriodEnd)}`
    : 'until your paid month ends';
}

interface PlanChangesProps {
  page: BillingPageData;
  subscription: SubscriptionView;
  actions: BillingActions;
  onReload: () => Promise<void>;
}

/** The other plans. A larger one starts today; a smaller one waits until the paid month ends. */
function PlanChanges({ page, subscription, actions, onReload }: PlanChangesProps) {
  const [wishedPlan, setWishedPlan] = useState<PlanOffer | null>(null);
  const isForSale = page.providers.length > 0;
  const otherPlans = page.plans.filter(({ id }) => id !== subscription.planId);
  const isLarger = (plan: PlanOffer): boolean => plan.priceCents > subscription.priceCents;
  const hasLargestPlan = !page.plans.some(isLarger);

  const changePlan = async (plan: PlanOffer): Promise<void> => {
    let isLeaving = false;

    await actions.run('plan', plan.id, async () => {
      const answer = await requestPlan({ planId: plan.id, isPlanChange: true });

      if ('url' in answer) {
        isLeaving = true;
        openCompanyPage(answer.url);

        return 'leaving';
      }

      await onReload();

      return 'done';
    });

    if (!isLeaving) {
      setWishedPlan(null);
    }
  };

  return (
    <>
      {hasLargestPlan && <p className="text-sm text-bolt-elements-textSecondary">You have the largest plan.</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {otherPlans.map((plan) => (
          <PlanCard
            key={plan.id}
            plan={plan}
            footer={
              isForSale && (
                <PlanChangeButton
                  plan={plan}
                  isLarger={isLarger(plan)}
                  isPlanned={plan.name === subscription.nextPlanName}
                  actions={actions}
                  onPress={() => setWishedPlan(plan)}
                />
              )
            }
          />
        ))}
      </ul>
      {wishedPlan && (
        <ConfirmDialog
          title={isLarger(wishedPlan) ? `Upgrade to ${wishedPlan.name}?` : `Switch to ${wishedPlan.name}?`}
          description={describePlanChange(wishedPlan, subscription, isLarger(wishedPlan))}
          confirmLabel={isLarger(wishedPlan) ? 'Upgrade' : 'Switch to this plan'}
          tone="primary"
          isBusy={actions.busyAction === wishedPlan.id}
          onConfirm={() => void changePlan(wishedPlan)}
          onClose={() => setWishedPlan(null)}
        />
      )}
    </>
  );
}

interface PlanChangeButtonProps {
  plan: PlanOffer;
  isLarger: boolean;

  /** The user already chose this plan for the next month. */
  isPlanned: boolean;
  actions: BillingActions;
  onPress: () => void;
}

function PlanChangeButton({ plan, isLarger, isPlanned, actions, onPress }: PlanChangeButtonProps) {
  if (isPlanned) {
    return <p className="py-2 text-center text-sm text-bolt-elements-textSecondary">Your next plan</p>;
  }

  return (
    <BillingButton
      tone={isLarger ? 'primary' : 'secondary'}
      aria-label={isLarger ? `Upgrade to ${plan.name}` : `Switch to this plan: ${plan.name}`}
      disabled={actions.busyAction !== null}
      onClick={onPress}
    >
      {isLarger ? 'Upgrade' : 'Switch to this plan'}
    </BillingButton>
  );
}

function describePlanChange(plan: PlanOffer, subscription: SubscriptionView, isLarger: boolean): string {
  const price = formatPrice(plan.priceCents);
  const credits = `${formatCredits(plan.creditsPerMonth)} credits`;

  return isLarger
    ? `You pay ${price} today and get ${credits} now. Your month starts again today and your old credits stay.`
    : `Your current plan runs ${describeUntil(subscription)}. Then you pay ${price} a month for ${credits}.`;
}
