/**
 * The Shop section's Xsolla setup (supabase-game-backend T26, D17): the steps the developer does by hand in their
 * own Xsolla account, each with its link, ticking itself when its check passes — the keys saved and accepted, a
 * message received at the payment address — and the form the keys are pasted into.
 *
 * The keys go straight to the developer's Supabase Vault and are never shown again: once saved, only
 * **Replace keys** is left. The company-wide API key is asked for only when the game sells a subscription, because
 * Xsolla makes subscription payments only with a key of the whole company.
 */
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { ShopOverview, XsollaKeysForm } from '~/routes/api.projects.$projectId.backend.shop';
import { classNames } from '~/utils/classNames';
import {
  PANEL_CARD,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';

/** Where a developer opens their Xsolla account. */
export const XSOLLA_SIGNUP_URL = 'https://publisher.xsolla.com/signup';

/** Xsolla's Publisher Account. */
export const XSOLLA_PUBLISHER_URL = 'https://publisher.xsolla.com';

/** Why the API key is limited to one project. */
export const PROJECT_KEY_TEXT =
  'Make the key limited to this project, so it can do nothing in your other Xsolla projects.';

/** Why a company-wide key is asked for, shown only when the game sells a subscription. */
export const COMPANY_KEY_TEXT =
  'This game sells a subscription, so Xsolla also needs a company-wide API key: it makes subscription payments only with a key for the whole company. Paste it in the last field.';

/** What happens to the keys once they are saved. */
export const KEYS_SAVED_TEXT = 'Your keys are saved in your own Supabase Vault. They are never shown again.';

/** Why a key form is refused before anything is sent. */
export const KEYS_INCOMPLETE_TEXT =
  'Paste the project ID, the merchant ID, the API key and the payment address secret. The IDs are digits only.';

/** Xsolla's project and merchant ids: digits only. */
const XSOLLA_ID_PATTERN = /^[0-9]{1,20}$/;

/** One step of the checklist. */
export interface ChecklistStep {
  id: 'account' | 'project' | 'api-key' | 'payment-address' | 'secret' | 'agreement';
  title: string;
  isDone: boolean;
}

/**
 * The steps of the Xsolla setup, each ticked when its check passes.
 * @param overview - The shop as it is now.
 * @returns The steps, in order.
 */
export function xsollaChecklistSteps(overview: ShopOverview): ChecklistStep[] {
  const { keys, payment } = overview;
  const isAnyKeyStored = keys.projectId || keys.merchantId || keys.apiKey || keys.webhookSecret;

  return [
    { id: 'account', title: 'Open your Xsolla account', isDone: isAnyKeyStored },
    { id: 'project', title: 'Create a project for this game', isDone: keys.projectId && keys.merchantId },
    {
      id: 'api-key',
      title: 'Make an API key',
      isDone: keys.apiKey && payment.lastFailure !== 'xsolla_key_refused',
    },
    { id: 'payment-address', title: 'Set the payment address', isDone: payment.lastMessageAt !== null },
    {
      id: 'secret',
      title: "Paste the payment address's secret back",
      isDone: keys.webhookSecret && payment.lastFailure !== 'signature',
    },
    { id: 'agreement', title: 'Sign the licence agreement', isDone: overview.livePayments },
  ];
}

/** The key form's empty fields. */
const EMPTY_KEYS: XsollaKeysForm = { projectId: '', merchantId: '', apiKey: '', webhookSecret: '', companyApiKey: '' };

/**
 * Checks a key form before it is sent: a first save needs every key but the company-wide one; a replacement may
 * change any one.
 * @param form - What the fields hold.
 * @param isFirstSave - Whether no keys are stored yet.
 * @returns Why it is refused, or `null`.
 */
export function keysFormProblem(form: XsollaKeysForm, isFirstSave: boolean): string | null {
  const ids = [form.projectId.trim(), form.merchantId.trim()];
  const areIdsGood = ids.every((id) => id.length === 0 || XSOLLA_ID_PATTERN.test(id));
  const required = [...ids, form.apiKey.trim(), form.webhookSecret.trim()];
  const isAnythingGiven = Object.values(form).some((value) => value.trim().length > 0);
  const isComplete = isFirstSave ? required.every((value) => value.length > 0) : isAnythingGiven;

  return areIdsGood && isComplete ? null : KEYS_INCOMPLETE_TEXT;
}

/** The props of `XsollaChecklist`. */
interface XsollaChecklistProps {
  overview: ShopOverview;

  /** Whether the game sells (or is about to sell) a subscription. */
  hasSubscription: boolean;
  isBusy: boolean;

  /** Whether the developer asked to replace the saved keys. */
  isReplacingKeys: boolean;

  /** Saves the keys; answers whether they were saved. */
  onSaveKeys: (keys: XsollaKeysForm) => Promise<boolean>;
  onReplaceKeys: () => void;
  onCancelReplace: () => void;
}

/**
 * The Xsolla setup steps with their links, and the key form.
 * @param props - The shop, and what saving and replacing keys do.
 * @returns The checklist.
 */
export function XsollaChecklist(props: XsollaChecklistProps) {
  const { overview, hasSubscription } = props;
  const steps = xsollaChecklistSteps(overview);
  const doneCount = steps.filter((step) => step.isDone).length;

  return (
    <section className={classNames(PANEL_CARD, 'flex flex-col gap-3')} aria-label="Xsolla setup">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={PANEL_HEADING}>Set up Xsolla</h3>
        <span className="text-xs text-bolt-elements-textTertiary">
          {doneCount} of {steps.length} done
        </span>
      </div>
      <p className={PANEL_TEXT}>
        Players pay through your own Xsolla account; codewrx keeps none of your keys, products or orders.
      </p>
      <ol className="flex flex-col gap-3">
        {steps.map((step, index) => (
          <ChecklistItem key={step.id} number={index + 1} step={step}>
            {stepDetails(step, overview, hasSubscription)}
          </ChecklistItem>
        ))}
      </ol>
      <KeysCard {...props} />
    </section>
  );
}

/**
 * What one step asks the developer to do, with its link.
 * @param step - The step.
 * @param overview - The shop.
 * @param hasSubscription - Whether the game sells a subscription.
 * @returns The details.
 */
function stepDetails(step: ChecklistStep, overview: ShopOverview, hasSubscription: boolean): ReactNode {
  switch (step.id) {
    case 'account':
      return (
        <>
          Sign up at <ExternalLink href={XSOLLA_SIGNUP_URL}>publisher.xsolla.com/signup</ExternalLink>. It is free;
          Xsolla takes its share of each payment.
        </>
      );
    case 'project':
      return (
        <>
          In <ExternalLink href={XSOLLA_PUBLISHER_URL}>Publisher Account</ExternalLink>, create a project. Its project
          ID and your merchant ID go in the keys below.
        </>
      );
    case 'api-key':
      return (
        <>
          In Company settings → API keys, make a key. {PROJECT_KEY_TEXT}
          {hasSubscription && <span className="mt-1 block text-amber-700 dark:text-amber-300">{COMPANY_KEY_TEXT}</span>}
        </>
      );
    case 'payment-address':
      return <PaymentAddress address={overview.paymentAddress} />;
    case 'secret':
      return 'Xsolla shows a secret beside the payment address. Paste it below, so only messages from Xsolla count.';
    case 'agreement':
      return 'Sign the licence agreement in Publisher Account before you turn on real payments in Status.';
    default:
      return null;
  }
}

/**
 * One step: its tick, number, title and details.
 * @param props - The step, its number and its details.
 * @returns The list item.
 */
function ChecklistItem({ number, step, children }: { number: number; step: ChecklistStep; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        className={classNames(
          'mt-0.5 shrink-0 text-lg',
          step.isDone
            ? 'i-ph:check-circle-fill text-green-600 dark:text-green-400'
            : 'i-ph:circle text-bolt-elements-textTertiary',
        )}
        aria-hidden="true"
      />
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-bolt-elements-textPrimary">
          {number}. {step.title}
          <span className="sr-only">{step.isDone ? ' (done)' : ' (not yet)'}</span>
        </span>
        <span className="text-sm text-bolt-elements-textSecondary">{children}</span>
      </div>
    </li>
  );
}

/**
 * A link that opens in a new tab.
 * @param props - The address and the text.
 * @returns The link.
 */
function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="underline" href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

/**
 * The payment address to paste into Xsolla, with Copy.
 * @param props - The address.
 * @returns The address and its button.
 */
function PaymentAddress({ address }: { address: string }) {
  const [isCopied, setIsCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setIsCopied(true);
    } catch {
      setIsCopied(false);
    }
  };

  return (
    <span className="flex flex-col gap-1">
      In your project's Payment settings → Webhooks, turn webhooks on and paste this address:
      <span className="flex flex-wrap items-center gap-2">
        <code className="break-all rounded bg-bolt-elements-background-depth-3 px-1.5 py-0.5 font-mono text-xs text-bolt-elements-textPrimary">
          {address}
        </code>
        <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => void copy()}>
          <span className="i-ph:copy" aria-hidden="true" />
          {isCopied ? 'Copied' : 'Copy'}
        </button>
      </span>
    </span>
  );
}

/**
 * The keys: the form while keys are missing (or being replaced), else only that they are saved and **Replace keys**.
 * @param props - The checklist's props.
 * @returns The card.
 */
function KeysCard({
  overview,
  hasSubscription,
  isBusy,
  isReplacingKeys,
  onSaveKeys,
  onReplaceKeys,
  onCancelReplace,
}: XsollaChecklistProps) {
  const { keys } = overview;
  const areKeysStored = keys.projectId && keys.merchantId && keys.apiKey && keys.webhookSecret;
  const isCompanyKeyMissing = hasSubscription && !keys.companyApiKey;

  if (areKeysStored && !isReplacingKeys && !isCompanyKeyMissing) {
    return (
      <div className="flex flex-col items-start gap-2 rounded-md border border-bolt-elements-borderColor p-3">
        <p className={PANEL_TEXT}>{KEYS_SAVED_TEXT}</p>
        <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onReplaceKeys}>
          Replace keys
        </button>
      </div>
    );
  }

  return (
    <KeysForm
      title={keysFormTitle(areKeysStored, isReplacingKeys)}
      isFirstSave={!areKeysStored}
      hasSubscription={hasSubscription}
      isBusy={isBusy}
      onSave={onSaveKeys}
      onCancel={areKeysStored ? onCancelReplace : null}
    />
  );
}

/**
 * The key form's heading: the first keys, a replacement, or only the company-wide key still missing.
 * @param areKeysStored - Whether the required keys are saved.
 * @param isReplacingKeys - Whether the developer asked to replace them.
 * @returns The heading.
 */
function keysFormTitle(areKeysStored: boolean, isReplacingKeys: boolean): string {
  if (!areKeysStored) {
    return 'Your Xsolla keys';
  }

  return isReplacingKeys ? 'Replace keys' : 'Add the company-wide API key';
}

/** The props of `KeysForm`. */
interface KeysFormProps {
  title: string;
  isFirstSave: boolean;
  hasSubscription: boolean;
  isBusy: boolean;
  onSave: (keys: XsollaKeysForm) => Promise<boolean>;

  /** Closes the form without saving; `null` when there is nothing to go back to. */
  onCancel: (() => void) | null;
}

/**
 * The key fields. Secrets are typed into password fields and cleared once saved.
 * @param props - Whether this is the first save, and what Save and Cancel do.
 * @returns The form.
 */
function KeysForm({ title, isFirstSave, hasSubscription, isBusy, onSave, onCancel }: KeysFormProps) {
  const fieldIds = {
    projectId: useId(),
    merchantId: useId(),
    apiKey: useId(),
    webhookSecret: useId(),
    companyApiKey: useId(),
  };
  const [form, setForm] = useState<XsollaKeysForm>(EMPTY_KEYS);
  const [problem, setProblem] = useState<string | null>(null);

  const change = (field: keyof XsollaKeysForm, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();

    const formProblem = keysFormProblem(form, isFirstSave);

    if (formProblem !== null) {
      setProblem(formProblem);
      return;
    }

    setProblem(null);

    if (await onSave(form)) {
      setForm(EMPTY_KEYS);
    }
  };

  const keyField = (field: keyof XsollaKeysForm, label: string, isSecret: boolean, placeholder: string) => (
    <div className="flex flex-1 flex-col gap-1">
      <label htmlFor={fieldIds[field]} className="text-sm text-bolt-elements-textPrimary">
        {label}
      </label>
      <input
        id={fieldIds[field]}
        type={isSecret ? 'password' : 'text'}
        inputMode={isSecret ? undefined : 'numeric'}
        className={classNames(PANEL_INPUT, 'font-mono')}
        autoComplete="off"
        placeholder={isFirstSave ? placeholder : 'Keep the saved one'}
        value={form[field]}
        onChange={(event) => change(field, event.target.value)}
      />
    </div>
  );

  return (
    <form
      aria-label="Xsolla keys"
      className="flex flex-col gap-3 rounded-md border border-bolt-elements-borderColor p-3"
      noValidate
      onSubmit={(event) => void save(event)}
    >
      <h4 className="text-sm font-semibold text-bolt-elements-textPrimary">{title}</h4>
      <div className="flex flex-col gap-3 sm:flex-row">
        {keyField('projectId', 'Project ID', false, '123456')}
        {keyField('merchantId', 'Merchant ID', false, '654321')}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row">
        {keyField('apiKey', 'API key (this project)', true, 'Paste the API key')}
        {keyField('webhookSecret', 'Payment address secret', true, 'Paste the secret')}
      </div>
      {hasSubscription && keyField('companyApiKey', 'Company-wide API key', true, 'Paste the company-wide key')}
      {problem && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy}>
          Save keys
        </button>
        {onCancel && (
          <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
