import { useState } from 'react';
import { describeLedgerEntry, type LedgerTone } from '~/lib/billing/ledger-display';
import type { LedgerHistoryRow, PurchaseView } from '~/types/billing';
import { classNames } from '~/utils/classNames';
import { BillingButton, BillingSection, FOCUS_RING } from './billing-ui';
import { formatCredits, formatDay, formatPrice } from './format-billing';

/** How many rows of the activity are shown before the user asks for all of them. */
const FIRST_ACTIVITY_ROWS = 10;

/** Reasons whose note is written for people, like the name of a plan. Other notes are technical. */
const NOTED_REASONS: ReadonlySet<string> = new Set(['purchase', 'grant']);

const LIST =
  'divide-y divide-bolt-elements-borderColor rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2';
const ROW = 'flex items-start justify-between gap-4 px-4 py-3 text-sm';

const AMOUNT_TONES: Record<LedgerTone, string> = {
  refund: 'text-green-700 dark:text-green-400',
  credit: 'text-green-700 dark:text-green-400',
  debit: 'text-bolt-elements-textPrimary',
  neutral: 'text-bolt-elements-textSecondary',
};

interface PurchaseHistoryProps {
  purchases: PurchaseView[];
  activity: LedgerHistoryRow[];

  /** `false` when the payment records were down, so an empty list says nothing. */
  arePurchasesKnown: boolean;
}

/** What was paid, and below it every change of the balance. */
export function PurchaseHistory({ purchases, activity, arePurchasesKnown }: PurchaseHistoryProps) {
  return (
    <>
      <BillingSection title="Purchases">
        {purchases.length > 0 ? (
          <ul className={LIST}>
            {purchases.map((purchase) => (
              <PurchaseRow key={purchase.id} purchase={purchase} />
            ))}
          </ul>
        ) : (
          <EmptyText>
            {arePurchasesKnown ? 'No purchases yet.' : 'We could not load your purchases just now.'}
          </EmptyText>
        )}
      </BillingSection>
      <BillingSection title="Credit activity">
        {activity.length > 0 ? <ActivityList activity={activity} /> : <EmptyText>No activity yet.</EmptyText>}
      </BillingSection>
    </>
  );
}

function EmptyText({ children }: { children: string }) {
  return <p className="text-sm text-bolt-elements-textSecondary">{children}</p>;
}

function PurchaseRow({ purchase }: { purchase: PurchaseView }) {
  const { title, credits, paidCents, refundedCents, currency, providerName, receiptUrl, createdAt } = purchase;

  return (
    <li className={ROW}>
      <div className="min-w-0">
        <p className="font-medium text-bolt-elements-textPrimary">{title}</p>
        <p className="text-bolt-elements-textSecondary">
          {formatDay(createdAt)} · {formatCredits(credits)} credits · {providerName}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="font-medium tabular-nums text-bolt-elements-textPrimary">{formatPrice(paidCents, currency)}</p>
        {refundedCents > 0 && (
          <p className="tabular-nums text-bolt-elements-textSecondary">
            Refunded {formatPrice(refundedCents, currency)}
          </p>
        )}
        {receiptUrl && (
          <a
            href={receiptUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={`Receipt for ${title}, ${formatDay(createdAt)}`}
            className={classNames('rounded-sm text-bolt-elements-item-contentAccent hover:underline', FOCUS_RING)}
          >
            Receipt
          </a>
        )}
      </div>
    </li>
  );
}

function ActivityList({ activity }: { activity: LedgerHistoryRow[] }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const rows = isExpanded ? activity : activity.slice(0, FIRST_ACTIVITY_ROWS);

  return (
    <>
      <ul className={LIST}>
        {rows.map((entry) => (
          <ActivityRow key={entry.id} entry={entry} />
        ))}
      </ul>
      {rows.length < activity.length && (
        <BillingButton className="self-start" onClick={() => setIsExpanded(true)}>
          Show all activity
        </BillingButton>
      )}
    </>
  );
}

function ActivityRow({ entry }: { entry: LedgerHistoryRow }) {
  const { label, amount, tone } = describeLedgerEntry(entry);

  return (
    <li className={ROW}>
      <div className="min-w-0">
        <p className="text-bolt-elements-textPrimary">{label}</p>
        <p className="break-words text-bolt-elements-textSecondary">
          {formatDay(entry.createdAt)}
          {entry.note && NOTED_REASONS.has(entry.reason) && ` · ${entry.note}`}
        </p>
      </div>
      <div className="shrink-0 text-right tabular-nums">
        <p className={classNames('font-medium', AMOUNT_TONES[tone])}>{amount}</p>
        <p className="text-bolt-elements-textSecondary">Balance {formatCredits(entry.balanceAfter)}</p>
      </div>
    </li>
  );
}
