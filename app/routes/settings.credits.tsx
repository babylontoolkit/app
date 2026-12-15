/**
 * Credits and billing (SPEC §4.6): the balance, the monthly plan, extra credits and what was paid.
 *
 * The payment companies send the buyer back here with `?order=<our order id>`. The page loads its data itself,
 * because only the browser knows the session.
 */
import { json, type MetaFunction } from '@remix-run/cloudflare';
import { useSearchParams } from '@remix-run/react';
import { CreditsPage } from '~/components/billing/CreditsPage';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { brand } from '~/config/brand';

const ORDER_PARAMETER = 'order';

export const meta: MetaFunction = () => [
  { title: `Credits and billing — ${brand.productName}` },
  { name: 'description', content: 'Your credits, your monthly plan and your purchases.' },
];

export const loader = () => json({});

export default function CreditsAndBilling() {
  const [searchParams, setSearchParams] = useSearchParams();

  const forgetOrder = (): void => {
    setSearchParams(
      (current) => {
        current.delete(ORDER_PARAMETER);

        return current;
      },
      { replace: true, preventScrollReset: true },
    );
  };

  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <div className="flex-1 overflow-y-auto">
        <main className="max-w-3xl mx-auto px-6 py-10 flex flex-col gap-10">
          <h1 className="text-2xl font-bold text-bolt-elements-textPrimary">Credits and billing</h1>
          <CreditsPage orderId={searchParams.get(ORDER_PARAMETER)} onResultClosed={forgetOrder} />
        </main>
      </div>
    </div>
  );
}
