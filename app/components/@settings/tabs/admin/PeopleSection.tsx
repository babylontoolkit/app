/**
 * Find a person by email and change their credits (SPEC §4.10). Every change needs a reason, which stays in
 * the history of that account.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import { describeLedgerEntry } from '~/lib/billing/ledger-display';
import type { PersonView } from '~/types/admin-payments';
import type { LedgerHistoryRow, PurchaseView, SubscriptionView } from '~/types/billing';
import { classNames } from '~/utils/classNames';
import {
  ask,
  EmptyNote,
  FIELD,
  formatDay,
  formatMoney,
  ROW_BUTTON,
  ROW_BUTTON_TONES,
  SectionTitle,
  showError,
} from './admin-ui';

const PEOPLE_URL = '/api/admin/people';
const CREDITS_URL = '/api/admin/credits';

const EMAIL_FIELD_ID = 'find-person-email';
const CREDITS_FIELD_ID = 'person-credits';
const CREDITS_HINT_ID = 'person-credits-hint';
const REASON_FIELD_ID = 'person-credits-reason';

/** What the credits route puts before the reason: who made the change. */
const STAFF_PREFIX = /^admin:\S+ — /;

async function findPerson(email: string): Promise<PersonView> {
  return (await ask<{ person: PersonView }>(`${PEOPLE_URL}?email=${encodeURIComponent(email)}`)).person;
}

export function PeopleSection() {
  const [person, setPerson] = useState<PersonView>();

  const showChange = async (changed: PersonView, balanceAfter: number): Promise<void> => {
    // At once, so the old balance is not on screen when reading the person again fails.
    setPerson({ ...changed, balance: balanceAfter });

    try {
      setPerson(await findPerson(changed.email));
    } catch (error) {
      showError(error);
    }
  };

  return (
    <section>
      <SectionTitle>People</SectionTitle>
      <FindPersonForm onFound={setPerson} />
      {person && <PersonCard person={person} onCreditsChanged={(balanceAfter) => showChange(person, balanceAfter)} />}
    </section>
  );
}

function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="text-xs text-bolt-elements-textSecondary">
      {children}
    </label>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-xs text-red-600 dark:text-red-400">
      {children}
    </p>
  );
}

function FindPersonForm({ onFound }: { onFound: (person: PersonView | undefined) => void }) {
  const [email, setEmail] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [problem, setProblem] = useState<string>();

  const search = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    onFound(undefined);
    setProblem(undefined);
    setIsSearching(true);

    try {
      onFound(await findPerson(email));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The person could not be looked up.');
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <form className="mt-2 flex flex-col gap-1" onSubmit={(event) => void search(event)}>
      <FieldLabel htmlFor={EMAIL_FIELD_ID}>Email address</FieldLabel>
      <div className="flex gap-2">
        <input
          id={EMAIL_FIELD_ID}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          inputMode="email"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          className={FIELD}
        />
        <button
          type="submit"
          disabled={isSearching || email.trim() === ''}
          className={classNames(ROW_BUTTON, ROW_BUTTON_TONES.plain)}
        >
          {isSearching ? 'Looking…' : 'Find'}
        </button>
      </div>
      {problem && <Problem>{problem}</Problem>}
    </form>
  );
}

interface PersonCardProps {
  person: PersonView;
  onCreditsChanged: (balanceAfter: number) => Promise<void>;
}

function PersonCard({ person, onCreditsChanged }: PersonCardProps) {
  return (
    <div className="mt-2 flex flex-col gap-3 rounded-md border border-bolt-elements-borderColor px-3 py-3 text-bolt-elements-textSecondary">
      <div>
        <div className="text-sm text-bolt-elements-textPrimary break-words">{person.displayName}</div>
        <div className="text-xs break-all">{person.email}</div>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
        <Fact name="Email">
          {person.isEmailVerified ? (
            'Confirmed'
          ) : (
            <span className="text-red-600 dark:text-red-400">Not confirmed yet</span>
          )}
        </Fact>
        <Fact name="Balance">{person.balance.toLocaleString()} credits</Fact>
        <Fact name="Plan">{describePlan(person.subscription)}</Fact>
        {person.createdAt && <Fact name="Joined">{formatDay(person.createdAt)}</Fact>}
        {person.isAdmin && <Fact name="Role">Admin</Fact>}
      </dl>
      <ChangeCreditsForm userId={person.id} onChanged={onCreditsChanged} />
      <History title="Purchases" emptyNote="Nothing bought yet." rows={person.purchases.map(describePurchase)} />
      <History
        title="Credit history"
        emptyNote="No credits added or used yet."
        rows={person.activity.map(describeRow)}
      />
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-bolt-elements-textTertiary">{name}</dt>
      <dd className="text-bolt-elements-textPrimary break-words">{children}</dd>
    </>
  );
}

function describePlan(subscription: PersonView['subscription']): string {
  if (subscription === null) {
    return 'No plan';
  }

  if (subscription === 'unavailable') {
    return 'The plan could not be read. Find this person again in a moment.';
  }

  const { planName, providerName, creditsPerMonth, priceCents } = subscription;
  const price = formatMoney(priceCents, 'USD');

  return (
    `${planName} at ${providerName}, ${creditsPerMonth.toLocaleString()} credits a month for ${price}. ` +
    describePlanState(subscription)
  );
}

function describePlanState(subscription: SubscriptionView): string {
  const { status, isActive, cancelAtPeriodEnd, currentPeriodEnd, nextPlanName } = subscription;

  if (!isActive) {
    return 'On hold because a payment did not go through.';
  }

  if (status === 'past_due') {
    return 'The last payment did not go through.';
  }

  const periodEnd = currentPeriodEnd ? `on ${formatDay(currentPeriodEnd)}` : 'when the paid month ends';

  if (cancelAtPeriodEnd) {
    return `Ends ${periodEnd}.`;
  }

  return nextPlanName ? `Changes to ${nextPlanName} ${periodEnd}.` : `Renews ${periodEnd}.`;
}

interface ChangeCreditsFormProps {
  userId: string;
  onChanged: (balanceAfter: number) => Promise<void>;
}

function ChangeCreditsForm({ userId, onChanged }: ChangeCreditsFormProps) {
  const [credits, setCredits] = useState('');
  const [reason, setReason] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<string>();

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setProblem(undefined);
    setIsSaving(true);

    try {
      const change = { userId, delta: Number(credits), note: reason };
      const { balanceAfter } = await ask<{ balanceAfter: number }>(CREDITS_URL, change);

      setCredits('');
      setReason('');
      toast.success(`Saved. The balance is now ${balanceAfter.toLocaleString()} credits.`);
      await onChanged(balanceAfter);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The credits were not changed.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form className="flex flex-col gap-1" onSubmit={(event) => void save(event)}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex w-32 flex-col gap-1">
          <FieldLabel htmlFor={CREDITS_FIELD_ID}>Credits</FieldLabel>
          <input
            id={CREDITS_FIELD_ID}
            value={credits}
            onChange={(event) => setCredits(event.target.value)}
            aria-describedby={CREDITS_HINT_ID}
            autoComplete="off"
            className={FIELD}
          />
        </div>
        <div className="flex min-w-40 flex-1 flex-col gap-1">
          <FieldLabel htmlFor={REASON_FIELD_ID}>Reason</FieldLabel>
          <input
            id={REASON_FIELD_ID}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            autoComplete="off"
            className={FIELD}
          />
        </div>
        <button
          type="submit"
          disabled={isSaving || credits.trim() === '' || reason.trim() === ''}
          className={classNames(ROW_BUTTON, ROW_BUTTON_TONES.plain, 'py-2')}
        >
          {isSaving ? 'Saving…' : 'Save'}
        </button>
      </div>
      <p id={CREDITS_HINT_ID} className="text-xs text-bolt-elements-textTertiary">
        A minus sign takes credits away. The reason is kept with the change.
      </p>
      {problem && <Problem>{problem}</Problem>}
    </form>
  );
}

/** One line of a list: what happened, details beside it, and when. */
interface HistoryLine {
  id: string;
  amount: string;
  text: string;

  /** More about it, under the mouse. */
  hint?: string;
  date: string;
  link?: { url: string; label: string };
}

function describePurchase(purchase: PurchaseView): HistoryLine {
  const { id, title, credits, paidCents, currency, refundedCents, providerName, receiptUrl, createdAt } = purchase;
  const price = formatMoney(paidCents, currency);
  const refund = refundedCents > 0 ? `, ${formatMoney(refundedCents, currency)} refunded` : '';

  return {
    id,
    amount: `+${credits.toLocaleString()}`,
    text: `${title} · ${price} at ${providerName}${refund}`,
    date: createdAt,
    ...(receiptUrl ? { link: { url: receiptUrl, label: `Receipt for ${title}` } } : {}),
  };
}

function describeRow(row: LedgerHistoryRow): HistoryLine {
  const { label, amount } = describeLedgerEntry(row);
  const reason = row.note?.replace(STAFF_PREFIX, '');

  return {
    id: row.id,
    amount,
    text: reason ? `${label} · ${reason}` : label,
    hint: `${row.note ?? label} · balance ${row.balanceAfter.toLocaleString()}`,
    date: row.createdAt,
  };
}

function History({ title, emptyNote, rows }: { title: string; emptyNote: string; rows: HistoryLine[] }) {
  return (
    <div>
      <h4 className="text-[10px] text-bolt-elements-textTertiary uppercase tracking-wide">{title}</h4>
      {rows.length === 0 ? (
        <EmptyNote>{emptyNote}</EmptyNote>
      ) : (
        <ul className="max-h-56 overflow-y-auto">
          {rows.map(({ id, amount, text, hint, date, link }) => (
            <li
              key={id}
              title={hint}
              className="flex flex-wrap items-baseline justify-between gap-x-3 py-1 text-xs border-b border-bolt-elements-borderColor/50 last:border-0"
            >
              <span className="min-w-0 break-words">
                <span className="text-bolt-elements-textPrimary">{amount}</span> · {text}
              </span>
              <span className="flex shrink-0 items-baseline gap-2 text-bolt-elements-textTertiary">
                {link && (
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={link.label}
                    className="underline hover:text-bolt-elements-textPrimary"
                  >
                    Receipt
                  </a>
                )}
                {new Date(date).toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
