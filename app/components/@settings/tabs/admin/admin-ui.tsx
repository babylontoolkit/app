/** What the sections of the Admin tab share: asking a route, headings, rows and row buttons. */
import { useState, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import { classNames } from '~/utils/classNames';

/**
 * Ask an admin route.
 * @throws A sentence for the person at the screen.
 */
export async function ask<Answer>(url: string, body?: unknown): Promise<Answer> {
  const init: RequestInit | undefined = body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined;

  const response = await fetch(url, init).catch(() => undefined);
  const answer = (await response?.json().catch(() => undefined)) as (Answer & { message?: string }) | undefined;

  if (!response?.ok || !answer) {
    throw new Error(answer?.message ?? 'The server did not answer. Please try again.');
  }

  return answer;
}

export function showError(error: unknown): void {
  toast.error(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-sm font-semibold text-bolt-elements-textPrimary">{children}</h3>;
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-sm text-bolt-elements-textSecondary">{children}</p>;
}

export const ROW =
  'flex flex-wrap items-center gap-2 px-3 py-2 rounded-md border border-bolt-elements-borderColor text-bolt-elements-textSecondary';

export const ROW_BUTTON =
  'text-xs px-2 py-1 rounded disabled:opacity-50 aria-disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500';

export const ROW_BUTTON_TONES = {
  plain: 'bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
  good: 'bg-green-500/10 text-green-700 dark:text-green-400 hover:bg-green-500/20',
  danger: 'bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20',
};

export interface RowButtonProps {
  children: ReactNode;

  /** The accessible name: the visible words are the same in every row. */
  label: string;
  tone?: keyof typeof ROW_BUTTON_TONES;
  onClick: () => void | Promise<void>;
}

/** One action of a row. Off while it runs, so a double click decides once; it keeps the keyboard focus. */
export function RowButton({ children, label, tone = 'plain', onClick }: RowButtonProps) {
  const [isBusy, setIsBusy] = useState(false);

  const run = async (): Promise<void> => {
    if (isBusy) {
      return;
    }

    setIsBusy(true);
    await onClick();
    setIsBusy(false);
  };

  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={isBusy}
      onClick={() => void run()}
      className={classNames(ROW_BUTTON, ROW_BUTTON_TONES[tone])}
    >
      {children}
    </button>
  );
}

/** A text field or a choice in a form of this tab. */
export const FIELD =
  'min-w-0 flex-1 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-1.5 text-sm text-bolt-elements-textPrimary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500';

/** Days are written out, as everywhere a person reads when something ends. */
export function formatDay(date: string): string {
  return new Date(date).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

const CURRENCY_CODE = /^[A-Z]{3}$/;

/** An amount of money. A payment that waits for staff may name a currency nobody knows, and must still be shown. */
export function formatMoney(cents: number, currency: string): string {
  const amount = cents / 100;

  return CURRENCY_CODE.test(currency)
    ? amount.toLocaleString(undefined, { style: 'currency', currency })
    : `${amount.toFixed(2)} ${currency || '(no currency)'}`;
}
