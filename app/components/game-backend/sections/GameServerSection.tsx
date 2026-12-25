/**
 * Game server: the address of the Discord Game Server that runs this game's rooms (supabase-game-backend T11, D42;
 * codewrx-api-key T3, D11).
 *
 * Since 3.0 this is the only server setup step: a server deployed with the developer's `CODEWRX_API_KEY` serves every
 * game of every Game Backend that account owns, with nothing to set up on the server. **Check** asks the App Builder
 * to read the server's `/game-server/info?supabaseUrl=` (never from the browser) and says, in plain words, one of
 * *Ready*, *Not linked to your account*, *Key missing or plan ended*, *Waiting for codewrx*, *Older server* or
 * *Unreachable*. **Save** writes the address into the project's settings file.
 * The server posts the scores it confirms with its own codewrx pass, so there is no key to copy here.
 */
import { useId, useState } from 'react';
import { toast } from 'react-toastify';
import { formatDay } from '~/components/billing/format-billing';
import {
  readProjectBackendSettings,
  savePanelSettings,
  type BackendCallRefusal,
  type BackendCallResult,
} from '~/lib/game-backend/backend-api';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
import { classNames } from '~/utils/classNames';
import type { BackendSectionProps } from '~/components/game-backend/section-components';
import {
  PANEL_CARD,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';
import type { GameServerCheck, GameServerReadiness } from '~/routes/api.projects.$projectId.backend.[server]';
import { RefusalMessage } from './SupabaseSection';

/** The section's lead text: the server is a passive service of this backend (D11). */
export const GAME_SERVER_SETUP_TEXT =
  'Deploy a Discord Game Server with your CODEWRX_API_KEY, then enter its address here. Every game in this backend ' +
  'can play on it; there is nothing to set up on the server.';

/** Where the key comes from. */
export const GAME_SERVER_KEY_TEXT = 'The server needs CODEWRX_API_KEY from Settings ▸ API Keys.';

/** What the check found, including a server that did not answer. */
export type GameServerCheckState = GameServerReadiness | 'unreachable';

/** The label and sentence of each check state, in plain words. Status is never shown by colour alone. */
export const GAME_SERVER_CHECK_TEXT: Record<GameServerCheckState, { label: string; text: string }> = {
  ready: {
    label: 'Ready',
    text: 'The server holds your CODEWRX_API_KEY and serves this backend. Every game in this backend can play on it.',
  },
  not_linked: {
    label: 'Not linked to your account',
    text:
      "The server answers, but its CODEWRX_API_KEY isn't a key of the codewrx account that owns this backend. Set a " +
      'key from your Settings ▸ API Keys and restart the server. A backend made today is picked up within minutes, the first ' +
      'time one of its players joins.',
  },
  key_missing: {
    label: 'Key missing or plan ended',
    text:
      'The server has no CODEWRX_API_KEY, or codewrx refused it because the plan of its account has ended. Make a key ' +
      "in Settings ▸ API Keys, set it in the server's environment and restart it, or renew your plan.",
  },
  waiting: {
    label: 'Waiting for codewrx',
    text: 'The server has a key but has not heard back from codewrx yet. Check again in a minute.',
  },
  older: {
    label: 'Older server',
    text: "This server is older than 3.0 and doesn't use your codewrx account. Update it to the latest version.",
  },
  unreachable: {
    label: 'Unreachable',
    text: 'The game server did not answer. Check the address and that the server is running.',
  },
};

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/**
 * Posts an action to the project's game server route.
 * @param projectId - The open project's id.
 * @param body - The action and its fields.
 * @returns The answer, or the refusal.
 */
async function postServerAction<Value>(
  projectId: string,
  body: { action: 'check' | 'save'; gameServerUrl: string },
): Promise<BackendCallResult<Value>> {
  let response: Response;

  try {
    response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/backend/server`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE, details: {} };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: answer as Value };
  }

  return {
    ok: false,
    httpStatus: response.status,
    reason: typeof answer?.reason === 'string' ? answer.reason : null,
    message: typeof answer?.message === 'string' ? answer.message : 'Something went wrong. Please try again.',
    details: {},
  };
}

/** What the section shows after **Check**: the server's answer, or that it did not answer. */
type CheckOutcome = { state: 'answered'; answer: GameServerCheck } | { state: 'unreachable' };

/**
 * The line a *Ready* server adds while the account's plan notice is open.
 * @param noticeEndsAt - ISO time the notice ends.
 * @returns The sentence.
 */
function noticeEndsText(noticeEndsAt: string): string {
  return `Your plan has ended: the server keeps admitting players until ${formatDay(noticeEndsAt)}. Renew to keep it running.`;
}

/**
 * What the check found, in plain words: a label and a sentence beside an icon, so the state never rests on colour.
 * @param props - The outcome.
 * @returns The result.
 */
function CheckResult({ outcome }: { outcome: CheckOutcome }) {
  const checkState: GameServerCheckState = outcome.state === 'answered' ? outcome.answer.readiness : 'unreachable';
  const { label, text } = GAME_SERVER_CHECK_TEXT[checkState];
  const isReady = checkState === 'ready';
  const version = outcome.state === 'answered' ? outcome.answer.version : null;
  const noticeEndsAt = outcome.state === 'answered' ? outcome.answer.noticeEndsAt : null;

  return (
    <div
      role="status"
      aria-label="Server check"
      className={classNames(
        'flex items-start gap-2 rounded-md border p-3',
        isReady ? 'border-green-500/40 bg-green-500/5' : 'border-amber-500/40 bg-amber-500/5',
      )}
    >
      <span
        className={classNames(
          'mt-0.5 shrink-0 text-base',
          isReady
            ? 'i-ph:check-circle text-green-600 dark:text-green-400'
            : 'i-ph:warning-circle text-amber-600 dark:text-amber-400',
        )}
        aria-hidden="true"
      />
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        <p className="font-semibold text-bolt-elements-textPrimary">
          {label}
          {version && <span className="font-normal text-bolt-elements-textSecondary"> · version {version}</span>}
        </p>
        <p className="text-bolt-elements-textSecondary">{text}</p>
        {isReady && noticeEndsAt && <p className="text-bolt-elements-textSecondary">{noticeEndsText(noticeEndsAt)}</p>}
      </div>
    </div>
  );
}

/**
 * The Game server section.
 * @param props - The section props.
 * @returns The section.
 */
export function GameServerSection({ projectId, status, reloadStatus }: BackendSectionProps) {
  const fieldId = useId();
  const [address, setAddress] = useState(status.settings.gameServerUrl ?? '');
  const [isBusy, setIsBusy] = useState(false);
  const [checkOutcome, setCheckOutcome] = useState<CheckOutcome | null>(null);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);
  const hasBackend = status.supabase !== null && status.settings.gameId !== null;

  if (!hasBackend) {
    return (
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <p className={PANEL_TEXT}>A game server is checked against this game's backend. Set one up first.</p>
        <div>
          <button
            type="button"
            className={PANEL_PRIMARY_BUTTON}
            onClick={() => openBackendPanel(projectId, 'supabase')}
          >
            Set up a backend for this game
          </button>
        </div>
      </div>
    );
  }

  const check = async () => {
    setIsBusy(true);
    setRefusal(null);
    setCheckOutcome(null);

    const answer = await postServerAction<GameServerCheck>(projectId, { action: 'check', gameServerUrl: address });

    setIsBusy(false);

    if (answer.ok) {
      setCheckOutcome({ state: 'answered', answer: answer.value });
    } else if (answer.reason === 'server_unreachable') {
      setCheckOutcome({ state: 'unreachable' });
    } else {
      setRefusal(answer);
    }
  };

  const save = async () => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await postServerAction<{ gameServerUrl: string }>(projectId, {
      action: 'save',
      gameServerUrl: address,
    });

    if (!answer.ok) {
      setIsBusy(false);
      setRefusal(answer);

      return;
    }

    const current = await readProjectBackendSettings(projectId).catch(() => status.settings);
    const saveRefusal = await savePanelSettings(projectId, {
      ...current,
      gameServerUrl: answer.value.gameServerUrl,
    });

    setAddress(answer.value.gameServerUrl);
    setIsBusy(false);

    if (saveRefusal) {
      setRefusal(saveRefusal);
      return;
    }

    await reloadStatus();
    toast.success('The game server address is saved.');
  };

  const hasAddress = address.trim().length > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <h3 className={PANEL_HEADING}>Your game server</h3>
        <p className={PANEL_TEXT}>{GAME_SERVER_SETUP_TEXT}</p>
        <p className={PANEL_TEXT}>{GAME_SERVER_KEY_TEXT}</p>
        <label htmlFor={fieldId} className="text-sm text-bolt-elements-textPrimary">
          Server address
        </label>
        <input
          id={fieldId}
          className={PANEL_INPUT}
          inputMode="url"
          placeholder="https://games.example.com"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            setCheckOutcome(null);
          }}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            disabled={isBusy || !hasAddress}
            onClick={() => void check()}
          >
            <span className="i-ph:pulse" aria-hidden="true" />
            Check
          </button>
          <button
            type="button"
            className={PANEL_PRIMARY_BUTTON}
            disabled={isBusy || !hasAddress}
            onClick={() => void save()}
          >
            Save
          </button>
        </div>
        {checkOutcome && <CheckResult outcome={checkOutcome} />}
        {refusal && <RefusalMessage refusal={refusal} />}
      </div>
    </div>
  );
}
