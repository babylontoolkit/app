/**
 * Who can play: the game's play mode — Anyone, Discord Player or Discord Invite Only — and its Discord Invite Only
 * list (supabase-game-backend T14, D11–D13, D57, *Screen text*).
 *
 * Picking a mode saves it at once; players get it at their next call. The two sign-in modes can be picked only
 * when this game's Discord sign-in is Ready (the route checks again). The list belongs to this game alone and is
 * kept whatever the mode, so changing to another mode and back loses nothing. There are no exceptions: the
 * developer needs an entry too, which **Add me** adds with the note *Developer*.
 */
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { toast } from 'react-toastify';
import type { BackendCallRefusal, BackendCallResult } from '~/lib/game-backend/backend-api';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
import type { InviteEntryView, PlayAccessState, PlayMode } from '~/routes/api.projects.$projectId.backend.access';
import { classNames } from '~/utils/classNames';
import type { BackendSectionProps } from '~/components/game-backend/section-components';
import {
  PANEL_CARD,
  PANEL_DANGER_BUTTON,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';
import { RefusalMessage } from './SupabaseSection';

/** The warning both sign-in modes carry (*Screen text*). */
export const SIGN_IN_MODES_WARNING =
  "Both sign-in modes stop people from playing normally and from everything online. They do not hide the game's files from someone determined.";

/** The warning of an Invite Only game whose list is empty (*Screen text*). */
export const EMPTY_LIST_WARNING = 'Nobody is on the list, so nobody can play.';

/** Why the sign-in modes cannot be picked yet. */
export const SIGN_IN_NOT_READY_TEXT =
  'Discord Player and Discord Invite Only ask players to sign in with Discord. Set up Discord sign-in for this game first.';

/** The note **Add me** gives the developer's own entry. */
export const DEVELOPER_NOTE = 'Developer';

/** The longest note the kit keeps, in characters. */
const MAXIMUM_NOTE_LENGTH = 500;

/** The longest Discord username, in characters. */
const MAXIMUM_USERNAME_LENGTH = 32;

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** One play mode as the panel describes it: spec §9's table in words. */
interface PlayModeChoice {
  mode: PlayMode;
  label: string;
  signIn: string;
  whoGetsIn: string;
}

/** The three modes, in the order the panel shows them. */
const PLAY_MODE_CHOICES: readonly PlayModeChoice[] = [
  {
    mode: 'anyone',
    label: 'Anyone',
    signIn: 'Only for online features: rooms, saves, posting scores, buying.',
    whoGetsIn: 'Everyone.',
  },
  {
    mode: 'discord_player',
    label: 'Discord Player',
    signIn: 'Before anything can be played, offline play included.',
    whoGetsIn: 'Everyone with a Discord account.',
  },
  {
    mode: 'discord_invite_only',
    label: 'Discord Invite Only',
    signIn: 'Before anything can be played, offline play included.',
    whoGetsIn: "Only Discord accounts on this game's list.",
  },
];

/** A change the access route makes. */
type AccessChange =
  | { action: 'mode'; mode: PlayMode }
  | { action: 'add'; username: string; note: string }
  | { action: 'remove' | 'free'; username: string };

/**
 * Calls the project's access route and reads its JSON answer; never throws.
 * @param projectId - The open project's id.
 * @param gameId - The game ID of the project's settings.
 * @param change - The change to make, or `null` to read.
 * @returns The game's play mode and list, or the refusal.
 */
async function callAccessRoute(
  projectId: string,
  gameId: string,
  change: AccessChange | null,
): Promise<BackendCallResult<PlayAccessState>> {
  const path = `/api/projects/${encodeURIComponent(projectId)}/backend/access`;
  let response: Response;

  try {
    response =
      change === null
        ? await fetch(`${path}?gameId=${encodeURIComponent(gameId)}`, { credentials: 'same-origin' })
        : await fetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...change, gameId }),
            credentials: 'same-origin',
          });
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE, details: {} };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: answer as unknown as PlayAccessState };
  }

  return {
    ok: false,
    httpStatus: response.status,
    reason: typeof answer?.reason === 'string' ? answer.reason : null,
    message: typeof answer?.message === 'string' ? answer.message : 'Something went wrong. Please try again.',
    details: {},
  };
}

/**
 * The label of a play mode.
 * @param mode - The mode.
 * @returns Its name on screen, e.g. `Discord Invite Only`.
 */
function playModeLabel(mode: PlayMode): string {
  return PLAY_MODE_CHOICES.find((choice) => choice.mode === mode)?.label ?? mode;
}

/**
 * Formats when an entry locked.
 * @param firstSignInAt - The ISO time of the first sign-in.
 * @returns The date in the browser's language.
 */
function formatSignInDate(firstSignInAt: string): string {
  const date = new Date(firstSignInAt);

  return Number.isNaN(date.getTime()) ? firstSignInAt : date.toLocaleDateString();
}

/**
 * Says whether an entry is locked to a Discord account, and since when.
 * @param entry - The entry.
 * @returns The sentence.
 */
function lockTextOf(entry: InviteEntryView): string {
  if (!entry.locked) {
    return 'Not signed in yet';
  }

  if (entry.firstSignInAt === null) {
    return 'Locked to the account that first signed in';
  }

  return `Locked to the account that first signed in on ${formatSignInDate(entry.firstSignInAt)}`;
}

/** The props of `PlayModePicker`. */
interface PlayModePickerProps {
  mode: PlayMode;
  isSignInReady: boolean;
  isBusy: boolean;
  onPick: (mode: PlayMode) => void;
  onSetUpSignIn: () => void;
}

/**
 * The three modes as radio cards, the sign-in modes disabled with the reason until sign-in is Ready.
 * @param props - The current mode, whether sign-in is Ready, and what to do on a pick.
 * @returns The picker.
 */
function PlayModePicker({ mode, isSignInReady, isBusy, onPick, onSetUpSignIn }: PlayModePickerProps) {
  const groupName = useId();
  const reasonId = useId();

  /*
   * A disabled radio can still report a change where the browser lets a synthetic click through, so the
   * pick is refused here too; the route refuses it a third time.
   */
  const pick = (choice: PlayModeChoice) => {
    const isLocked = choice.mode !== 'anyone' && !isSignInReady;

    if (isBusy || isLocked || choice.mode === mode) {
      return;
    }

    onPick(choice.mode);
  };

  return (
    <fieldset className="flex flex-col gap-2" disabled={isBusy}>
      <legend className="sr-only">Who can play</legend>
      {PLAY_MODE_CHOICES.map((choice) => {
        const needsSignIn = choice.mode !== 'anyone';
        const isDisabled = needsSignIn && !isSignInReady;
        const isPicked = choice.mode === mode;

        return (
          <label
            key={choice.mode}
            className={classNames(
              'flex gap-3 rounded-md border p-3',
              isPicked
                ? 'border-bolt-elements-borderColorActive bg-bolt-elements-background-depth-3'
                : 'border-bolt-elements-borderColor',
              isDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
            )}
          >
            <input
              type="radio"
              name={groupName}
              className="mt-1"
              value={choice.mode}
              checked={isPicked}
              disabled={isDisabled}
              aria-describedby={isDisabled ? reasonId : undefined}
              onChange={() => pick(choice)}
            />
            <span className="flex flex-col gap-1">
              <span className="text-sm font-semibold text-bolt-elements-textPrimary">
                {choice.label}
                {choice.mode === 'anyone' && (
                  <span className="font-normal text-bolt-elements-textTertiary"> (the default)</span>
                )}
              </span>
              <span className={PANEL_TEXT}>
                <span className="text-bolt-elements-textPrimary">Sign in with Discord: </span>
                {choice.signIn}
              </span>
              <span className={PANEL_TEXT}>
                <span className="text-bolt-elements-textPrimary">Who gets in: </span>
                {choice.whoGetsIn}
              </span>
            </span>
          </label>
        );
      })}
      {!isSignInReady && (
        <div id={reasonId} className="flex flex-wrap items-center gap-2">
          <p className={classNames(PANEL_TEXT, 'flex items-center gap-1.5')}>
            <span className="i-ph:lock-simple shrink-0" aria-hidden="true" />
            {SIGN_IN_NOT_READY_TEXT}
          </p>
          <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onSetUpSignIn}>
            Set up sign-in
          </button>
        </div>
      )}
    </fieldset>
  );
}

/** The props of `InviteEntryRow`. */
interface InviteEntryRowProps {
  entry: InviteEntryView;
  isBusy: boolean;
  onFree: (username: string) => void;
  onRemove: (username: string) => void;
}

/**
 * One entry of the list: its username, note and lock, with **Free** for a locked one and **Remove**.
 * @param props - The entry and its actions.
 * @returns The row.
 */
function InviteEntryRow({ entry, isBusy, onFree, onRemove }: InviteEntryRowProps) {
  const lockText = lockTextOf(entry);

  return (
    <li className="flex flex-wrap items-center gap-3 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-bolt-elements-textPrimary">{entry.username}</span>
        {entry.note && <span className="text-xs text-bolt-elements-textSecondary">{entry.note}</span>}
        <span className="flex items-center gap-1 text-xs text-bolt-elements-textTertiary">
          <span className={entry.locked ? 'i-ph:lock-simple' : 'i-ph:clock'} aria-hidden="true" />
          {lockText}
        </span>
      </div>
      <div className="flex gap-2">
        {entry.locked && (
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            disabled={isBusy}
            title="Let the next sign-in with this username lock the entry again"
            onClick={() => onFree(entry.username)}
          >
            Free
          </button>
        )}
        <button
          type="button"
          className={PANEL_DANGER_BUTTON}
          disabled={isBusy}
          aria-label={`Remove ${entry.username}`}
          onClick={() => onRemove(entry.username)}
        >
          Remove
        </button>
      </div>
    </li>
  );
}

/** The props of `InviteListCard`. */
interface InviteListCardProps {
  state: PlayAccessState;
  isBusy: boolean;
  onChange: (change: AccessChange) => Promise<boolean>;
}

/**
 * The game's Discord Invite Only list: add a username with a note, **Add me**, and every entry.
 * @param props - The state and how to change it.
 * @returns The card.
 */
function InviteListCard({ state, isBusy, onChange }: InviteListCardProps) {
  const fieldIds = { username: useId(), note: useId(), ownUsername: useId() };
  const [username, setUsername] = useState('');
  const [note, setNote] = useState('');
  const [ownUsername, setOwnUsername] = useState('');
  const isInviteOnly = state.mode === 'discord_invite_only';

  const addEntry = async (event: FormEvent) => {
    event.preventDefault();

    if (await onChange({ action: 'add', username, note })) {
      setUsername('');
      setNote('');
    }
  };

  const addMe = async (event: FormEvent) => {
    event.preventDefault();

    if (await onChange({ action: 'add', username: ownUsername, note: DEVELOPER_NOTE })) {
      setOwnUsername('');
    }
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Discord Invite Only list</h3>
      <p className={PANEL_TEXT}>
        Only the Discord usernames on this game's list can play when the game is Discord Invite Only. Each game has its
        own list. A person's first sign-in locks their entry to their Discord account, so a later rename keeps their
        place and someone else who takes the old name is refused.
        {!isInviteOnly && ' The list is kept for when you pick Discord Invite Only.'}
      </p>

      {isInviteOnly && state.entries.length === 0 && (
        <p role="alert" className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-300">
          <span className="i-ph:warning shrink-0" aria-hidden="true" />
          {EMPTY_LIST_WARNING}
        </p>
      )}

      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(event) => void addMe(event)}>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.ownUsername} className="text-sm text-bolt-elements-textPrimary">
            Your Discord username
          </label>
          <input
            id={fieldIds.ownUsername}
            className={PANEL_INPUT}
            autoComplete="off"
            maxLength={MAXIMUM_USERNAME_LENGTH}
            placeholder="yourname"
            value={ownUsername}
            onChange={(event) => setOwnUsername(event.target.value)}
          />
        </div>
        <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy || ownUsername.trim().length === 0}>
          <span className="i-ph:user-plus" aria-hidden="true" />
          Add me
        </button>
      </form>
      <p className="text-xs text-bolt-elements-textTertiary">
        There are no exceptions: you need an entry too to play your own Discord Invite Only game.
      </p>

      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(event) => void addEntry(event)}>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.username} className="text-sm text-bolt-elements-textPrimary">
            Discord username
          </label>
          <input
            id={fieldIds.username}
            className={PANEL_INPUT}
            autoComplete="off"
            maxLength={MAXIMUM_USERNAME_LENGTH}
            placeholder="playername"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </div>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.note} className="text-sm text-bolt-elements-textPrimary">
            Note
          </label>
          <input
            id={fieldIds.note}
            className={PANEL_INPUT}
            maxLength={MAXIMUM_NOTE_LENGTH}
            placeholder="Who this is, e.g. Playtester"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        <button type="submit" className={PANEL_SECONDARY_BUTTON} disabled={isBusy || username.trim().length === 0}>
          <span className="i-ph:plus" aria-hidden="true" />
          Add
        </button>
      </form>
      <p className="text-xs text-bolt-elements-textTertiary">Adding a username already on the list changes its note.</p>

      {state.entries.length > 0 && (
        <ul
          className="flex flex-col divide-y divide-bolt-elements-borderColor border-t border-bolt-elements-borderColor"
          aria-label="Discord Invite Only list"
        >
          {state.entries.map((entry) => (
            <InviteEntryRow
              key={entry.username}
              entry={entry}
              isBusy={isBusy}
              onFree={(entryUsername) => void onChange({ action: 'free', username: entryUsername })}
              onRemove={(entryUsername) => void onChange({ action: 'remove', username: entryUsername })}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The Who can play section.
 * @param props - The section props.
 * @returns The section.
 */
export function WhoCanPlaySection({ projectId, status }: BackendSectionProps) {
  const gameId = status.settings.gameId;
  const isSignInReady = status.services.signIn.state === 'ready';
  const [state, setState] = useState<PlayAccessState | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const load = useCallback(async () => {
    if (status.supabase === null || gameId === null) {
      return;
    }

    const answer = await callAccessRoute(projectId, gameId, null);

    if (answer.ok) {
      setState(answer.value);
      setRefusal(null);
    } else {
      setRefusal(answer);
    }
  }, [projectId, gameId, status.supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  if (status.supabase === null || gameId === null) {
    return (
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <p className={PANEL_TEXT}>Who can play is set in this game's backend. Set one up first.</p>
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

  const change = async (accessChange: AccessChange): Promise<boolean> => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await callAccessRoute(projectId, gameId, accessChange);

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);

      return false;
    }

    setState(answer.value);

    if (accessChange.action === 'mode') {
      toast.success(`Who can play is now ${playModeLabel(answer.value.mode)}.`);
    }

    return true;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <h3 className={PANEL_HEADING}>Play mode</h3>
        <p className={PANEL_TEXT}>
          Pick who can play this game. It takes effect at once, needs no restart, and can be changed at any time. The
          game, the database and the game server all hold to it.
        </p>
        {state === null && refusal === null && <p className={PANEL_TEXT}>Reading who can play…</p>}
        {state !== null && (
          <PlayModePicker
            mode={state.mode}
            isSignInReady={isSignInReady}
            isBusy={isBusy}
            onPick={(mode) => void change({ action: 'mode', mode })}
            onSetUpSignIn={() => openBackendPanel(projectId, 'sign-in')}
          />
        )}
        {state !== null && state.mode !== 'anyone' && (
          <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-300">
            <span className="i-ph:shield-warning mt-0.5 shrink-0" aria-hidden="true" />
            {SIGN_IN_MODES_WARNING}
          </p>
        )}
        {refusal && <RefusalMessage refusal={refusal} />}
      </div>

      {state !== null && <InviteListCard state={state} isBusy={isBusy} onChange={change} />}
    </div>
  );
}
