/** The parts the sections of the credits page are made of. */
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Dialog, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { classNames } from '~/utils/classNames';

type ButtonTone = 'primary' | 'secondary' | 'danger';
type NoteTone = 'success' | 'warning' | 'neutral';

const BUTTON_TONES: Record<ButtonTone, string> = {
  primary:
    'bg-bolt-elements-button-primary-background hover:bg-bolt-elements-button-primary-backgroundHover text-bolt-elements-item-contentAccent',
  secondary:
    'bg-bolt-elements-button-secondary-background hover:bg-bolt-elements-button-secondary-backgroundHover text-bolt-elements-button-secondary-text',
  danger:
    'bg-bolt-elements-button-danger-background hover:bg-bolt-elements-button-danger-backgroundHover text-bolt-elements-button-danger-text',
};

const NOTE_TONES: Record<NoteTone, string> = {
  success: 'border-green-500/40 bg-green-500/10 text-green-800 dark:text-green-300',
  warning: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300',
  neutral: 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary',
};

/** The ring around the control the keyboard is on. */
export const FOCUS_RING =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500';

interface BillingButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: ButtonTone;

  /** Its request is running: the button shows that and cannot be pressed. */
  isBusy?: boolean;
}

export function BillingButton({
  tone = 'secondary',
  isBusy = false,
  disabled,
  className,
  children,
  ...props
}: BillingButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || isBusy}
      aria-busy={isBusy}
      className={classNames(
        'inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors',
        'disabled:cursor-not-allowed',
        !isBusy && 'disabled:opacity-50',
        FOCUS_RING,
        BUTTON_TONES[tone],
        className,
      )}
      {...props}
    >
      {isBusy && <span className="i-ph:spinner-gap-bold animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** One titled block of the page. */
export function BillingSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4" aria-label={title}>
      <h2 className="text-lg font-semibold text-bolt-elements-textPrimary">{title}</h2>
      {children}
    </section>
  );
}

/** A sentence that stands out from the page. */
export function BillingNote({ tone, children }: { tone: NoteTone; children: ReactNode }) {
  return (
    <div className={classNames('rounded-lg border px-4 py-3 text-sm leading-relaxed', NOTE_TONES[tone])}>
      {children}
    </div>
  );
}

/** Why the last request of a section was refused. */
export function ProblemNote({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300"
    >
      {message}
    </p>
  );
}

/** How long credits last. Shown next to everything that can be bought, so it is read before paying. */
export function CreditRules({ rule, countries }: { rule: string; countries: string | null }) {
  return (
    <p className="text-sm leading-relaxed text-bolt-elements-textSecondary">
      {rule}
      {countries && ` ${countries}`}
    </p>
  );
}

/** In place of the buy buttons on a server where no payment company is set up. */
export function NotForSaleNote() {
  return <BillingNote tone="neutral">Purchases are not available on this server.</BillingNote>;
}

interface OfferCardProps {
  name: string;
  price: string;

  /** What follows the price, for example `a month`. */
  priceUnit: string;
  credits: string;
  pricePerCredit: string;

  /** Between the price and the button. */
  children?: ReactNode;

  /** The button, or what is said in its place. */
  footer?: ReactNode;
}

/** A plan or a pack that can be bought. Cards in a row keep their buttons on one line. */
export function OfferCard({ name, price, priceUnit, credits, pricePerCredit, children, footer }: OfferCardProps) {
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-4">
      <h3 className="text-sm font-medium text-bolt-elements-textSecondary">{name}</h3>
      <p className="flex items-baseline gap-1.5 text-bolt-elements-textPrimary">
        <span className="text-2xl font-semibold tabular-nums">{price}</span>
        <span className="text-sm text-bolt-elements-textSecondary">{priceUnit}</span>
      </p>
      <div className="text-sm">
        <p className="font-medium text-bolt-elements-textPrimary">{credits}</p>
        <p className="tabular-nums text-bolt-elements-textSecondary">{pricePerCredit}</p>
      </div>
      {children}
      {footer && <div className="mt-auto flex flex-col pt-1">{footer}</div>}
    </li>
  );
}

interface ConfirmDialogProps {
  title: string;
  description: string;
  confirmLabel: string;
  tone: ButtonTone;
  isBusy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** Gives the keyboard focus back to the button that opened a dialog. The dialog only does so for its own trigger. */
function useFocusReturn(): void {
  const [opener] = useState(() => document.activeElement);

  useEffect(
    () => () => {
      // Later, because the closing dialog still holds the focus now.
      setTimeout(() => opener instanceof HTMLElement && opener.focus());
    },
    [opener],
  );
}

/** Asks before money or a plan changes. It stays open until the request is answered. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  tone,
  isBusy,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  useFocusReturn();

  const closeWhenIdle = (): void => {
    if (!isBusy) {
      onClose();
    }
  };

  return (
    <DialogRoot open onOpenChange={closeWhenIdle}>
      <Dialog showCloseButton={false} className="max-w-[calc(100vw-2rem)]">
        <div className="flex flex-col gap-3 p-6">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="leading-relaxed">{description}</DialogDescription>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            {/* Not "Cancel": next to "Cancel plan" nobody could tell which one is which. */}
            <BillingButton onClick={closeWhenIdle} disabled={isBusy}>
              Go back
            </BillingButton>
            <BillingButton tone={tone} isBusy={isBusy} onClick={onConfirm}>
              {confirmLabel}
            </BillingButton>
          </div>
        </div>
      </Dialog>
    </DialogRoot>
  );
}
