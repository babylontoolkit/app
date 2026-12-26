/**
 * Settings → API Keys (codewrx-api-key T3, D1, D4, D6).
 *
 * A developer with an active plan makes keys here for the services that prove who they are to codewrx: the Discord
 * Game Server (`CODEWRX_API_KEY`) and the Unity Pro Tools. A new key is shown once, with **Copy** and where it goes;
 * after that the list shows only its last four characters. **Revoke** asks first, then the key stops at once.
 * Without a plan the create button is replaced by the plans link; an open notice shows above the list.
 *
 * No key is ever kept in the browser beyond its one view, and the tab runs no timers or frame loop.
 */
import { useEffect, useId, useState } from 'react';
import { formatDay } from '~/components/billing/format-billing';
import { PLANS_PATH } from '~/components/game-backend/PlanNotice';
import {
  PANEL_CARD,
  PANEL_DANGER_BUTTON,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';
import {
  API_KEY_SERVICE_LABELS,
  createApiKey,
  fetchApiKeys,
  maskedApiKey,
  revokeApiKey,
  type ApiKeyCallRefusal,
  type ApiKeyListEntry,
} from '~/lib/api-keys/api-keys-client';
import { fetchBackendProjects } from '~/lib/game-backend/backend-api';
import type { BackendPlanSummary } from '~/lib/game-backend/project-settings';
import { classNames } from '~/utils/classNames';

/** The tab's lead text. */
export const API_KEYS_TAB_TEXT =
  'API keys let your Discord Game Server and the Unity Pro Tools prove they belong to your codewrx account. ' +
  'They work while your plan is active.';

/** Why an account without a plan cannot make a key. */
export const API_KEYS_PLAN_REQUIRED_TEXT =
  'API keys need an active codewrx monthly plan. Subscribe to a plan to create one.';

/** The warning beside a new key. */
export const API_KEY_WEB_APP_WARNING =
  'Never put this key in a web app, a game page or a VITE_ variable: anything a browser loads, anyone can read.';

/** What revoking does, said before it happens. */
export const REVOKE_WARNING_TEXT = 'Anything using it stops working at once. This cannot be undone.';

/** The longest key name the App Builder accepts, in characters. */
const MAXIMUM_KEY_NAME_LENGTH = 60;

/** What the key list shows. */
type ListState = { kind: 'loading' } | { kind: 'failed'; refusal: ApiKeyCallRefusal } | { kind: 'ready' };

/**
 * Reads the account's plan state, as the Game Services tab does; `null` until it is known or when it cannot be read
 * (then the App Builder decides when a key is created).
 * @returns The plan summary, or `null`.
 */
function usePlanSummary(): BackendPlanSummary | null {
  const [plan, setPlan] = useState<BackendPlanSummary | null>(null);

  useEffect(() => {
    let isCurrent = true;

    void fetchBackendProjects().then((answer) => {
      if (isCurrent && answer.ok) {
        setPlan(answer.value.plan);
      }
    });

    return () => {
      isCurrent = false;
    };
  }, []);

  return plan;
}

/**
 * The words of an open notice for API keys.
 * @param notice - The open notice.
 * @returns The sentence.
 */
function noticeText(notice: NonNullable<BackendPlanSummary['notice']>): string {
  const day = formatDay(notice.offlineAt);

  return notice.isOffline
    ? `Your plan has ended, and your API keys are refused since ${day}. Renew and they work again at the next check.`
    : `Your plan has ended. Your API keys keep working until ${day}, then they are refused until you renew.`;
}

/**
 * The plan banner: the open notice, or why keys need a plan. Status is said in words, never by colour alone.
 * @param props - The plan state.
 * @returns The banner, or `null` when the plan is active and no notice is open.
 */
function ApiKeysPlanBanner({ plan }: { plan: BackendPlanSummary }) {
  const needsPlan = plan.access === 'not_subscribed';

  if (!plan.notice && !needsPlan) {
    return null;
  }

  return (
    <aside
      aria-label="Your plan"
      className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3"
    >
      <div className="i-ph:warning-circle text-xl shrink-0 text-amber-500" aria-hidden="true" />
      <div className="min-w-0 flex-1 flex flex-col gap-2 text-sm text-bolt-elements-textPrimary">
        {plan.notice && <p>{noticeText(plan.notice)}</p>}
        {needsPlan && <p>{API_KEYS_PLAN_REQUIRED_TEXT}</p>}
        <div>
          <a href={PLANS_PATH} className={PANEL_PRIMARY_BUTTON}>
            See plans
          </a>
        </div>
      </div>
    </aside>
  );
}

/**
 * A refusal's words, said as an alert.
 * @param props - The refusal.
 * @returns The line.
 */
function RefusalLine({ refusal }: { refusal: ApiKeyCallRefusal }) {
  return (
    <p role="alert" className="text-sm text-red-600 dark:text-red-400">
      {refusal.message}
    </p>
  );
}

/** The props of `NewKeyView`. */
interface NewKeyViewProps {
  apiKey: string;
  onClose: () => void;
}

/**
 * The new key, shown this once with **Copy** and where it goes. Closing it forgets the key.
 * @param props - The key and what closing does.
 * @returns The view.
 */
function NewKeyView({ apiKey, onClose }: NewKeyViewProps) {
  const [isCopied, setIsCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(apiKey);

    // No timer resets the label (the tab runs no timers); it reads "Copied" until the view closes.
    setIsCopied(true);
  };

  return (
    <div
      role="dialog"
      aria-label="Your new API key"
      className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4"
    >
      <h3 className={PANEL_HEADING}>Your new API key</h3>
      <p className={PANEL_TEXT}>
        Copy it now: this is the only time it is shown. codewrx keeps only a fingerprint of it.
      </p>
      <div className="flex items-center gap-2">
        <code
          className="min-w-0 flex-1 truncate rounded bg-bolt-elements-background-depth-3 px-2 py-1 text-xs text-bolt-elements-textPrimary"
          aria-label="API key"
        >
          {apiKey}
        </code>
        <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => void copy()}>
          <span className={isCopied ? 'i-ph:check' : 'i-ph:copy'} aria-hidden="true" />
          {isCopied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="text-sm text-bolt-elements-textPrimary">Where it goes:</p>
        <ul className="list-disc pl-5 flex flex-col gap-1 text-sm text-bolt-elements-textSecondary">
          <li>
            Your Discord Game Server: set it in the server&apos;s environment as <code>CODEWRX_API_KEY</code>.
          </li>
          <li>
            Unity: paste it under <em>Tools ▸ Babylon Toolkit ▸ Developer Options ▸ codewrx API Key</em>.
          </li>
          <li>
            CI builds: set it as the environment variable <code>CODEWRX_API_KEY</code>.
          </li>
        </ul>
      </div>
      <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-300">
        <span className="i-ph:warning mt-0.5 shrink-0" aria-hidden="true" />
        {API_KEY_WEB_APP_WARNING}
      </p>
      <div>
        <button type="button" className={PANEL_PRIMARY_BUTTON} onClick={onClose}>
          I copied it, close
        </button>
      </div>
    </div>
  );
}

/** The props of `CreateKeyForm`. */
interface CreateKeyFormProps {
  onCreated: (apiKey: string, entry: ApiKeyListEntry) => void;
  onCancel: () => void;
}

/**
 * Asks for a key's name and makes the key.
 * @param props - What happens once it is made, or cancelled.
 * @returns The form.
 */
function CreateKeyForm({ onCreated, onCancel }: CreateKeyFormProps) {
  const fieldId = useId();
  const [name, setName] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<ApiKeyCallRefusal | null>(null);
  const trimmedName = name.trim();

  const create = async () => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await createApiKey(trimmedName);

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    onCreated(answer.value.key, answer.value.apiKey);
  };

  return (
    <form
      className={classNames(PANEL_CARD, 'flex flex-col gap-3')}
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <label htmlFor={fieldId} className="text-sm text-bolt-elements-textPrimary">
        Key name
      </label>
      <input
        id={fieldId}
        className={PANEL_INPUT}
        placeholder="e.g. Game server on Colyseus Cloud"
        maxLength={MAXIMUM_KEY_NAME_LENGTH}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <p className="text-xs text-bolt-elements-textTertiary">A name helps you tell your keys apart later.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy || trimmedName.length === 0}>
          <span className="i-ph:key" aria-hidden="true" />
          Create
        </button>
        <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {refusal && <RefusalLine refusal={refusal} />}
    </form>
  );
}

/**
 * When and where a key was last used, in plain words.
 * @param entry - The key.
 * @returns E.g. `Last used 3 December 2026 from the Game server`, or `Never used`.
 */
function lastUsedText(entry: ApiKeyListEntry): string {
  if (entry.lastUsedAt === null) {
    return 'Never used';
  }

  const where = entry.lastUsedBy === null ? '' : ` from the ${API_KEY_SERVICE_LABELS[entry.lastUsedBy]}`;

  return `Last used ${formatDay(entry.lastUsedAt)}${where}`;
}

/** The props of `KeyRow`. */
interface KeyRowProps {
  entry: ApiKeyListEntry;
  onRevoked: (keyId: string) => void;
}

/**
 * One key of the list: its name, last four, dates and **Revoke**, which asks first.
 * @param props - The key and what happens once it is revoked.
 * @returns The row.
 */
function KeyRow({ entry, onRevoked }: KeyRowProps) {
  const [isConfirming, setIsConfirming] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<ApiKeyCallRefusal | null>(null);

  const revoke = async () => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await revokeApiKey(entry.id);

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    onRevoked(entry.id);
  };

  return (
    <li className="flex flex-col gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="i-ph:key text-lg text-bolt-elements-textSecondary" aria-hidden="true" />
        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
          <span className="truncate text-sm font-medium text-bolt-elements-textPrimary">{entry.name}</span>
          <span className="text-xs text-bolt-elements-textSecondary">
            <code>{maskedApiKey(entry.lastFour)}</code> · Created {formatDay(entry.createdAt)} · {lastUsedText(entry)}
          </span>
        </div>
        {!isConfirming && (
          <button type="button" className={PANEL_DANGER_BUTTON} onClick={() => setIsConfirming(true)}>
            Revoke
          </button>
        )}
      </div>
      {isConfirming && (
        <div className="flex flex-col gap-2 rounded-md border border-red-500/40 bg-red-500/5 p-3">
          <p className="text-sm text-bolt-elements-textPrimary">
            Revoke &ldquo;{entry.name}&rdquo;? {REVOKE_WARNING_TEXT}
          </p>
          <div className="flex gap-2">
            <button type="button" className={PANEL_DANGER_BUTTON} disabled={isBusy} onClick={() => void revoke()}>
              Revoke it
            </button>
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              disabled={isBusy}
              onClick={() => setIsConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {refusal && <RefusalLine refusal={refusal} />}
    </li>
  );
}

/**
 * The tab.
 * @returns The tab body.
 */
export default function ApiKeysTab() {
  const plan = usePlanSummary();
  const [listState, setListState] = useState<ListState>({ kind: 'loading' });
  const [keys, setKeys] = useState<ApiKeyListEntry[]>([]);
  const [isCreating, setIsCreating] = useState(false);
  const [shownKey, setShownKey] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;

    void fetchApiKeys().then((answer) => {
      if (!isCurrent) {
        return;
      }

      if (answer.ok) {
        setKeys(answer.value);
        setListState({ kind: 'ready' });
      } else {
        setListState({ kind: 'failed', refusal: answer });
      }
    });

    return () => {
      isCurrent = false;
    };
  }, []);

  const canCreate = plan?.access !== 'not_subscribed';

  const handleCreated = (apiKey: string, entry: ApiKeyListEntry) => {
    setIsCreating(false);
    setShownKey(apiKey);
    setKeys((current) => [entry, ...current]);
  };

  const handleRevoked = (keyId: string) => {
    setKeys((current) => current.filter((entry) => entry.id !== keyId));
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-bolt-elements-textSecondary">{API_KEYS_TAB_TEXT}</p>

      {plan && <ApiKeysPlanBanner plan={plan} />}

      {shownKey !== null && <NewKeyView apiKey={shownKey} onClose={() => setShownKey(null)} />}

      {canCreate && shownKey === null && !isCreating && (
        <div>
          <button type="button" className={PANEL_PRIMARY_BUTTON} onClick={() => setIsCreating(true)}>
            <span className="i-ph:plus" aria-hidden="true" />
            Create key
          </button>
        </div>
      )}

      {canCreate && isCreating && <CreateKeyForm onCreated={handleCreated} onCancel={() => setIsCreating(false)} />}

      {listState.kind === 'loading' && <p className="text-sm text-bolt-elements-textSecondary">Reading your keys…</p>}

      {listState.kind === 'failed' && <RefusalLine refusal={listState.refusal} />}

      {listState.kind === 'ready' &&
        (keys.length === 0 ? (
          <p className="text-sm text-bolt-elements-textSecondary">You have no API keys yet.</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Your API keys">
            {keys.map((entry) => (
              <KeyRow key={entry.id} entry={entry} onRevoked={handleRevoked} />
            ))}
          </ul>
        ))}
    </div>
  );
}
