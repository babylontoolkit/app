import { describeCreditShortage } from '~/lib/billing/credit-shortage';
import type { ExpiryView } from '~/types/billing';
import { BillingNote, BillingSection } from './billing-ui';
import { formatCredits, formatDay } from './format-billing';

/** How many credits the user has, why that stops them when it does, and which credits go next. */
export function BalanceSection({ balance, nextExpiry }: { balance: number; nextExpiry: ExpiryView | null }) {
  const shortage = describeCreditShortage(balance);

  return (
    <BillingSection title="Balance">
      <div>
        <p className="flex items-baseline gap-2 text-bolt-elements-textPrimary">
          <span className="text-4xl font-bold tabular-nums">{formatCredits(balance)}</span>
          <span className="text-bolt-elements-textSecondary">credits</span>
        </p>
        {nextExpiry && (
          <p className="mt-1 text-sm text-bolt-elements-textSecondary">
            {formatCredits(nextExpiry.credits)} credits expire on {formatDay(nextExpiry.expiresAt)}
          </p>
        )}
      </div>
      {shortage && <BillingNote tone="warning">{shortage}</BillingNote>}
    </BillingSection>
  );
}
