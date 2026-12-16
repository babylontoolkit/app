/**
 * Sign-in: Discord sign-in for this game, the addresses players may return to, and the Discord Activity note
 * (supabase-game-backend T6, D44, *Screen text*).
 *
 * The Discord client secret goes straight to the project's own Supabase and never comes back; the field is
 * cleared after saving. Every address save also sends the project's live published address, so a shared game
 * can always sign in.
 */
import { useId, useState } from 'react';
import { toast } from 'react-toastify';
import { loadProjectGame } from '~/components/share/project-game';
import { postSignInAction, saveProjectBackendSettings, type BackendCallRefusal } from '~/lib/game-backend/backend-api';
import type { SetupQuestion } from '~/lib/game-backend/project-settings';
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
import { QuestionDialog, RefusalMessage, sharedProjectText, useLocalProjectNames } from './SupabaseSection';

/** Discord's developer portal. */
const DISCORD_APPLICATIONS_URL = 'https://discord.com/developers/applications';

/**
 * The origin of the project's live published game, or `null` when it is not published.
 * @param projectId - The project id.
 * @returns The origin, e.g. `https://kart.codewrx.games`.
 */
async function publishedAddressOf(projectId: string): Promise<string | null> {
  try {
    const game = await loadProjectGame(projectId);
    return game.link.kind === 'live' ? new URL(game.link.game.url).origin : null;
  } catch {
    return null;
  }
}

/**
 * A text with a copy button.
 * @param props - The text.
 * @returns The row.
 */
function CopyableText({ text }: { text: string }) {
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const isCopied = copiedText === text;

  const copy = async () => {
    await navigator.clipboard.writeText(text);

    // No timer resets the label (the panel runs no timers); it reads "Copied" until the text changes.
    setCopiedText(text);
  };

  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-bolt-elements-background-depth-3 px-2 py-1 text-xs">
        {text}
      </code>
      <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => void copy()}>
        <span className={isCopied ? 'i-ph:check' : 'i-ph:copy'} aria-hidden="true" />
        {isCopied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/**
 * The Discord walkthrough and its form.
 * @param props - The section props.
 * @returns The card.
 */
function DiscordSignIn({ projectId, status, reloadStatus }: BackendSectionProps) {
  const supabaseRef = status.supabase?.ref ?? '';
  const fieldIds = { clientId: useId(), clientSecret: useId() };
  const [clientId, setClientId] = useState(status.signIn?.discordClientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [question, setQuestion] = useState<SetupQuestion | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);
  const sharedNames = useLocalProjectNames(status.sharedWith.map((shared) => shared.projectId));

  const save = async (answers: Record<string, string> = {}) => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await postSignInAction(projectId, {
      action: 'discord',
      clientId,
      clientSecret,
      answers,
      gameId: status.settings.gameId,
    });

    setIsBusy(false);

    if (answer.ok) {
      setClientSecret('');
      setQuestion(null);
      await saveProjectBackendSettings(answer.value.settings);
      await reloadStatus();
      toast.success('Discord sign-in is saved.');
    } else if (answer.reason === 'setup_question') {
      setQuestion(((answer.details.questions as SetupQuestion[] | undefined) ?? [])[0] ?? null);
    } else {
      setRefusal(answer);
    }
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Discord sign-in</h3>
      <ol className="list-decimal pl-5 flex flex-col gap-2 text-sm text-bolt-elements-textPrimary">
        <li>
          Open{' '}
          <a className="underline" href={DISCORD_APPLICATIONS_URL} target="_blank" rel="noreferrer">
            Discord's developer portal
          </a>{' '}
          and press <strong>New Application</strong>.
        </li>
        <li className="flex flex-col gap-1.5">
          In <strong>OAuth2</strong>, add this redirect:
          <CopyableText text={`https://${supabaseRef}.supabase.co/auth/v1/callback`} />
        </li>
        <li>Paste the application's Client ID and Client Secret here.</li>
      </ol>

      {sharedNames.length > 0 && (
        <p className="text-sm text-amber-700 dark:text-amber-300">{sharedProjectText(sharedNames)}</p>
      )}

      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label htmlFor={fieldIds.clientId} className="text-sm text-bolt-elements-textPrimary">
          Client ID
        </label>
        <input
          id={fieldIds.clientId}
          className={PANEL_INPUT}
          inputMode="numeric"
          value={clientId}
          onChange={(event) => setClientId(event.target.value.trim())}
        />
        <label htmlFor={fieldIds.clientSecret} className="text-sm text-bolt-elements-textPrimary">
          Client Secret
        </label>
        <input
          id={fieldIds.clientSecret}
          type="password"
          autoComplete="off"
          className={PANEL_INPUT}
          value={clientSecret}
          placeholder={status.signIn?.discordClientId ? 'Saved in your Supabase — paste again to replace' : ''}
          onChange={(event) => setClientSecret(event.target.value)}
        />
        <div>
          <button
            type="submit"
            className={PANEL_PRIMARY_BUTTON}
            disabled={isBusy || clientId.length === 0 || clientSecret.length === 0}
          >
            Save Discord sign-in
          </button>
        </div>
      </form>
      {question && (
        <QuestionDialog
          question={question}
          onAnswer={(answer) => void save({ [question.id]: answer })}
          onCancel={() => setQuestion(null)}
        />
      )}
      {refusal && <RefusalMessage refusal={refusal} />}
    </div>
  );
}

/**
 * The addresses Supabase may send players back to after signing in.
 * @param props - The section props.
 * @returns The card.
 */
function AllowedAddresses({ projectId, status, reloadStatus }: BackendSectionProps) {
  const fieldId = useId();
  const [addresses, setAddresses] = useState<string[]>(status.signIn?.allowedAddresses ?? []);
  const [draft, setDraft] = useState('');
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const save = async (next: string[]) => {
    setRefusal(null);

    const answer = await postSignInAction(projectId, {
      action: 'addresses',
      addresses: next,
      publishedAddress: await publishedAddressOf(projectId),
      gameId: status.settings.gameId,
    });

    if (answer.ok) {
      setAddresses(answer.value.signIn?.allowedAddresses ?? next);
      setDraft('');
      await reloadStatus();
    } else {
      setRefusal(answer);
    }
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Allowed addresses</h3>
      <p className={PANEL_TEXT}>
        Where players may return after signing in. The preview, your published game and the local servers are always
        allowed.
      </p>
      {addresses.length > 0 && (
        <ul className="flex flex-col gap-1">
          {addresses.map((address) => (
            <li key={address} className="flex items-center justify-between gap-2 text-sm">
              <code className="truncate">{address}</code>
              <button
                type="button"
                className={PANEL_SECONDARY_BUTTON}
                onClick={() => void save(addresses.filter((kept) => kept !== address))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save([...addresses, draft.trim()]);
        }}
      >
        <label htmlFor={fieldId} className="sr-only">
          Address to allow
        </label>
        <input
          id={fieldId}
          className={PANEL_INPUT}
          value={draft}
          placeholder="https://my-game.example.com"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className={PANEL_SECONDARY_BUTTON} disabled={draft.trim().length === 0}>
          Add
        </button>
      </form>
      {refusal && <RefusalMessage refusal={refusal} />}
    </div>
  );
}

/**
 * The Discord Activity note and its checkbox.
 * @param props - The section props.
 * @returns The card.
 */
function ActivityMapping({ projectId, status, reloadStatus }: BackendSectionProps) {
  const supabaseRef = status.supabase?.ref ?? '';
  const [isDone, setIsDone] = useState(status.signIn?.activityMappingDone ?? false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const toggle = async (done: boolean) => {
    setIsDone(done);
    setRefusal(null);

    const answer = await postSignInAction(projectId, {
      action: 'activity-mapping',
      done,
      gameId: status.settings.gameId,
    });

    if (answer.ok) {
      await reloadStatus();
    } else {
      setIsDone(!done);
      setRefusal(answer);
    }
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-2')}>
      <h3 className={PANEL_HEADING}>Discord Activity</h3>
      <p className={PANEL_TEXT}>
        For a Discord Activity, add the URL mapping /supabase → {supabaseRef}.supabase.co in Discord's portal
        (Activities → URL Mappings).
      </p>
      <label className="inline-flex items-center gap-2 text-sm text-bolt-elements-textPrimary">
        <input type="checkbox" checked={isDone} onChange={(event) => void toggle(event.target.checked)} />I added the
        URL mapping
      </label>
      {refusal && <RefusalMessage refusal={refusal} />}
    </div>
  );
}

/**
 * The Sign-in section.
 * @param props - The section props.
 * @returns The section.
 */
export function SignInSection(props: BackendSectionProps) {
  if (props.status.supabase === null) {
    return (
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <p className={PANEL_TEXT}>Sign-in needs a backend first.</p>
        <div>
          <button
            type="button"
            className={PANEL_PRIMARY_BUTTON}
            onClick={() => openBackendPanel(props.projectId, 'supabase')}
          >
            Set up a backend for this game
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <DiscordSignIn {...props} />
      <AllowedAddresses {...props} />
      <ActivityMapping {...props} />
    </div>
  );
}
