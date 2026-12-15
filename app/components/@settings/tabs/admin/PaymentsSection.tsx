/**
 * Payments for staff (SPEC §4.6, §4.10): which companies are on, the payments that were not credited and why,
 * refunds that fit no payment, whether email goes out, and how long credits last.
 */
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import { ConfirmGameDialog } from '~/components/projects/ConfirmGameDialog';
import type {
  CreditableItem,
  EmailProblem,
  PaymentsOverview,
  PaymentToCheck,
  ProviderStatusView,
  UnmatchedRefund,
} from '~/types/admin-payments';
import { classNames } from '~/utils/classNames';
import {
  ask,
  EmptyNote,
  FIELD,
  formatMoney,
  ROW,
  ROW_BUTTON,
  ROW_BUTTON_TONES,
  RowButton,
  SectionTitle,
  showError,
} from './admin-ui';

const PAYMENTS_URL = '/api/admin/payments';

/** Refunds arrive without their currency. Everything we sell is priced in this one. */
const OUR_CURRENCY = 'USD';

const DANGER_TEXT = 'text-red-600 dark:text-red-400';

/** Who bought what, as staff found out. */
interface ReviewedChoice {
  email: string;
  kind: CreditableItem['kind'];
  itemId: string;
}

export function PaymentsSection() {
  const [overview, setOverview] = useState<PaymentsOverview>();
  const [problem, setProblem] = useState<string>();

  /** The payment the open question is about. */
  const [paymentToStop, setPaymentToStop] = useState<PaymentToCheck>();

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setOverview(await ask<PaymentsOverview>(PAYMENTS_URL));
      setProblem(undefined);
    } catch (error) {
      // What is on screen stays, but nobody should take it for the state of now.
      setProblem(error instanceof Error ? error.message : 'The payments could not be read.');
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);

  const apply = async (payment: PaymentToCheck, choice: ReviewedChoice): Promise<void> => {
    try {
      const body = { paymentId: payment.id, action: 'credit', ...choice };
      const { payment: credited } = await ask<{ payment: { credits: number } }>(PAYMENTS_URL, body);

      toast.success(`Applied. ${credited.credits.toLocaleString()} credits were added for ${choice.email}.`);
    } catch (error) {
      showError(error);
    }

    // Also after a refusal, which often means that this list is out of date.
    await refresh();
  };

  /** @throws A sentence, for the dialog to show. */
  const dismiss = async (payment: PaymentToCheck, doneMessage: string): Promise<void> => {
    try {
      await ask(PAYMENTS_URL, { paymentId: payment.id, action: 'dismiss' });
      setPaymentToStop(undefined);
      toast.success(doneMessage);
    } finally {
      await refresh();
    }
  };

  const startDismissal = async (payment: PaymentToCheck): Promise<void> => {
    if (payment.dismissLabel === 'Dismiss and stop the plan') {
      setPaymentToStop(payment);
      return;
    }

    try {
      await dismiss(payment, payment.dismissLabel === 'Mark as seen' ? 'Marked as seen.' : 'Payment dismissed.');
    } catch (error) {
      showError(error);
    }
  };

  return (
    <>
      <section>
        <SectionTitle>Payments</SectionTitle>
        {problem && (
          <p role="alert" className={classNames('mt-2 text-sm', DANGER_TEXT)}>
            {problem}
          </p>
        )}
        {!overview && !problem && <EmptyNote>Loading…</EmptyNote>}
        {overview && (
          <List>
            {overview.providers.map((provider) => (
              <ProviderRow key={provider.id} provider={provider} />
            ))}
          </List>
        )}
      </section>

      {overview && (
        <>
          <section>
            <SectionTitle>Payments to check</SectionTitle>
            {overview.toCheck.length === 0 ? (
              <EmptyNote>No payment needs a check.</EmptyNote>
            ) : (
              <List>
                {overview.toCheck.map((payment) => (
                  <PaymentRow
                    key={payment.id}
                    payment={payment}
                    items={overview.items}
                    onApply={(choice) => apply(payment, choice)}
                    onDismiss={() => startDismissal(payment)}
                  />
                ))}
              </List>
            )}
          </section>

          <section>
            <SectionTitle>Refunds without a payment</SectionTitle>
            {overview.unmatchedRefunds.length === 0 ? (
              <EmptyNote>Every refund belongs to a payment we know.</EmptyNote>
            ) : (
              <List>
                {overview.unmatchedRefunds.map((refund) => (
                  <RefundRow key={refund.id} refund={refund} />
                ))}
              </List>
            )}
          </section>

          <EmailSection email={overview.email} />
          <AgesSection ages={overview.ages} />
        </>
      )}

      {paymentToStop && (
        <ConfirmGameDialog
          title={`Stop the plan of this payment at ${paymentToStop.provider}?`}
          confirmLabel="Dismiss and stop the plan"
          busyLabel="Stopping…"
          failureTitle="The plan was not stopped"
          onConfirm={() => dismiss(paymentToStop, 'Payment dismissed, and its plan was stopped.')}
          onClose={() => setPaymentToStop(undefined)}
        >
          This plan stops at the company and nothing is refunded. Go on?
        </ConfirmGameDialog>
      )}
    </>
  );
}

function List({ children }: { children: ReactNode }) {
  return <ul className="mt-2 flex flex-col gap-2">{children}</ul>;
}

/* ------------------------------------------------------------------- companies */

const STATE_WORDS = { off: 'Off', test: 'Test mode', live: 'Live' };

function describeState({ state, missing }: ProviderStatusView): string {
  return state === 'incomplete' ? `Not finished: ${missing.join(', ')}` : STATE_WORDS[state];
}

/** A company that is on and silent is normal: nobody bought anything yet. */
function describeLastMessage({ state, lastMessageAt }: ProviderStatusView): string | null {
  if (lastMessageAt) {
    return `Last message ${new Date(lastMessageAt).toLocaleString()}`;
  }

  return state === 'off' ? null : 'No message yet';
}

function ProviderRow({ provider }: { provider: ProviderStatusView }) {
  const lastMessage = describeLastMessage(provider);

  return (
    <li className={ROW}>
      <div className="flex-1 min-w-40">
        <div className="text-sm text-bolt-elements-textPrimary">{provider.name}</div>
        <div className="text-xs break-words">{describeState(provider)}</div>
        {provider.problem && <div className={classNames('text-xs', DANGER_TEXT)}>{provider.problem}</div>}
      </div>
      {lastMessage && <div className="text-xs text-bolt-elements-textTertiary">{lastMessage}</div>}
    </li>
  );
}

/* ----------------------------------------------------------- payments to check */

interface PaymentRowProps {
  payment: PaymentToCheck;
  items: CreditableItem[];
  onApply: (choice: ReviewedChoice) => Promise<void>;
  onDismiss: () => Promise<void>;
}

function PaymentRow({ payment, items, onApply, onDismiss }: PaymentRowProps) {
  const [isChoosing, setIsChoosing] = useState(false);
  const { title, reference, canApply, dismissLabel } = payment;

  const facts = [
    payment.email ?? 'Unknown buyer',
    payment.country ?? 'No country',
    ...(payment.isTest ? ['Test payment'] : []),
    new Date(payment.createdAt).toLocaleString(),
  ];

  return (
    <li className={ROW}>
      <div className="flex-1 min-w-40">
        <div className="text-sm text-bolt-elements-textPrimary break-words">
          {title} · {formatMoney(payment.paidCents, payment.currency)} at {payment.provider}
        </div>
        <div className="text-xs break-words">{payment.reason}</div>
        <div className="text-xs text-bolt-elements-textTertiary break-words">{facts.join(' · ')}</div>
        <div className="text-xs text-bolt-elements-textTertiary break-all">{reference}</div>
      </div>
      {canApply && (
        <RowButton
          tone={isChoosing ? 'plain' : 'good'}
          label={`${isChoosing ? 'Close' : 'Apply'}: ${reference}`}
          onClick={() => setIsChoosing(!isChoosing)}
        >
          {isChoosing ? 'Close' : 'Apply'}
        </RowButton>
      )}
      {dismissLabel && (
        <RowButton
          tone={dismissLabel === 'Dismiss and stop the plan' ? 'danger' : 'plain'}
          label={`${dismissLabel}: ${reference}`}
          onClick={onDismiss}
        >
          {dismissLabel}
        </RowButton>
      )}
      {isChoosing && <ApplyForm payment={payment} items={items} onApply={onApply} />}
    </li>
  );
}

interface ApplyFormProps {
  payment: PaymentToCheck;
  items: CreditableItem[];
  onApply: (choice: ReviewedChoice) => Promise<void>;
}

/** Says who bought what. It starts with what the payment names, and staff can change both. */
function ApplyForm({ payment, items, onApply }: ApplyFormProps) {
  const emailFieldId = useId();
  const itemFieldId = useId();
  const [email, setEmail] = useState(payment.email ?? '');
  const [itemId, setItemId] = useState(payment.itemId ?? '');
  const [isApplying, setIsApplying] = useState(false);
  const item = items.find((candidate) => candidate.itemId === itemId);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();

    if (!item) {
      return;
    }

    setIsApplying(true);
    await onApply({ email, kind: item.kind, itemId: item.itemId });
    setIsApplying(false);
  };

  return (
    <form className="flex w-full flex-wrap items-end gap-2 pt-1" onSubmit={(event) => void submit(event)}>
      <div className="flex min-w-0 flex-auto basis-full flex-col gap-1 sm:basis-0">
        <label htmlFor={emailFieldId} className="text-xs">
          Email of the buyer
        </label>
        <input
          id={emailFieldId}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          inputMode="email"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          className={FIELD}
        />
      </div>
      <div className="flex min-w-0 flex-auto basis-full flex-col gap-1 sm:basis-0">
        <label htmlFor={itemFieldId} className="text-xs">
          What was bought
        </label>
        <select
          id={itemFieldId}
          value={item?.itemId ?? ''}
          onChange={(event) => setItemId(event.target.value)}
          className={FIELD}
        >
          <option value="" disabled>
            Choose a plan or a pack
          </option>
          {items.map(({ itemId: id, title, credits, priceCents }) => (
            <option key={id} value={id}>
              {title}, {credits.toLocaleString()} credits, {formatMoney(priceCents, OUR_CURRENCY)}
            </option>
          ))}
        </select>
      </div>
      <button
        type="submit"
        disabled={isApplying || !item || email.trim() === ''}
        className={classNames(ROW_BUTTON, ROW_BUTTON_TONES.good, 'py-2')}
      >
        {isApplying ? 'Adding…' : 'Add the credits'}
      </button>
    </form>
  );
}

/* --------------------------------------------------------- refunds, email, ages */

function RefundRow({ refund }: { refund: UnmatchedRefund }) {
  const amount = refund.amountCents === null ? 'The whole payment' : formatMoney(refund.amountCents, OUR_CURRENCY);

  return (
    <li className={ROW}>
      <div className="flex-1 min-w-40">
        <div className="text-sm text-bolt-elements-textPrimary">
          {amount} at {refund.provider}
        </div>
        <div className="text-xs break-all">{refund.paymentId}</div>
      </div>
      <div className="text-xs text-bolt-elements-textTertiary">{new Date(refund.createdAt).toLocaleString()}</div>
    </li>
  );
}

const EMAIL_STATES: Readonly<Record<string, string>> = {
  failed: 'Not sent',
  unknown: 'Nobody knows whether it arrived',
  pending: 'Not sent yet, it is tried again',
};

function EmailSection({ email }: { email: PaymentsOverview['email'] }) {
  const { isConfigured, sentToday, dailyLimit, problems } = email;

  return (
    <section>
      <SectionTitle>Email</SectionTitle>
      <EmptyNote>
        {isConfigured
          ? `${sentToday.toLocaleString()} of ${dailyLimit.toLocaleString()} emails sent today.`
          : 'Email is not set up, so nobody gets an expiry email. Set RESEND_API_KEY.'}
      </EmptyNote>
      {problems.length > 0 && (
        <List>
          {problems.map((problem) => (
            <EmailProblemRow key={problem.id} problem={problem} />
          ))}
        </List>
      )}
    </section>
  );
}

function EmailProblemRow({ problem }: { problem: EmailProblem }) {
  return (
    <li className={ROW}>
      <div className="flex-1 min-w-40">
        <div className="text-sm text-bolt-elements-textPrimary">{EMAIL_STATES[problem.status] ?? problem.status}</div>
        {problem.error && <div className="text-xs break-words">{problem.error}</div>}
      </div>
      <div className="text-xs text-bolt-elements-textTertiary">{new Date(problem.createdAt).toLocaleString()}</div>
    </li>
  );
}

function AgesSection({ ages }: { ages: PaymentsOverview['ages'] }) {
  const warning =
    ages.warningDays === 0
      ? 'Nobody is warned before credits expire.'
      : `People are warned ${ages.warningDays} ${ages.warningDays === 1 ? 'day' : 'days'} before credits expire.`;

  return (
    <section>
      <SectionTitle>How long credits last</SectionTitle>
      <ul className="mt-2 flex flex-col gap-1 text-sm text-bolt-elements-textSecondary">
        {[ages.plan, ages.pack, ages.countries, warning].map((rule) => rule && <li key={rule}>{rule}</li>)}
      </ul>
    </section>
  );
}
