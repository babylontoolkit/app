import type { BillingPageData, PackOffer, SubscriptionView } from '~/types/billing';
import { openCompanyPage, requestPack } from './billing-requests';
import { BillingButton, BillingSection, CreditRules, NotForSaleNote, OfferCard, ProblemNote } from './billing-ui';
import { formatCredits, formatPrice, formatPricePerCredit } from './format-billing';
import type { BillingActions } from './use-billing-actions';

/** What a credit costs on a plan, to compare with a pack. */
interface PlanRate {
  name: string;
  pricePerCredit: string;
}

interface PackSectionProps {
  page: BillingPageData;
  subscription: SubscriptionView;
  actions: BillingActions;
}

/** Extra credits for subscribers. Each pack shows what the same credit costs on the user's plan and on a larger one. */
export function PackSection({ page, subscription, actions }: PackSectionProps) {
  const { packs, plans, providers, rules } = page;
  const isForSale = providers.length > 0;

  const planRates: PlanRate[] = [
    {
      name: `Your ${subscription.planName} plan`,
      pricePerCredit: formatPricePerCredit(subscription.priceCents, subscription.creditsPerMonth),
    },
    ...plans
      .filter((plan) => plan.priceCents > subscription.priceCents)
      .map((plan) => ({
        name: `${plan.name} plan`,
        pricePerCredit: formatPricePerCredit(plan.priceCents, plan.creditsPerMonth),
      })),
  ];

  const buy = (pack: PackOffer): void => {
    void actions.run('pack', pack.id, async () => {
      const { url } = await requestPack(pack.id);
      openCompanyPage(url);

      return 'leaving';
    });
  };

  return (
    <BillingSection title="Extra credits">
      <p className="text-sm text-bolt-elements-textSecondary">Credits you buy once, on top of your plan.</p>
      <ul className="grid gap-3 sm:grid-cols-3">
        {packs.map((pack) => (
          <OfferCard
            key={pack.id}
            name={`${pack.name} pack`}
            price={formatPrice(pack.priceCents)}
            priceUnit="once"
            credits={`${formatCredits(pack.credits)} credits`}
            pricePerCredit={formatPricePerCredit(pack.priceCents, pack.credits)}
            footer={
              isForSale && (
                <BillingButton
                  aria-label={`Buy the ${pack.name} pack`}
                  isBusy={actions.busyAction === pack.id}
                  disabled={actions.busyAction !== null}
                  onClick={() => buy(pack)}
                >
                  Buy
                </BillingButton>
              )
            }
          >
            <PlanRates rates={planRates} />
          </OfferCard>
        ))}
      </ul>
      {actions.problem?.area === 'pack' && <ProblemNote message={actions.problem.message} />}
      {!isForSale && <NotForSaleNote />}
      <CreditRules rule={rules.pack} countries={rules.countries} />
    </BillingSection>
  );
}

function PlanRates({ rates }: { rates: PlanRate[] }) {
  return (
    <dl className="flex flex-col gap-1 border-t border-bolt-elements-borderColor pt-3 text-xs text-bolt-elements-textSecondary">
      {rates.map(({ name, pricePerCredit }) => (
        <div key={name} className="flex flex-wrap justify-between gap-x-2">
          <dt>{name}</dt>
          <dd className="tabular-nums">{pricePerCredit}</dd>
        </div>
      ))}
    </dl>
  );
}
