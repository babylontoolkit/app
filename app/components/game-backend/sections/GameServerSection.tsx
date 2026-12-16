/**
 * Game server: the address of the codewrx game server that runs this game's rooms (supabase-game-backend T11, D42).
 *
 * **Check** asks the App Builder to read the server's `/game-server/info` (never from the browser) and says whether
 * the server knows this game and signs its players in through this project's Supabase project. **Save** writes the
 * address into the project's settings file. The config snippet is what the server's config file needs for this game.
 *
 * The score key (T22, D47) lets the game server post the scores it confirms to Competitive boards, and nothing else.
 * **Make a score key** shows it once, with a copy button; once that is closed only **Replace** is left, and the
 * config line names the key by a placeholder. The key is never kept in the browser beyond that one view.
 */
import { useCallback, useEffect, useId, useState } from 'react';
import { toast } from 'react-toastify';
import {
  readOpenProjectBackendSettings,
  saveProjectBackendSettings,
  type BackendCallRefusal,
  type BackendCallResult,
} from '~/lib/game-backend/backend-api';
import type { BackendStatus } from '~/lib/game-backend/project-settings';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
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
import type { LeaderboardsList, ScoreKeyAnswer } from '~/routes/api.projects.$projectId.backend.leaderboards';
import { callLeaderboardsRoute } from './LeaderboardsSection';
import { RefusalMessage } from './SupabaseSection';

/** What the server check answers (`POST …/backend/server { action: 'check' }`). */
export interface GameServerCheckAnswer {
  version: string | null;
  hasGame: boolean;
  supabaseUrlMatches: boolean;
}

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** Indentation of the config snippet, in spaces. */
const SNIPPET_INDENT = 2;

/** What the config shows in place of the score key, which is never shown after its one view. */
export const SCORE_KEY_PLACEHOLDER = '<the score key you copied>';

/** The warning beside **Replace** (*Screen text*). */
export const SCORE_KEY_REPLACE_TEXT = 'Replacing it stops the old one.';

/** What the score key can do, said where it is made. */
export const SCORE_KEY_PURPOSE_TEXT =
  'The game server posts the scores it confirms to Competitive boards with this key. It can only post scores: it cannot read or change anything else.';

/** Whether this game has a score key: still being read, known, or not readable. */
type ScoreKeyState =
  | { state: 'reading' }
  | { state: 'known'; createdAt: string | null }
  | { state: 'refused'; refusal: BackendCallRefusal };

/**
 * Posts an action to the project's game server route.
 * @param projectId - The open project's id.
 * @param body - The action and its fields.
 * @returns The answer, or the refusal.
 */
async function postServerAction<Value>(
  projectId: string,
  body: { action: 'check' | 'save'; gameServerUrl: string; gameId?: string | null },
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

/**
 * The entry the game server's config file needs for this game (D42), with the score key's line (D47) once the
 * game has one; the key itself is never in it, only `SCORE_KEY_PLACEHOLDER`.
 * @param status - The backend status.
 * @param hasScoreKey - Whether the game has a score key. Default `false`.
 * @returns Pretty JSON of the game's entry.
 */
export function gameServerConfigSnippet(status: BackendStatus, hasScoreKey: boolean = false): string {
  const supabase: Record<string, string> = {
    url: status.settings.supabaseUrl ?? status.supabase?.url ?? '',
    publishableKey: status.settings.publishableKey ?? '',
  };

  if (hasScoreKey) {
    supabase.scoreKey = SCORE_KEY_PLACEHOLDER;
  }

  return JSON.stringify({ id: status.settings.gameId ?? '', supabase }, null, SNIPPET_INDENT);
}

/**
 * The one line of the game's `supabase` config entry that carries the score key, by its placeholder.
 * @returns The line, e.g. `"scoreKey": "<the score key you copied>"`.
 */
export function scoreKeyConfigLine(): string {
  return `"scoreKey": ${JSON.stringify(SCORE_KEY_PLACEHOLDER)}`;
}

/**
 * One line of the check's answer: a tick or a cross and its sentence.
 * @param props - Whether it passed and what it says.
 * @returns The line.
 */
function CheckLine({ passed, text }: { passed: boolean; text: string }) {
  return (
    <li className="flex items-start gap-2 text-sm text-bolt-elements-textPrimary">
      <span
        className={classNames(
          'mt-0.5 shrink-0 text-base',
          passed
            ? 'i-ph:check-circle text-green-600 dark:text-green-400'
            : 'i-ph:x-circle text-red-600 dark:text-red-400',
        )}
        aria-hidden="true"
      />
      {text}
    </li>
  );
}

/**
 * What the check found, in plain words.
 * @param props - The answer and the game ID.
 * @returns The result list.
 */
function CheckResult({ answer, gameId }: { answer: GameServerCheckAnswer; gameId: string }) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Server check">
      <CheckLine passed text={`The server answered${answer.version ? ` (version ${answer.version})` : ''}.`} />
      <CheckLine
        passed={answer.hasGame}
        text={
          answer.hasGame
            ? `It knows the game "${gameId}".`
            : `It does not know the game "${gameId}" yet. Add the entry below to its config file and restart it.`
        }
      />
      {answer.hasGame && (
        <CheckLine
          passed={answer.supabaseUrlMatches}
          text={
            answer.supabaseUrlMatches
              ? "It signs players in through this game's Supabase project."
              : "It signs this game's players in through another Supabase project, or none. Use the entry below."
          }
        />
      )}
    </ul>
  );
}

/** The props of `NewScoreKey`. */
interface NewScoreKeyProps {
  scoreKey: string;
  onClose: () => void;
}

/**
 * The new score key, shown this once with a copy button. Closing it forgets the key.
 * @param props - The key and what closing does.
 * @returns The view.
 */
function NewScoreKey({ scoreKey, onClose }: NewScoreKeyProps) {
  const [isCopied, setIsCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(scoreKey);

    // No timer resets the label (the panel runs no timers); it reads "Copied" until the view closes.
    setIsCopied(true);
  };

  return (
    <div
      role="dialog"
      aria-label="Your new score key"
      className="flex flex-col gap-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-3"
    >
      <h4 className="text-sm font-semibold text-bolt-elements-textPrimary">Your new score key</h4>
      <p className={PANEL_TEXT}>
        Copy it now: this is the only time it is shown. Your Supabase project keeps only a fingerprint of it, and
        codewrx keeps nothing.
      </p>
      <div className="flex items-center gap-2">
        <code
          className="min-w-0 flex-1 truncate rounded bg-bolt-elements-background-depth-3 px-2 py-1 text-xs"
          aria-label="Score key"
        >
          {scoreKey}
        </code>
        <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => void copy()}>
          <span className={isCopied ? 'i-ph:check' : 'i-ph:copy'} aria-hidden="true" />
          {isCopied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className={PANEL_TEXT}>
        Put it in the game server's config file as this game's <code>supabase.scoreKey</code>, best through an
        environment variable rather than in the file itself.
      </p>
      <div>
        <button type="button" className={PANEL_PRIMARY_BUTTON} onClick={onClose}>
          I copied it, close
        </button>
      </div>
    </div>
  );
}

/** The props of `ScoreKeyCard`. */
interface ScoreKeyCardProps {
  projectId: string;
  gameId: string;
  keyState: ScoreKeyState;

  /** Called with the new key's time once a key was made. */
  onMade: (createdAt: string) => void;
}

/**
 * The game's score key: **Make a score key** when it has none, **Replace** when it has one, the new key shown
 * once, and the config line by its placeholder.
 * @param props - The game and whether it has a key.
 * @returns The card.
 */
function ScoreKeyCard({ projectId, gameId, keyState, onMade }: ScoreKeyCardProps) {
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [isConfirmingReplace, setIsConfirmingReplace] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const makeKey = async () => {
    setIsBusy(true);
    setRefusal(null);
    setIsConfirmingReplace(false);

    const answer = await callLeaderboardsRoute<ScoreKeyAnswer>(projectId, gameId, { action: 'score-key' });

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);
      return;
    }

    setShownKey(answer.value.scoreKey);
    onMade(new Date().toISOString());
  };

  const keyCreatedAt = keyState.state === 'known' ? keyState.createdAt : null;
  const hasKey = keyCreatedAt !== null;

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <h3 className={PANEL_HEADING}>Score key for Competitive boards</h3>
      <p className={PANEL_TEXT}>{SCORE_KEY_PURPOSE_TEXT}</p>

      {keyState.state === 'reading' && <p className={PANEL_TEXT}>Reading whether this game has a score key…</p>}
      {keyState.state === 'refused' && <RefusalMessage refusal={keyState.refusal} />}

      {shownKey !== null && <NewScoreKey scoreKey={shownKey} onClose={() => setShownKey(null)} />}

      {shownKey === null && keyState.state === 'known' && !hasKey && (
        <div>
          <button type="button" className={PANEL_PRIMARY_BUTTON} disabled={isBusy} onClick={() => void makeKey()}>
            <span className="i-ph:key" aria-hidden="true" />
            Make a score key
          </button>
        </div>
      )}

      {shownKey === null && keyCreatedAt !== null && (
        <>
          <p className={PANEL_TEXT}>
            This game has a score key, made {new Date(keyCreatedAt).toLocaleString()}. It is not shown again.
          </p>
          {isConfirmingReplace ? (
            <div className="flex flex-col gap-2 rounded-md border border-red-500/40 bg-red-500/5 p-3">
              <p className={PANEL_TEXT}>
                The old key stops working at once: the game server's confirmed scores are refused until its config file
                has the new key.
              </p>
              <div className="flex gap-2">
                <button type="button" className={PANEL_DANGER_BUTTON} disabled={isBusy} onClick={() => void makeKey()}>
                  Replace it
                </button>
                <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => setIsConfirmingReplace(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={PANEL_SECONDARY_BUTTON}
                disabled={isBusy}
                onClick={() => setIsConfirmingReplace(true)}
              >
                <span className="i-ph:arrows-clockwise" aria-hidden="true" />
                Replace
              </button>
              <span className="text-xs text-bolt-elements-textTertiary">{SCORE_KEY_REPLACE_TEXT}</span>
            </div>
          )}
          <p className={PANEL_TEXT}>
            In this game's entry of the server's config file, inside <code>supabase</code>:
          </p>
          <pre className="overflow-x-auto rounded bg-bolt-elements-background-depth-3 p-3 text-xs text-bolt-elements-textPrimary">
            <code>{scoreKeyConfigLine()}</code>
          </pre>
        </>
      )}

      {refusal && <RefusalMessage refusal={refusal} />}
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
  const gameId = status.settings.gameId;
  const [address, setAddress] = useState(status.settings.gameServerUrl ?? '');
  const [isBusy, setIsBusy] = useState(false);
  const [checkAnswer, setCheckAnswer] = useState<GameServerCheckAnswer | null>(null);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);
  const [scoreKeyState, setScoreKeyState] = useState<ScoreKeyState>({ state: 'reading' });
  const hasBackend = status.supabase !== null && gameId !== null;

  const readScoreKeyState = useCallback(async () => {
    if (!hasBackend || gameId === null) {
      return;
    }

    const answer = await callLeaderboardsRoute<LeaderboardsList>(projectId, gameId, { action: 'list' });

    setScoreKeyState(
      answer.ok ? { state: 'known', createdAt: answer.value.scoreKeyCreatedAt } : { state: 'refused', refusal: answer },
    );
  }, [projectId, gameId, hasBackend]);

  useEffect(() => {
    void readScoreKeyState();
  }, [readScoreKeyState]);

  if (!hasBackend || gameId === null) {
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
    setCheckAnswer(null);

    const answer = await postServerAction<GameServerCheckAnswer>(projectId, {
      action: 'check',
      gameServerUrl: address,
      gameId,
    });

    setIsBusy(false);

    if (answer.ok) {
      setCheckAnswer(answer.value);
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

    const current = await readOpenProjectBackendSettings();

    await saveProjectBackendSettings({ ...current, gameServerUrl: answer.value.gameServerUrl });
    setAddress(answer.value.gameServerUrl);
    setIsBusy(false);
    await reloadStatus();
    toast.success('The game server address is saved.');
  };

  const hasAddress = address.trim().length > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <h3 className={PANEL_HEADING}>Check your game server</h3>
        <p className={PANEL_TEXT}>
          The codewrx game server runs this game's rooms. Enter its address and check that it knows this game.
        </p>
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
            setCheckAnswer(null);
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
        {checkAnswer && <CheckResult answer={checkAnswer} gameId={gameId} />}
        {refusal && <RefusalMessage refusal={refusal} />}
      </div>

      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <h3 className={PANEL_HEADING}>The server's config file</h3>
        <p className={PANEL_TEXT}>
          Add this entry to the <code>games</code> list of the game server's config file, so its players sign in through
          this game's Supabase project.
        </p>
        <pre className="overflow-x-auto rounded bg-bolt-elements-background-depth-3 p-3 text-xs text-bolt-elements-textPrimary">
          <code>
            {gameServerConfigSnippet(status, scoreKeyState.state === 'known' && scoreKeyState.createdAt !== null)}
          </code>
        </pre>
      </div>

      <ScoreKeyCard
        projectId={projectId}
        gameId={gameId}
        keyState={scoreKeyState}
        onMade={(createdAt) => setScoreKeyState({ state: 'known', createdAt })}
      />
    </div>
  );
}
