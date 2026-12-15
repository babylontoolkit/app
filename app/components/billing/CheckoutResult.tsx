import { useEffect, useState } from 'react';
import type { OrderView } from '~/types/billing';
import { classNames } from '~/utils/classNames';
import { BillingRequestError, readOrder } from './billing-requests';
import { BillingNote, FOCUS_RING } from './billing-ui';
import { formatCredits, formatDay } from './format-billing';

/** How often the order is read after the buyer came back. */
export const ORDER_POLL_MS = 3000;

/** When the wait stops being normal and the page says that the credits arrive by themselves. */
export const ORDER_SLOW_MS = 15_000;

/** After this the page stops asking. The payment still counts; the next visit shows it. */
export const ORDER_POLL_LIMIT_MS = 120_000;

const NOT_FOUND_STATUS = 404;

/** Statuses that never change again. */
const FINAL_STATUSES: ReadonlyArray<OrderView['status']> = ['paid', 'scheduled', 'failed', 'expired'];

/** What is known about the purchase. `unknown` means that this user has no such order. */
interface OrderProgress {
  order: OrderView | 'unknown' | null;
  isSlow: boolean;
}

interface CheckoutResultProps {
  orderId: string;

  /** When the next plan starts, for a planned downgrade. */
  nextPlanStartsAt: string | null;

  /** The order added credits or changed the plan. Must keep its identity, or the wait starts again. */
  onSettled: () => void;
  onClose: () => void;
}

/** Follows one purchase after the buyer came back from the payment page, until it ends or takes too long. */
export function CheckoutResult({ orderId, nextPlanStartsAt, onSettled, onClose }: CheckoutResultProps) {
  const progress = useOrderProgress(orderId, onSettled);
  const { text, tone, isWaiting } = describeProgress(progress, nextPlanStartsAt);

  return (
    <BillingNote tone={tone}>
      <div className="flex items-start gap-3">
        {isWaiting && <span className="i-ph:spinner-gap-bold mt-1 shrink-0 animate-spin" aria-hidden="true" />}
        <p role="status" className="flex-1">
          {text}
        </p>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className={classNames('i-ph:x mt-1 shrink-0 opacity-70 hover:opacity-100', FOCUS_RING)}
        />
      </div>
    </BillingNote>
  );
}

/** Read the order again and again, one timer at a time, until it is final or the limit is reached. */
function useOrderProgress(orderId: string, onSettled: () => void): OrderProgress {
  const [progress, setProgress] = useState<OrderProgress>({ order: null, isSlow: false });

  useEffect(() => {
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isStopped = false;

    const check = async (): Promise<void> => {
      const order = await readOrderOrNothing(orderId);

      if (isStopped) {
        return;
      }

      const waitedMs = Date.now() - startedAt;

      // A read that got no answer keeps what was known before.
      setProgress((previous) => ({ order: order ?? previous.order, isSlow: waitedMs >= ORDER_SLOW_MS }));

      if (order === 'unknown' || (order && FINAL_STATUSES.includes(order.status))) {
        if (order !== 'unknown' && (order.status === 'paid' || order.status === 'scheduled')) {
          onSettled();
        }

        return;
      }

      if (waitedMs + ORDER_POLL_MS <= ORDER_POLL_LIMIT_MS) {
        timer = setTimeout(() => void check(), ORDER_POLL_MS);
      }
    };

    setProgress({ order: null, isSlow: false });
    void check();

    return () => {
      isStopped = true;
      clearTimeout(timer);
    };
  }, [orderId, onSettled]);

  return progress;
}

/** The order, `unknown` when there is none, or `null` when the server gave no useful answer this time. */
async function readOrderOrNothing(orderId: string): Promise<OrderView | 'unknown' | null> {
  try {
    return await readOrder(orderId);
  } catch (error) {
    return error instanceof BillingRequestError && error.status === NOT_FOUND_STATUS ? 'unknown' : null;
  }
}

interface ProgressText {
  text: string;
  tone: 'success' | 'warning' | 'neutral';
  isWaiting: boolean;
}

function describeProgress({ order, isSlow }: OrderProgress, nextPlanStartsAt: string | null): ProgressText {
  if (order === 'unknown') {
    return { text: 'We could not find this purchase.', tone: 'neutral', isWaiting: false };
  }

  switch (order?.status) {
    case 'paid':
      return {
        text: `Payment received. ${formatCredits(order.credits)} credits were added.`,
        tone: 'success',
        isWaiting: false,
      };
    case 'scheduled':
      return {
        text: `Your new plan starts ${nextPlanStartsAt ? `on ${formatDay(nextPlanStartsAt)}` : 'when your paid month ends'}.`,
        tone: 'success',
        isWaiting: false,
      };
    case 'failed':
      return { text: 'The payment was not completed. You were not charged.', tone: 'warning', isWaiting: false };
    case 'expired':
      return { text: 'This checkout was not completed.', tone: 'neutral', isWaiting: false };
    case 'processing':
      return {
        text: 'Your bank is still confirming this payment. It can take a few days, and the credits arrive by themselves.',
        tone: 'neutral',
        isWaiting: false,
      };
    default:
      return {
        text: isSlow
          ? 'Your payment is being confirmed. You can leave this page; the credits arrive by themselves. If your payment was declined, you were not charged and can try again.'
          : 'Waiting for your payment to be confirmed…',
        tone: 'neutral',
        isWaiting: !isSlow,
      };
  }
}
