/**
 * Sign-in: CODEWRX signs every game's players in with Discord in the browser (game-services-gate D5), so the
 * section offers no choice of sign-in provider and asks for no Discord key. It holds the name players see on the
 * CODEWRX sign-in question and the addresses CODEWRX may send them back to (codewrx-player-services T8, D19, D20).
 *
 * A project with a Game Backend may also run as a Discord Activity (game-services-gate D7): the Activity signs in
 * through the Game Backend's `/activity/sign-in`, which needs the developer's own Discord application. Its Client ID
 * and Client Secret, and the Activity's URL mapping, sit under the "Advanced: Discord Activity" heading, shown only
 * with a Game Backend. The client secret goes straight to the project's own Supabase and never comes back; the
 * field is cleared after saving.
 *
 * A status that carries no Player Services (they could not be read) still says that CODEWRX handles sign-in, and
 * sends nothing to the Player Services route.
 */
import { useId, useState, type FormEvent } from 'react';
import { toast } from 'react-toastify';
import { postSignInAction, savePanelSettings, type BackendCallRefusal } from '~/lib/game-backend/backend-api';
import { postPlayerServicesSetting } from '~/lib/game-backend/player-services-api';
import type { PlayerServicesStatus, SetupQuestion } from '~/lib/game-backend/project-settings';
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

/** What the panel says on an App Builder that has no player store or Discord application yet. */
export const PLAYER_SERVICES_NOT_SET_UP_TEXT = 'CODEWRX Player Services are not set up on this server yet.';

/** What the Sign-in section says about who signs players in: always CODEWRX, with nothing to set up. */
export const CODEWRX_SIGN_IN_TEXT =
  'Players sign in with Discord through CODEWRX. You do not need a Discord application, a Client ID or a Client Secret.';

/** The heading of the disclosure that holds the Discord Activity's own application and its URL mapping. */
export const DISCORD_ACTIVITY_HEADING = 'Advanced: Discord Activity';

/** The longest game name on the sign-in question, in characters (the route's limit). */
const MAXIMUM_GAME_NAME_LENGTH = 80;

/** What every card of CODEWRX sign-in receives: the section props and the game's Player Services. */
interface PlayerServicesCardProps extends BackendSectionProps {
  playerServices: PlayerServicesStatus;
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
 * The Discord Activity's own application: the walkthrough and the form for its Client ID and Client Secret, which
 * the Game Backend's `/activity/sign-in` uses to sign a player in inside Discord.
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

      const saveRefusal = await savePanelSettings(projectId, answer.value.settings);

      await reloadStatus();

      if (saveRefusal) {
        setRefusal(saveRefusal);
        return;
      }

      toast.success("The Discord Activity's application is saved.");
    } else if (answer.reason === 'setup_question') {
      setQuestion(((answer.details.questions as SetupQuestion[] | undefined) ?? [])[0] ?? null);
    } else {
      setRefusal(answer);
    }
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Discord Activity application</h3>
      <p className={PANEL_TEXT}>
        A Discord Activity signs players in with your own Discord application, through this game's Game Backend. The
        browser sign-in stays with CODEWRX.
      </p>
      <ol className="list-decimal pl-5 flex flex-col gap-2 text-sm text-bolt-elements-textPrimary">
        <li>
          Open{' '}
          <a className="underline" href={DISCORD_APPLICATIONS_URL} target="_blank" rel="noreferrer">
            Discord's developer portal
          </a>{' '}
          and open your Activity's application, or press <strong>New Application</strong>.
        </li>
        <li className="flex flex-col gap-1.5">
          In <strong>OAuth2</strong>, add this redirect:
          <CopyableText text={`https://${supabaseRef}.supabase.co/auth/v1/callback`} />
        </li>
        <li>Paste the application's Client ID and Client Secret here. Only your Game Backend keeps the secret.</li>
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
            Save Activity application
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
 * The name players see on the CODEWRX sign-in question.
 * @param props - The section props and the game's Player Services.
 * @returns The card.
 */
function GameNameCard({ projectId, reloadStatus, playerServices }: PlayerServicesCardProps) {
  const fieldId = useId();
  const [savedName, setSavedName] = useState(playerServices.title);
  const [name, setName] = useState(playerServices.title);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);
  const typedName = name.trim();

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setIsBusy(true);
    setRefusal(null);

    const answer = await postPlayerServicesSetting(projectId, { action: 'game-name', title: typedName });

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    setSavedName(answer.value.title);
    setName(answer.value.title);
    await reloadStatus();
    toast.success('The game name is saved.');
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Game name players see</h3>
      <p className={PANEL_TEXT}>
        CODEWRX asks each player once whether this game may know who they are, and names the game. Without a name here,
        players see your published game's title, or “Untitled game”.
      </p>
      <form className="flex gap-2" onSubmit={(event) => void save(event)}>
        <label htmlFor={fieldId} className="sr-only">
          Game name
        </label>
        <input
          id={fieldId}
          className={PANEL_INPUT}
          autoComplete="off"
          maxLength={MAXIMUM_GAME_NAME_LENGTH}
          placeholder="Untitled game"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="submit"
          className={PANEL_SECONDARY_BUTTON}
          disabled={isBusy || typedName.length === 0 || typedName === savedName}
        >
          Save
        </button>
      </form>
      {refusal && <RefusalMessage refusal={refusal} />}
    </div>
  );
}

/**
 * The addresses CODEWRX may send a player back to after signing in: the fixed ones every game has, and the
 * developer's own.
 * @param props - The section props and the game's Player Services.
 * @returns The card.
 */
function ReturnAddressesCard({ projectId, reloadStatus, playerServices }: PlayerServicesCardProps) {
  const fieldId = useId();
  const [addresses, setAddresses] = useState<string[]>(playerServices.returnAddresses);
  const [draft, setDraft] = useState('');
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const save = async (next: string[]) => {
    setRefusal(null);

    const answer = await postPlayerServicesSetting(projectId, { action: 'addresses', addresses: next });

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    setAddresses(answer.value.returnAddresses);
    setDraft('');
    await reloadStatus();
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Where sign-in may return</h3>
      <p className={PANEL_TEXT}>
        After signing in, CODEWRX sends a player back only to one of these addresses. The preview and the local servers
        are always allowed:
      </p>
      <ul className="flex flex-col gap-1.5" aria-label="Addresses that are always allowed">
        {playerServices.fixedReturnAddresses.map((address) => (
          <li key={address}>
            <CopyableText text={address} />
          </li>
        ))}
      </ul>
      <p className={PANEL_TEXT}>Your published codewrx.games addresses are allowed automatically.</p>

      {addresses.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Addresses you added">
          {addresses.map((address) => (
            <li key={address} className="flex items-center justify-between gap-2 text-sm">
              <code className="truncate">{address}</code>
              <button
                type="button"
                className={PANEL_SECONDARY_BUTTON}
                aria-label={`Remove ${address}`}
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
          Address sign-in may return to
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
 * Who signs this game's players in: always CODEWRX, whatever else the project has (game-services-gate D5).
 * @param props - The game's Player Services, or `null` when they could not be read.
 * @returns The card.
 */
function CodewrxSignInCard({ playerServices }: { playerServices: PlayerServicesStatus | null }) {
  const isPaused = playerServices?.isConfigured === true && playerServices.access === 'offline';

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Sign-in is handled by CODEWRX</h3>
      <p className={PANEL_TEXT}>{CODEWRX_SIGN_IN_TEXT}</p>
      {playerServices?.isConfigured === false && <p className={PANEL_TEXT}>{PLAYER_SERVICES_NOT_SET_UP_TEXT}</p>}
      {isPaused && <p className="text-sm text-amber-700 dark:text-amber-300">Paused — your plan has ended.</p>}
    </div>
  );
}

/**
 * The advanced heading for a Discord Activity: the developer's own Discord application, whose Client ID and Client
 * Secret the Game Backend's `/activity/sign-in` uses, and the Activity's URL mapping. An Activity runs only with a
 * Game Backend, so without one the heading is not shown at all.
 * @param props - The section props.
 * @returns The disclosure, or `null` for a project without a Game Backend.
 */
function DiscordActivityDisclosure(props: BackendSectionProps) {
  const [isOpen, setIsOpen] = useState(false);

  if (props.status.supabase === null) {
    return null;
  }

  return (
    <details open={isOpen} onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium text-bolt-elements-textPrimary">
        {DISCORD_ACTIVITY_HEADING}
      </summary>
      <div className="mt-4 flex flex-col gap-4">
        <DiscordSignIn {...props} />
        <ActivityMapping {...props} />
      </div>
    </details>
  );
}

/**
 * The Sign-in section.
 * @param props - The section props.
 * @returns The section.
 */
export function SignInSection(props: BackendSectionProps) {
  // A status read before Player Services existed carries no such field at all.
  const playerServices = props.status.playerServices ?? null;

  return (
    <div className="flex flex-col gap-4">
      <CodewrxSignInCard playerServices={playerServices} />
      {playerServices !== null && (
        <>
          <GameNameCard {...props} playerServices={playerServices} />
          <ReturnAddressesCard {...props} playerServices={playerServices} />
        </>
      )}
      <DiscordActivityDisclosure {...props} />
    </div>
  );
}
