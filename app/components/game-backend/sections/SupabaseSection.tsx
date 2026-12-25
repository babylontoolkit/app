/**
 * Supabase: connect an account, choose the Supabase project, name the game, see what setup will change, confirm
 * (supabase-game-backend T6, D5, D38, D39, *Screen text*).
 *
 * The access token never reaches the page after it is pasted: the server keeps it in an HttpOnly cookie. After a
 * setup the panel writes the project's public settings to `src/config/game-backend.json` and saves it.
 */
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { useStore } from '@nanostores/react';
import {
  applyBackendSetup,
  connectSupabaseToken,
  disconnectSupabase,
  fetchSupabaseConnection,
  planBackendSetup,
  postBackendAction,
  savePanelSettings,
  supabaseAuthorizeUrl,
  type BackendCallRefusal,
  type SupabaseConnection,
} from '~/lib/game-backend/backend-api';
import { isValidGameId, suggestGameId } from '~/lib/game-backend/game-id';
import {
  listenForSupabaseConnect,
  openSupabaseConnectWindow,
  SUPABASE_CONNECTED_PATH,
  type SupabaseConnectOutcome,
} from '~/lib/game-backend/supabase-connect-window';
import {
  EMPTY_BACKEND_SETTINGS,
  playerServicesFieldsOf,
  type BackendStatus,
  type SetupAnswer,
  type SetupPlan,
  type SetupQuestion,
  type SetupStep,
} from '~/lib/game-backend/project-settings';
import { listLocalProjects, projectFacts } from '~/lib/local-project';
import { classNames } from '~/utils/classNames';
import type { BackendSectionProps } from '~/components/game-backend/section-components';
import { PlanNotice, PLAN_REQUIRED_TEXT, PLANS_PATH } from '~/components/game-backend/PlanNotice';
import {
  PANEL_CARD,
  PANEL_DANGER_BUTTON,
  PANEL_HEADING,
  PANEL_INPUT,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';

/** Where a developer creates a new Supabase project. */
const NEW_SUPABASE_PROJECT_URL = 'https://supabase.com/dashboard/new';

/** Supabase's free plan allows this many active projects. */
const FREE_PLAN_PROJECT_LIMIT = 2;

/** The name of a shared project that is not in this computer's projects folder. */
export const MISSING_PROJECT_NAME = 'A project not on this computer';

/** What the panel says when the Supabase window closed without a connection. */
export const CONNECT_PROBLEM_TEXTS: Readonly<Record<Exclude<SupabaseConnectOutcome, 'connected'>, string>> = {
  denied: 'Supabase was not connected because the request was cancelled. You can try again.',
  failed: 'Supabase could not finish connecting. Try again.',
};

/** What each step kind says. */
const STEP_KIND_WORDS: Readonly<Record<SetupStep['kind'], { words: string; icon: string }>> = {
  add: { words: 'Add', icon: 'i-ph:plus-circle' },
  update: { words: 'Update', icon: 'i-ph:arrow-circle-up' },
  unchanged: { words: 'Already done', icon: 'i-ph:check-circle' },
};

/** What a Supabase project's status says. */
const PROJECT_STATUS_WORDS: Readonly<Record<string, string>> = {
  ACTIVE_HEALTHY: 'running',
  INACTIVE: 'paused',
  COMING_UP: 'starting',
  PAUSING: 'pausing',
  RESTORING: 'restoring',
};

/**
 * Names projects by id from this computer's projects folder.
 * @param projectIds - The ids to name.
 * @returns The names in the same order; a project not found here reads as `MISSING_PROJECT_NAME`.
 */
export function useLocalProjectNames(projectIds: readonly string[]): string[] {
  const [namesById, setNamesById] = useState<ReadonlyMap<string, string>>(new Map());
  const idsKey = projectIds.join(',');

  useEffect(() => {
    if (projectIds.length === 0) {
      return undefined;
    }

    let isCurrent = true;

    void listLocalProjects()
      .catch(() => undefined)
      .then((entries) => {
        if (!isCurrent) {
          return;
        }

        const names = new Map<string, string>();

        for (const entry of entries ?? []) {
          if (entry.kind === 'project') {
            names.set(entry.data.projectId, entry.data.name || entry.folderName);
          }
        }

        setNamesById(names);
      });

    return () => {
      isCurrent = false;
    };
  }, [idsKey]);

  return projectIds.map((projectId) => namesById.get(projectId) ?? MISSING_PROJECT_NAME);
}

/**
 * The shared-Supabase text (*Screen text*).
 * @param names - The other projects' names.
 * @returns The sentence.
 */
export function sharedProjectText(names: readonly string[]): string {
  return (
    `${names.join(', ')} already use${names.length === 1 ? 's' : ''} this Supabase project. They will share: player ` +
    'accounts and profiles, and Discord sign-in. Each game keeps its own saves, leaderboards, products, purchases, ' +
    'Xsolla keys and Discord Invite Only list.'
  );
}

/**
 * A refusal in words, with the plans link when a plan is needed.
 * @param props - The refusal.
 * @returns The alert.
 */
export function RefusalMessage({ refusal }: { refusal: BackendCallRefusal }) {
  if (refusal.reason === 'plan_required') {
    return (
      <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
        {PLAN_REQUIRED_TEXT}{' '}
        <a className="underline" href={PLANS_PATH}>
          See plans
        </a>
      </p>
    );
  }

  return (
    <p role="alert" className="text-sm text-red-600 dark:text-red-400">
      {refusal.message}
    </p>
  );
}

/** The props of `SupabaseConnect`. */
interface SupabaseConnectProps {
  connection: SupabaseConnection | null;
  onChange: (connection: SupabaseConnection) => void;
}

/**
 * Connects this browser session to a Supabase account: Supabase's approval page, in its own window, when the App
 * Builder has an OAuth app, and a pasted personal access token when it has none.
 * @param props - The current connection and what to do when it changes.
 * @returns The controls.
 */
export function SupabaseConnect({ connection, onChange }: SupabaseConnectProps) {
  const tokenFieldId = useId();
  const [token, setToken] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);
  const [connectProblem, setConnectProblem] = useState<string | null>(null);

  // The listener outlives a render, so it calls the newest `onChange`.
  const latestOnChange = useRef(onChange);
  latestOnChange.current = onChange;

  useEffect(() => {
    let isCurrent = true;

    const stopListening = listenForSupabaseConnect((outcome) => {
      if (outcome !== 'connected') {
        setConnectProblem(CONNECT_PROBLEM_TEXTS[outcome]);
        return;
      }

      void fetchSupabaseConnection().then((answer) => {
        if (!isCurrent) {
          return;
        }

        if (answer.ok) {
          setConnectProblem(answer.value.connected ? null : CONNECT_PROBLEM_TEXTS.failed);
          latestOnChange.current(answer.value);
        } else {
          setRefusal(answer);
        }
      });
    });

    return () => {
      isCurrent = false;
      stopListening();
    };
  }, []);

  /** Opens the window; when the browser blocks it, the link itself opens a new tab instead. */
  const connectInWindow = (event: MouseEvent<HTMLAnchorElement>) => {
    setConnectProblem(null);
    setRefusal(null);

    if (openSupabaseConnectWindow(event.currentTarget.href)) {
      event.preventDefault();
    }
  };

  const connectWithToken = async () => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await connectSupabaseToken(token);

    setIsBusy(false);
    setToken('');

    if (answer.ok) {
      onChange(answer.value);
    } else {
      setRefusal(answer);
    }
  };

  const forget = async () => {
    setIsBusy(true);

    const answer = await disconnectSupabase();

    setIsBusy(false);

    if (answer.ok) {
      onChange(answer.value);
    }
  };

  if (connection?.connected) {
    return (
      <div className={classNames(PANEL_CARD, 'flex items-center justify-between gap-3 flex-wrap')}>
        <p className="text-sm text-bolt-elements-textPrimary inline-flex items-center gap-2">
          <span className="i-ph:check-circle text-green-600 dark:text-green-400" aria-hidden="true" />
          Connected to Supabase: {connection.accountLabel}
        </p>
        <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={() => void forget()}>
          Use another Supabase account
        </button>
      </div>
    );
  }

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Connect your Supabase account</h3>
      <p className={PANEL_TEXT}>
        The backend lives in your own Supabase project. codewrx keeps the connection only while this browser is open.
      </p>
      {connection?.oauthAvailable && (
        <div>
          <a
            href={supabaseAuthorizeUrl(SUPABASE_CONNECTED_PATH)}
            target="_blank"
            rel="noreferrer"
            className={PANEL_PRIMARY_BUTTON}
            onClick={connectInWindow}
          >
            <span className="i-ph:database" aria-hidden="true" />
            Connect with Supabase
          </a>
        </div>
      )}
      {connection?.oauthAvailable === false && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void connectWithToken();
          }}
        >
          <label htmlFor={tokenFieldId} className="text-sm text-bolt-elements-textPrimary">
            Paste a Supabase personal access token
          </label>
          <div className="flex gap-2">
            <input
              id={tokenFieldId}
              type="password"
              autoComplete="off"
              className={PANEL_INPUT}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="sbp_…"
            />
            <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy || token.trim().length === 0}>
              Connect
            </button>
          </div>
          <a
            className="text-xs text-bolt-elements-textSecondary underline self-start"
            href="https://supabase.com/dashboard/account/tokens"
            target="_blank"
            rel="noreferrer"
          >
            Make a token in Supabase
          </a>
        </form>
      )}
      {connectProblem && (
        <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
          {connectProblem}
        </p>
      )}
      {refusal && <RefusalMessage refusal={refusal} />}
    </div>
  );
}

/**
 * Reads this browser session's Supabase connection once.
 * @returns The connection (`null` while loading) and its setter.
 */
function useSupabaseConnection(): [SupabaseConnection | null, (connection: SupabaseConnection) => void] {
  const [connection, setConnection] = useState<SupabaseConnection | null>(null);

  useEffect(() => {
    let isCurrent = true;

    void fetchSupabaseConnection().then((answer) => {
      if (isCurrent) {
        setConnection(answer.ok ? answer.value : { connected: false, accountLabel: null, oauthAvailable: false });
      }
    });

    return () => {
      isCurrent = false;
    };
  }, []);

  return [connection, setConnection];
}

/**
 * The connect controls on their own, for a panel whose status needs Supabase access first.
 * @param props - What to do once connected.
 * @returns The controls.
 */
export function SupabaseConnectPanel({ onConnected }: { onConnected: () => void }) {
  const [connection, setConnection] = useSupabaseConnection();

  return (
    <SupabaseConnect
      connection={connection}
      onChange={(next) => {
        setConnection(next);

        if (next.connected) {
          onConnected();
        }
      }}
    />
  );
}

/** The props of `QuestionDialog`. */
interface QuestionDialogProps {
  question: SetupQuestion;
  onAnswer: (answer: SetupAnswer) => void;
  onCancel: () => void;
}

/**
 * The words and buttons of each question.
 * @param question - The question.
 * @returns Its text and its two choices (the first answers, the second cancels).
 */
function questionWords(question: SetupQuestion): { text: string; answer: SetupAnswer; yes: string; no: string } {
  switch (question.id) {
    case 'game_id_taken':
      return {
        text: `A game with the ID "${question.gameId}" already exists in this Supabase project ("${question.name}"). Is this the same game?`,
        answer: 'same_game',
        yes: 'Yes, the same game',
        no: 'No, choose another ID',
      };
    case 'other_access_token_hook':
      return {
        text:
          `This Supabase project already runs another access-token hook (${question.uri}). codewrx needs its own ` +
          'hook to add the player ID to sign-ins. Replace it, or keep yours and finish sign-in yourself?',
        answer: 'replace',
        yes: 'Use the codewrx hook',
        no: 'Keep mine',
      };
    case 'other_discord_application':
      return {
        text: `This Supabase project signs in with another Discord application (${question.clientId}). Replace it?`,
        answer: 'replace',
        yes: 'Replace it',
        no: 'Cancel',
      };
    default:
      return {
        text:
          'Another codewrx account set up this Supabase project. Take it over? Its games keep their data; the other ' +
          "account's backend stops getting its pass.",
        answer: 'take_over',
        yes: 'Take it over',
        no: 'Cancel',
      };
  }
}

/**
 * A blocking question as a dialog over the section.
 * @param props - The question and what to do with the answer.
 * @returns The dialog.
 */
export function QuestionDialog({ question, onAnswer, onCancel }: QuestionDialogProps) {
  const words = questionWords(question);
  const titleId = useId();
  const firstButton = useRef<HTMLButtonElement>(null);

  useEffect(() => firstButton.current?.focus(), [question]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="rounded-lg border-2 border-amber-500/60 bg-bolt-elements-background-depth-1 p-4 flex flex-col gap-3 shadow-lg"
    >
      <p id={titleId} className="text-sm text-bolt-elements-textPrimary">
        {words.text}
      </p>
      <div className="flex flex-wrap gap-2">
        <button ref={firstButton} type="button" className={PANEL_PRIMARY_BUTTON} onClick={() => onAnswer(words.answer)}>
          {words.yes}
        </button>
        <button
          type="button"
          className={PANEL_SECONDARY_BUTTON}
          onClick={() => (question.id === 'other_access_token_hook' ? onAnswer('keep') : onCancel())}
        >
          {words.no}
        </button>
      </div>
    </div>
  );
}

/** The props of `SetupPlanView`. */
interface SetupPlanViewProps {
  plan: SetupPlan;
  isBusy: boolean;
  onConfirm: (answers: Partial<Record<SetupQuestion['id'], SetupAnswer>>) => void;
  onCancel: () => void;
}

/**
 * What setup will change, in plain lines, with the SQL behind a disclosure; then the questions, then Confirm.
 * @param props - The plan and the confirm / cancel actions.
 * @returns The plan view.
 */
function SetupPlanView({ plan, isBusy, onConfirm, onCancel }: SetupPlanViewProps) {
  const [answers, setAnswers] = useState<Partial<Record<SetupQuestion['id'], SetupAnswer>>>({});
  const sharedNames = useLocalProjectNames(plan.sharedWith.map((shared) => shared.projectId));
  const openQuestion = plan.questions.find((question) => !answers[question.id]);
  const sql = plan.steps
    .map((step) => step.sql)
    .filter((stepSql): stepSql is string => stepSql !== null)
    .join('\n\n');

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>What setup will do in {plan.supabaseRef}</h3>
      <ul className="flex flex-col gap-1.5">
        {plan.steps.map((step) => (
          <li key={step.id} className="flex items-center gap-2 text-sm text-bolt-elements-textPrimary">
            <span className={STEP_KIND_WORDS[step.kind].icon} aria-hidden="true" />
            <span className="font-medium w-24 shrink-0">{STEP_KIND_WORDS[step.kind].words}</span>
            <span>{step.description}</span>
          </li>
        ))}
      </ul>
      <p className={PANEL_TEXT}>Nothing outside codewrx's own tables, functions and settings is changed or deleted.</p>
      {sharedNames.length > 0 && (
        <p className="text-sm text-amber-700 dark:text-amber-300">{sharedProjectText(sharedNames)}</p>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer text-bolt-elements-textSecondary">Show SQL</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded bg-bolt-elements-background-depth-3 p-2 text-xs whitespace-pre-wrap">
          {sql}
        </pre>
      </details>
      {openQuestion ? (
        <QuestionDialog
          question={openQuestion}
          onAnswer={(answer) => setAnswers((current) => ({ ...current, [openQuestion.id]: answer }))}
          onCancel={onCancel}
        />
      ) : (
        <div className="flex gap-2">
          <button type="button" className={PANEL_PRIMARY_BUTTON} disabled={isBusy} onClick={() => onConfirm(answers)}>
            {isBusy ? 'Setting up…' : 'Confirm'}
          </button>
          <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** The props of `SetupForm`. */
interface SetupFormProps extends BackendSectionProps {
  connection: SupabaseConnection;
  onAccessLost: () => void;
}

/**
 * Choose the Supabase project, the game ID and the display name, then plan and apply setup.
 * @param props - The section props and the connection.
 * @returns The form.
 */
function SetupForm({ projectId, projectName, status, reloadStatus, connection, onAccessLost }: SetupFormProps) {
  const facts = useStore(projectFacts);
  const projectTitle = (facts?.projectId === projectId ? facts.name : projectName) ?? '';
  const isSetUp = status.supabase !== null;
  const isGameIdFixed = isSetUp && status.settings.gameId !== null;
  const projectChoices = connection.projects ?? [];
  const fieldIds = { project: useId(), gameId: useId(), gameName: useId() };

  const [supabaseRef, setSupabaseRef] = useState(status.supabase?.ref ?? projectChoices[0]?.ref ?? '');
  const [gameId, setGameId] = useState(status.settings.gameId ?? suggestGameId(projectTitle));
  const [gameName, setGameName] = useState(projectTitle || 'My game');
  const [plan, setPlan] = useState<SetupPlan | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);
  const gameIdField = useRef<HTMLInputElement>(null);
  const isFormValid = supabaseRef.length > 0 && isValidGameId(gameId) && gameName.trim().length > 0;

  /** Shows a refusal; a lost Supabase access goes back to the connect controls. */
  const showRefusal = (answer: BackendCallRefusal) => {
    if (answer.reason === 'supabase_access_required') {
      onAccessLost();
      return;
    }

    setRefusal(answer);
  };

  const askForPlan = async () => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await planBackendSetup(projectId, { supabaseRef, gameId, gameName });

    setIsBusy(false);

    if (answer.ok) {
      setPlan(answer.value);
    } else {
      showRefusal(answer);
    }
  };

  const confirm = async (answers: Partial<Record<SetupQuestion['id'], SetupAnswer>>) => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await applyBackendSetup(projectId, {
      supabaseRef,
      gameId,
      gameName,
      answers: answers as Record<string, string>,
    });

    if (answer.ok) {
      const saveRefusal = await savePanelSettings(projectId, answer.value.settings);

      setPlan(null);
      setRefusal(saveRefusal);
      await reloadStatus();
    } else if (answer.reason === 'setup_question' && plan) {
      setPlan({ ...plan, questions: (answer.details.questions as SetupQuestion[] | undefined) ?? plan.questions });
    } else {
      showRefusal(answer);
    }

    setIsBusy(false);
  };

  const cancelPlan = () => {
    setPlan(null);
    gameIdField.current?.focus();
  };

  if (plan) {
    return (
      <SetupPlanView plan={plan} isBusy={isBusy} onConfirm={(answers) => void confirm(answers)} onCancel={cancelPlan} />
    );
  }

  return (
    <form
      className={classNames(PANEL_CARD, 'flex flex-col gap-3')}
      onSubmit={(event) => {
        event.preventDefault();
        void askForPlan();
      }}
    >
      <h3 className={PANEL_HEADING}>{isSetUp ? 'Repair or update the backend' : 'Set up the backend'}</h3>

      <label htmlFor={fieldIds.project} className="text-sm text-bolt-elements-textPrimary">
        Supabase project
      </label>
      <select
        id={fieldIds.project}
        className={PANEL_INPUT}
        value={supabaseRef}
        disabled={isSetUp}
        onChange={(event) => setSupabaseRef(event.target.value)}
      >
        {projectChoices.length === 0 && <option value="">No Supabase project yet</option>}
        {projectChoices.map((choice) => (
          <option key={choice.ref} value={choice.ref}>
            {choice.name} ({PROJECT_STATUS_WORDS[choice.status] ?? 'unknown state'})
          </option>
        ))}
      </select>
      {!isSetUp && (
        <p className="text-xs text-bolt-elements-textSecondary">
          <a className="underline" href={NEW_SUPABASE_PROJECT_URL} target="_blank" rel="noreferrer">
            Create one in Supabase
          </a>
          {projectChoices.length >= FREE_PLAN_PROJECT_LIMIT && <> · Supabase's free plan allows two active projects.</>}
        </p>
      )}

      <label htmlFor={fieldIds.gameId} className="text-sm text-bolt-elements-textPrimary">
        Game ID
      </label>
      <input
        id={fieldIds.gameId}
        ref={gameIdField}
        className={PANEL_INPUT}
        value={gameId}
        readOnly={isGameIdFixed}
        onChange={(event) => setGameId(event.target.value.toLowerCase())}
        aria-describedby={`${fieldIds.gameId}-help`}
      />
      <p id={`${fieldIds.gameId}-help`} className="text-xs text-bolt-elements-textSecondary">
        {isGameIdFixed
          ? 'Fixed: scores, saves and purchases hang on it.'
          : 'Lowercase letters and digits joined by dashes. It cannot change after the first setup.'}
      </p>

      <label htmlFor={fieldIds.gameName} className="text-sm text-bolt-elements-textPrimary">
        Display name
      </label>
      <input
        id={fieldIds.gameName}
        className={PANEL_INPUT}
        value={gameName}
        onChange={(event) => setGameName(event.target.value)}
      />

      <div>
        <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy || !isFormValid}>
          {isBusy ? 'Reading Supabase…' : isSetUp ? 'Check setup' : 'Set up'}
        </button>
      </div>
      {refusal && <RefusalMessage refusal={refusal} />}
    </form>
  );
}

/**
 * Disconnect the project, and delete the game's data with a typed confirmation.
 * @param props - The section props.
 * @returns The controls.
 */
function DangerZone({ projectId, status, reloadStatus }: BackendSectionProps) {
  const gameId = status.settings.gameId;
  const [isConfirmingDisconnect, setIsConfirmingDisconnect] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [typedGameId, setTypedGameId] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);
  const typedFieldId = useId();

  const disconnect = async () => {
    const answer = await postBackendAction<Partial<BackendStatus> | null>(projectId, { action: 'disconnect' });

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    // The file keeps the game's CODEWRX key, sign-in and switch: they belong to the project, not to the backend it leaves.
    const playerServices = answer.value?.playerServices ?? status.playerServices;

    const saveRefusal = await savePanelSettings(projectId, {
      ...EMPTY_BACKEND_SETTINGS,
      enabled: true,
      services: [],
      ...playerServicesFieldsOf(playerServices),
    });

    setRefusal(saveRefusal);
    await reloadStatus();
  };

  const deleteData = async () => {
    const answer = await postBackendAction(projectId, { action: 'delete-data', gameId, confirmGameId: typedGameId });

    if (answer.ok) {
      setMessage("This game's data was deleted.");
      setIsDeleting(false);
      setTypedGameId('');
    } else {
      setRefusal(answer);
    }
  };

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Disconnect or delete</h3>
      {isConfirmingDisconnect ? (
        <div className="flex flex-col gap-2">
          <p className={PANEL_TEXT}>
            This project stops using the backend. Nothing in Supabase changes, and other projects keep theirs.
          </p>
          <div className="flex gap-2">
            <button type="button" className={PANEL_DANGER_BUTTON} onClick={() => void disconnect()}>
              Disconnect
            </button>
            <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => setIsConfirmingDisconnect(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div>
          <button type="button" className={PANEL_DANGER_BUTTON} onClick={() => setIsConfirmingDisconnect(true)}>
            <span className="i-ph:plugs" aria-hidden="true" />
            Disconnect from this project
          </button>
        </div>
      )}

      {gameId &&
        (isDeleting ? (
          <div className="flex flex-col gap-2">
            <label htmlFor={typedFieldId} className={PANEL_TEXT}>
              Type {gameId} to delete this game's saves, scores, leaderboards, invite list and player data from your
              Supabase project. Orders, subscriptions and the products that were sold are kept as payment records. This
              cannot be undone.
            </label>
            <input
              id={typedFieldId}
              className={PANEL_INPUT}
              value={typedGameId}
              onChange={(event) => setTypedGameId(event.target.value)}
            />
            <div className="flex gap-2">
              <button
                type="button"
                className={PANEL_DANGER_BUTTON}
                disabled={typedGameId !== gameId}
                onClick={() => void deleteData()}
              >
                Delete this game's data
              </button>
              <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => setIsDeleting(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button type="button" className={PANEL_DANGER_BUTTON} onClick={() => setIsDeleting(true)}>
              <span className="i-ph:trash" aria-hidden="true" />
              Delete this game's data
            </button>
          </div>
        ))}
      {message && (
        <p role="status" className={PANEL_TEXT}>
          {message}
        </p>
      )}
      {refusal && <RefusalMessage refusal={refusal} />}
    </div>
  );
}

/**
 * The Supabase section.
 * @param props - The section props.
 * @returns The section.
 */
export function SupabaseSection(props: BackendSectionProps) {
  const [connection, setConnection] = useSupabaseConnection();
  const isSetUp = props.status.supabase !== null;

  const loseAccess = () =>
    setConnection({ connected: false, accountLabel: null, oauthAvailable: connection?.oauthAvailable ?? false });

  return (
    <div className="flex flex-col gap-4">
      <PlanNotice plan={props.status.plan} />
      {connection === null ? (
        <p className={PANEL_TEXT}>Reading your Supabase connection…</p>
      ) : (
        <SupabaseConnect connection={connection} onChange={setConnection} />
      )}
      {connection?.connected && <SetupForm {...props} connection={connection} onAccessLost={loseAccess} />}
      {isSetUp && <DangerZone {...props} />}
    </div>
  );
}
