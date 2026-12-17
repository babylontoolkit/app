/**
 * Leaderboards: this game's boards read live from the developer's Supabase, the board form, and each board's
 * scores with remove and hide (supabase-game-backend T22, D19, D47, *Screen text*).
 *
 * A board is Casual (the game posts its own scores) or Competitive (only scores the game server confirms count);
 * the form says what each means in plain words. Nothing here is kept: every list and page is asked for again.
 * A game server 3.0 or later posts confirmed scores with its codewrx pass (codewrx-api-key D14); the score key,
 * made in the Game server section, is only for game servers older than 3.0.
 */
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import type { BackendCallRefusal, BackendCallResult } from '~/lib/game-backend/backend-api';
import { isValidGameId } from '~/lib/game-backend/game-id';
import { openBackendPanel } from '~/lib/stores/game-backend-panel';
import type {
  BoardEntriesPage,
  BoardEntry,
  BoardForm,
  BoardKeep,
  BoardKind,
  BoardReset,
  BoardScoreFormat,
  BoardSortOrder,
  BoardView,
  BoardVisibility,
  LeaderboardsList,
} from '~/routes/api.projects.$projectId.backend.leaderboards';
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

/** What a Casual board means (*Screen text*). */
export const CASUAL_BOARD_TEXT =
  "The game posts the score itself. Anyone who changes the game's code can post a fake score.";

/** What a Competitive board means (*Screen text*). */
export const COMPETITIVE_BOARD_TEXT =
  'Only scores the game server confirms count: the player was in that match, or a dedicated server reported the result.';

/** Why a board name is refused. */
export const BOARD_NAME_INVALID_TEXT = 'Give the board a name of 1 to 100 characters.';

/** Why a board ID is refused. */
export const BOARD_ID_INVALID_TEXT =
  'A board ID is lowercase letters and digits joined by single dashes, e.g. fastest-lap.';

/** Why a score limit is refused. */
export const SCORE_LIMIT_INVALID_TEXT = 'A score limit is a number, or empty for none.';

/** Why a pair of score limits is refused. */
export const SCORE_LIMITS_ORDER_TEXT = 'The lowest score cannot be above the highest.';

/** The longest board name, in characters (the kit's limit). */
const MAXIMUM_BOARD_NAME_LENGTH = 100;

/** What a cell shows for a value that does not exist, e.g. a hidden player's rank. */
const NOTHING_MARK = '—';

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** Milliseconds in one second, one minute and one hour, for time scores. */
const MILLISECONDS_PER_SECOND = 1000;
const MILLISECONDS_PER_MINUTE = 60 * MILLISECONDS_PER_SECOND;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;

/** One labelled choice of a board setting. */
interface Choice<Value extends string> {
  value: Value;
  label: string;
}

/** Which way a board ranks. */
const SORT_ORDER_CHOICES: readonly Choice<BoardSortOrder>[] = [
  { value: 'high', label: 'Highest first (points)' },
  { value: 'low', label: 'Lowest first (lap times)' },
];

/** How scores are shown. */
const SCORE_FORMAT_CHOICES: readonly Choice<BoardScoreFormat>[] = [
  { value: 'number', label: 'A number' },
  { value: 'time', label: 'A time (milliseconds)' },
];

/** Which score of a player the board keeps. */
const KEEP_CHOICES: readonly Choice<BoardKeep>[] = [
  { value: 'best', label: 'Their best score' },
  { value: 'latest', label: 'Their latest score' },
  { value: 'total', label: 'The total of their scores' },
];

/** When the board starts a new season. */
const RESET_CHOICES: readonly Choice<BoardReset>[] = [
  { value: 'never', label: 'Never' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'manual', label: 'Only when I start one' },
];

/** The two kinds of board, each with what it means. */
const KIND_CHOICES: readonly (Choice<BoardKind> & { explanation: string })[] = [
  { value: 'casual', label: 'Casual', explanation: CASUAL_BOARD_TEXT },
  { value: 'competitive', label: 'Competitive', explanation: COMPETITIVE_BOARD_TEXT },
];

/** How each visibility reads in the list. */
const VISIBILITY_LABELS: Record<BoardVisibility, string> = {
  shown: 'Shown',
  hidden: 'Hidden',
  archived: 'Archived',
};

/** A new board's settings, before the developer changes them (the kit's defaults). */
const NEW_BOARD_FORM: BoardFormText = {
  boardId: '',
  name: '',
  sortOrder: 'high',
  scoreFormat: 'number',
  keep: 'best',
  minimumScore: '',
  maximumScore: '',
  reset: 'never',
  kind: 'casual',
};

/** The board form as its fields hold it: the score limits are text until checked. */
export interface BoardFormText extends Omit<BoardForm, 'minimumScore' | 'maximumScore'> {
  minimumScore: string;
  maximumScore: string;
}

/** A request the leaderboards route answers. */
export type LeaderboardsRequest =
  | { action: 'list' }
  | { action: 'save'; create: boolean; board: BoardForm }
  | { action: 'visibility'; boardId: string; visibility: BoardVisibility }
  | { action: 'new-season'; boardId: string }
  | { action: 'entries'; boardId: string; season: number | null; page: number }
  | { action: 'remove-score'; scoreId: number; reason: string }
  | { action: 'hide-player' | 'unhide-player'; discordId: string }
  | { action: 'score-key' };

/** The result of checking the board form. */
export type BoardFormCheck = { ok: true; board: BoardForm } | { ok: false; message: string };

/**
 * Checks the board form before anything is sent, as the route and the kit will.
 * @param form - What the fields hold.
 * @returns The board to send, or why it is refused.
 */
export function checkBoardForm(form: BoardFormText): BoardFormCheck {
  const name = form.name.trim();

  if (name.length === 0 || name.length > MAXIMUM_BOARD_NAME_LENGTH) {
    return { ok: false, message: BOARD_NAME_INVALID_TEXT };
  }

  if (!isValidGameId(form.boardId)) {
    return { ok: false, message: BOARD_ID_INVALID_TEXT };
  }

  const minimumScore = scoreLimitOf(form.minimumScore);
  const maximumScore = scoreLimitOf(form.maximumScore);

  if (minimumScore === undefined || maximumScore === undefined) {
    return { ok: false, message: SCORE_LIMIT_INVALID_TEXT };
  }

  if (minimumScore !== null && maximumScore !== null && minimumScore > maximumScore) {
    return { ok: false, message: SCORE_LIMITS_ORDER_TEXT };
  }

  return { ok: true, board: { ...form, name, minimumScore, maximumScore } };
}

/**
 * Shows a score the way its board does: a time as `m:ss.mmm` (or `h:mm:ss.mmm`), a number in the browser's style.
 * @param score - The score; a time is in milliseconds.
 * @param scoreFormat - The board's format.
 * @returns The text.
 */
export function formatScore(score: number, scoreFormat: BoardScoreFormat): string {
  if (scoreFormat === 'number') {
    return score.toLocaleString();
  }

  const totalMilliseconds = Math.max(0, Math.round(score));
  const hours = Math.floor(totalMilliseconds / MILLISECONDS_PER_HOUR);
  const minutes = Math.floor((totalMilliseconds % MILLISECONDS_PER_HOUR) / MILLISECONDS_PER_MINUTE);
  const seconds = Math.floor((totalMilliseconds % MILLISECONDS_PER_MINUTE) / MILLISECONDS_PER_SECOND);
  const milliseconds = totalMilliseconds % MILLISECONDS_PER_SECOND;
  const secondsText = `${String(seconds).padStart(2, '0')}.${String(milliseconds).padStart(3, '0')}`;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${secondsText}`;
  }

  return `${minutes}:${secondsText}`;
}

/**
 * Calls the project's leaderboards route and reads its JSON answer; never throws.
 * @param projectId - The open project's id.
 * @param gameId - The game ID of the project's settings.
 * @param request - The list to read, or an action.
 * @returns The answer, or the refusal.
 */
export async function callLeaderboardsRoute<Value>(
  projectId: string,
  gameId: string,
  request: LeaderboardsRequest,
): Promise<BackendCallResult<Value>> {
  const path = `/api/projects/${encodeURIComponent(projectId)}/backend/leaderboards`;
  let response: Response;

  try {
    if (request.action === 'list') {
      response = await fetch(`${path}?${new URLSearchParams({ gameId }).toString()}`, { credentials: 'same-origin' });
    } else {
      response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, gameId }),
        credentials: 'same-origin',
      });
    }
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE, details: {} };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: answer as unknown as Value };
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
 * A score limit typed into a field.
 * @param text - The field's text.
 * @returns The number, `null` for an empty field, or `undefined` when it is not a number.
 */
function scoreLimitOf(text: string): number | null | undefined {
  const trimmed = text.trim();

  if (trimmed.length === 0) {
    return null;
  }

  const number = Number(trimmed);

  return Number.isFinite(number) ? number : undefined;
}

/**
 * The form's fields for a board being edited.
 * @param board - The board.
 * @returns The fields.
 */
function formTextOf(board: BoardView): BoardFormText {
  return {
    boardId: board.boardId,
    name: board.name,
    sortOrder: board.sortOrder,
    scoreFormat: board.scoreFormat,
    keep: board.keep,
    minimumScore: board.minimumScore === null ? '' : String(board.minimumScore),
    maximumScore: board.maximumScore === null ? '' : String(board.maximumScore),
    reset: board.reset,
    kind: board.kind,
  };
}

/**
 * The label of a choice.
 * @param choices - The choices.
 * @param value - The chosen value.
 * @returns Its label.
 */
function labelOf<Value extends string>(choices: readonly Choice<Value>[], value: Value): string {
  return choices.find((choice) => choice.value === value)?.label ?? value;
}

/**
 * Formats a date and time of the list.
 * @param isoTime - The ISO time, or `null`.
 * @returns The date and time in the browser's language, or the dash for none.
 */
function formatMoment(isoTime: string | null): string {
  if (isoTime === null) {
    return NOTHING_MARK;
  }

  const date = new Date(isoTime);

  return Number.isNaN(date.getTime()) ? isoTime : date.toLocaleString();
}

/**
 * A small coloured label, e.g. a board's kind.
 * @param props - The text and its tone.
 * @returns The badge.
 */
function Badge({ tone, children }: { tone: 'accent' | 'muted' | 'warning'; children: ReactNode }) {
  return (
    <span
      className={classNames(
        'inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium',
        tone === 'accent' && 'bg-bolt-elements-item-backgroundAccent text-bolt-elements-item-contentAccent',
        tone === 'muted' && 'bg-bolt-elements-background-depth-3 text-bolt-elements-textSecondary',
        tone === 'warning' && 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      )}
    >
      {children}
    </span>
  );
}

/** The props of `ChoiceField`. */
interface ChoiceFieldProps<Value extends string> {
  label: string;
  choices: readonly Choice<Value>[];
  value: Value;
  onChange: (value: Value) => void;
}

/**
 * One board setting chosen from a list.
 * @param props - The label, the choices and the value.
 * @returns The field.
 */
function ChoiceField<Value extends string>({ label, choices, value, onChange }: ChoiceFieldProps<Value>) {
  const fieldId = useId();

  return (
    <div className="flex flex-1 flex-col gap-1">
      <label htmlFor={fieldId} className="text-sm text-bolt-elements-textPrimary">
        {label}
      </label>
      <select
        id={fieldId}
        className={PANEL_INPUT}
        value={value}
        onChange={(event) => onChange(event.target.value as Value)}
      >
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The props of `BoardFormCard`. */
interface BoardFormCardProps {
  /** The board being edited, or `null` for a new one. */
  editing: BoardView | null;
  isBusy: boolean;
  onSave: (board: BoardForm, create: boolean) => Promise<boolean>;
  onCancel: () => void;
}

/**
 * The board form: name, ID, ranking, format, what is kept, score limits, seasons and the kind, with what Casual
 * and Competitive mean. A board's ID cannot change once it exists.
 * @param props - The board being edited and what Save does.
 * @returns The card.
 */
function BoardFormCard({ editing, isBusy, onSave, onCancel }: BoardFormCardProps) {
  const fieldIds = { name: useId(), boardId: useId(), minimum: useId(), maximum: useId(), problem: useId() };
  const kindGroupId = useId();
  const isNew = editing === null;
  const [form, setForm] = useState<BoardFormText>(editing === null ? NEW_BOARD_FORM : formTextOf(editing));
  const [isBoardIdTouched, setIsBoardIdTouched] = useState(!isNew);
  const [problem, setProblem] = useState<string | null>(null);

  const change = <Field extends keyof BoardFormText>(field: Field, value: BoardFormText[Field]) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const changeName = (name: string) => {
    setForm((current) => ({
      ...current,
      name,
      boardId: isBoardIdTouched ? current.boardId : boardIdSuggestionOf(name),
    }));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();

    const check = checkBoardForm(form);

    if (!check.ok) {
      setProblem(check.message);
      return;
    }

    setProblem(null);
    await onSave(check.board, isNew);
  };

  return (
    <form
      className={classNames(PANEL_CARD, 'flex flex-col gap-4')}
      aria-label={isNew ? 'New board' : `Edit ${editing.name}`}
      noValidate
      onSubmit={(event) => void save(event)}
    >
      <h3 className={PANEL_HEADING}>{isNew ? 'New board' : `Edit ${editing.name}`}</h3>

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.name} className="text-sm text-bolt-elements-textPrimary">
            Name
          </label>
          <input
            id={fieldIds.name}
            className={PANEL_INPUT}
            autoComplete="off"
            maxLength={MAXIMUM_BOARD_NAME_LENGTH}
            placeholder="Fastest lap"
            value={form.name}
            onChange={(event) => changeName(event.target.value)}
          />
        </div>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.boardId} className="text-sm text-bolt-elements-textPrimary">
            Board ID
          </label>
          <input
            id={fieldIds.boardId}
            className={classNames(PANEL_INPUT, 'font-mono')}
            autoComplete="off"
            readOnly={!isNew}
            placeholder="fastest-lap"
            value={form.boardId}
            onChange={(event) => {
              setIsBoardIdTouched(true);
              change('boardId', event.target.value);
            }}
          />
          <span className="text-xs text-bolt-elements-textTertiary">
            {isNew ? 'The game names the board by this ID. It cannot change later.' : 'A board keeps its ID.'}
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <ChoiceField
          label="Ranking"
          choices={SORT_ORDER_CHOICES}
          value={form.sortOrder}
          onChange={(value) => change('sortOrder', value)}
        />
        <ChoiceField
          label="Scores are"
          choices={SCORE_FORMAT_CHOICES}
          value={form.scoreFormat}
          onChange={(value) => change('scoreFormat', value)}
        />
        <ChoiceField
          label="Each player keeps"
          choices={KEEP_CHOICES}
          value={form.keep}
          onChange={(value) => change('keep', value)}
        />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.minimum} className="text-sm text-bolt-elements-textPrimary">
            Lowest score taken
          </label>
          <input
            id={fieldIds.minimum}
            className={PANEL_INPUT}
            inputMode="decimal"
            placeholder="No limit"
            aria-describedby={problem ? fieldIds.problem : undefined}
            value={form.minimumScore}
            onChange={(event) => change('minimumScore', event.target.value)}
          />
        </div>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={fieldIds.maximum} className="text-sm text-bolt-elements-textPrimary">
            Highest score taken
          </label>
          <input
            id={fieldIds.maximum}
            className={PANEL_INPUT}
            inputMode="decimal"
            placeholder="No limit"
            aria-describedby={problem ? fieldIds.problem : undefined}
            value={form.maximumScore}
            onChange={(event) => change('maximumScore', event.target.value)}
          />
        </div>
        <ChoiceField
          label="New season"
          choices={RESET_CHOICES}
          value={form.reset}
          onChange={(value) => change('reset', value)}
        />
      </div>

      <fieldset className="flex flex-col gap-2" aria-labelledby={kindGroupId}>
        <legend id={kindGroupId} className="mb-1 text-sm text-bolt-elements-textPrimary">
          Kind of board
        </legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {KIND_CHOICES.map((choice) => (
            <label
              key={choice.value}
              className={classNames(
                'flex cursor-pointer gap-2 rounded-md border p-3',
                form.kind === choice.value
                  ? 'border-bolt-elements-borderColorActive bg-bolt-elements-item-backgroundAccent/40'
                  : 'border-bolt-elements-borderColor',
              )}
            >
              <input
                type="radio"
                name={`${kindGroupId}-kind`}
                className="mt-1"
                value={choice.value}
                checked={form.kind === choice.value}
                onChange={() => change('kind', choice.value)}
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-bolt-elements-textPrimary">{choice.label}</span>
                <span className={PANEL_TEXT}>{choice.explanation}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {problem && (
        <p id={fieldIds.problem} role="alert" className="text-sm text-red-600 dark:text-red-400">
          {problem}
        </p>
      )}

      <div className="flex gap-2">
        <button type="submit" className={PANEL_PRIMARY_BUTTON} disabled={isBusy}>
          <span className="i-ph:floppy-disk" aria-hidden="true" />
          {isNew ? 'Create board' : 'Save board'}
        </button>
        <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * A board ID suggested from a name, while the developer has not typed one.
 * @param name - The board's name.
 * @returns The ID: lowercase letters and digits joined by dashes; empty for a name with neither.
 */
function boardIdSuggestionOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAXIMUM_BOARD_NAME_LENGTH);
}

/** The props of `BoardRow`. */
interface BoardRowProps {
  board: BoardView;
  isBusy: boolean;
  isOpen: boolean;
  onOpen: (board: BoardView) => void;
  onEdit: (board: BoardView) => void;
  onVisibility: (board: BoardView, visibility: BoardVisibility) => void;
}

/**
 * One board of the list: its name and ID, kind, rules, season, entries and visibility, and its actions.
 * @param props - The board and what the actions do.
 * @returns The row.
 */
function BoardRow({ board, isBusy, isOpen, onOpen, onEdit, onVisibility }: BoardRowProps) {
  const rules = [
    board.sortOrder === 'high' ? 'Highest first' : 'Lowest first',
    board.scoreFormat === 'time' ? 'time' : 'number',
    `keeps ${board.keep}`,
    `new season: ${labelOf(RESET_CHOICES, board.reset).toLowerCase()}`,
  ].join(' · ');

  return (
    <tr
      className={classNames(
        'border-t border-bolt-elements-borderColor',
        isOpen && 'bg-bolt-elements-background-depth-3',
      )}
    >
      <td className="py-2 pr-3">
        <div className="flex flex-col">
          <span className="font-medium text-bolt-elements-textPrimary">{board.name}</span>
          <span className="font-mono text-xs text-bolt-elements-textTertiary">{board.boardId}</span>
        </div>
      </td>
      <td className="py-2 pr-3">
        <Badge tone={board.kind === 'competitive' ? 'accent' : 'muted'}>
          {board.kind === 'competitive' ? 'Competitive' : 'Casual'}
        </Badge>
      </td>
      <td className="py-2 pr-3 text-xs">{rules}</td>
      <td className="py-2 pr-3 text-right tabular-nums">{board.season}</td>
      <td className="py-2 pr-3 text-right tabular-nums">{board.entries}</td>
      <td className="py-2 pr-3">
        <Badge tone={board.visibility === 'shown' ? 'muted' : 'warning'}>{VISIBILITY_LABELS[board.visibility]}</Badge>
      </td>
      <td className="py-2">
        <div className="flex flex-wrap justify-end gap-1.5">
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            aria-label={`Scores of ${board.name}`}
            onClick={() => onOpen(board)}
          >
            <span className="i-ph:list-numbers" aria-hidden="true" />
            Scores
          </button>
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            aria-label={`Edit ${board.name}`}
            disabled={isBusy}
            onClick={() => onEdit(board)}
          >
            <span className="i-ph:pencil-simple" aria-hidden="true" />
            Edit
          </button>
          {board.visibility !== 'shown' && (
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              aria-label={`Show ${board.name}`}
              disabled={isBusy}
              onClick={() => onVisibility(board, 'shown')}
            >
              Show
            </button>
          )}
          {board.visibility === 'shown' && (
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              aria-label={`Hide ${board.name}`}
              disabled={isBusy}
              onClick={() => onVisibility(board, 'hidden')}
            >
              Hide
            </button>
          )}
          {board.visibility !== 'archived' && (
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              aria-label={`Archive ${board.name}`}
              disabled={isBusy}
              onClick={() => onVisibility(board, 'archived')}
            >
              Archive
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

/** The props of `BoardListCard`. */
interface BoardListCardProps {
  list: LeaderboardsList | null;
  isBusy: boolean;
  openBoardId: string | null;
  onNew: () => void;
  onRefresh: () => void;
  onOpen: (board: BoardView) => void;
  onEdit: (board: BoardView) => void;
  onVisibility: (board: BoardView, visibility: BoardVisibility) => void;
}

/**
 * Every board of the game, with **New board**.
 * @param props - The list and what the controls do.
 * @returns The card.
 */
function BoardListCard({
  list,
  isBusy,
  openBoardId,
  onNew,
  onRefresh,
  onOpen,
  onEdit,
  onVisibility,
}: BoardListCardProps) {
  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
      <div className="flex items-center justify-between gap-2">
        <h3 className={PANEL_HEADING}>This game's boards</h3>
        <div className="flex gap-2">
          <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={onRefresh}>
            <span className="i-ph:arrow-clockwise" aria-hidden="true" />
            Read again
          </button>
          <button type="button" className={PANEL_PRIMARY_BUTTON} disabled={isBusy} onClick={onNew}>
            <span className="i-ph:plus" aria-hidden="true" />
            New board
          </button>
        </div>
      </div>
      <p className={PANEL_TEXT}>
        Shown boards are listed in the game. Hidden boards take scores while you prepare them; archived boards keep
        their scores and take no more.
      </p>

      {list === null && <p className={PANEL_TEXT}>Reading this game's boards…</p>}
      {list !== null && list.boards.length === 0 && (
        <p className={PANEL_TEXT}>No boards yet. Make one, and the game can post scores to it by its ID.</p>
      )}
      {list !== null && list.boards.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-bolt-elements-textSecondary" aria-label="Boards">
            <thead className="text-xs uppercase tracking-wide text-bolt-elements-textTertiary">
              <tr>
                <th className="pb-2 pr-3 font-medium">Board</th>
                <th className="pb-2 pr-3 font-medium">Kind</th>
                <th className="pb-2 pr-3 font-medium">Rules</th>
                <th className="pb-2 pr-3 text-right font-medium">Season</th>
                <th className="pb-2 pr-3 text-right font-medium">Scores</th>
                <th className="pb-2 pr-3 font-medium">Visibility</th>
                <th className="pb-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.boards.map((board) => (
                <BoardRow
                  key={board.boardId}
                  board={board}
                  isBusy={isBusy}
                  isOpen={board.boardId === openBoardId}
                  onOpen={onOpen}
                  onEdit={onEdit}
                  onVisibility={onVisibility}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The props of `EntryRow`. */
interface EntryRowProps {
  entry: BoardEntry;
  scoreFormat: BoardScoreFormat;
  isBusy: boolean;
  isConfirmingRemoval: boolean;
  onRemove: (entry: BoardEntry | null) => void;
  onConfirmRemove: (entry: BoardEntry) => void;
  onHidden: (entry: BoardEntry, isHidden: boolean) => void;
}

/**
 * One score of a board: rank, player, score, whether the server confirmed it, when, and its actions.
 * @param props - The score and what the actions do.
 * @returns The row.
 */
function EntryRow({
  entry,
  scoreFormat,
  isBusy,
  isConfirmingRemoval,
  onRemove,
  onConfirmRemove,
  onHidden,
}: EntryRowProps) {
  const name = entry.displayName || entry.discordId;

  return (
    <tr className={classNames('border-t border-bolt-elements-borderColor', entry.hidden && 'opacity-60')}>
      <td className="py-2 pr-3 text-right tabular-nums">{entry.rank ?? NOTHING_MARK}</td>
      <td className="py-2 pr-3">
        <div className="flex flex-col">
          <span className="font-medium text-bolt-elements-textPrimary">{name}</span>
          <span className="font-mono text-xs text-bolt-elements-textTertiary">{entry.discordId}</span>
        </div>
      </td>
      <td className="py-2 pr-3 text-right font-mono tabular-nums text-bolt-elements-textPrimary">
        {formatScore(entry.score, scoreFormat)}
      </td>
      <td className="py-2 pr-3">
        <div className="flex flex-wrap gap-1">
          {entry.confirmed && <Badge tone="accent">Confirmed</Badge>}
          {entry.hidden && <Badge tone="warning">Hidden player</Badge>}
        </div>
      </td>
      <td className="py-2 pr-3 whitespace-nowrap">{formatMoment(entry.achievedAt)}</td>
      <td className="py-2">
        <div className="flex flex-wrap justify-end gap-1.5">
          {isConfirmingRemoval ? (
            <>
              <button
                type="button"
                className={PANEL_DANGER_BUTTON}
                disabled={isBusy}
                onClick={() => onConfirmRemove(entry)}
              >
                <span className="i-ph:trash" aria-hidden="true" />
                Remove this score
              </button>
              <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={() => onRemove(null)}>
                Keep it
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={PANEL_DANGER_BUTTON}
                aria-label={`Remove ${name}'s score`}
                disabled={isBusy}
                onClick={() => onRemove(entry)}
              >
                Remove
              </button>
              <button
                type="button"
                className={PANEL_SECONDARY_BUTTON}
                aria-label={entry.hidden ? `Show ${name} again` : `Hide ${name}`}
                disabled={isBusy}
                onClick={() => onHidden(entry, !entry.hidden)}
              >
                <span className={entry.hidden ? 'i-ph:eye' : 'i-ph:eye-slash'} aria-hidden="true" />
                {entry.hidden ? 'Show player' : 'Hide player'}
              </button>
            </>
          )}
        </div>
      </td>
    </tr>
  );
}

/** The props of `BoardEntriesCard`. */
interface BoardEntriesCardProps {
  board: BoardView;
  entriesPage: BoardEntriesPage | null;
  isBusy: boolean;
  onPage: (season: number, page: number) => void;
  onNewSeason: (board: BoardView) => void;
  onRemove: (entry: BoardEntry) => void;
  onHidden: (entry: BoardEntry, isHidden: boolean) => void;
  onClose: () => void;
}

/**
 * One board's scores in one season, best first and hidden players last, with remove and hide, the seasons and
 * the pages.
 * @param props - The board, its page and what the controls do.
 * @returns The card.
 */
function BoardEntriesCard({
  board,
  entriesPage,
  isBusy,
  onPage,
  onNewSeason,
  onRemove,
  onHidden,
  onClose,
}: BoardEntriesCardProps) {
  const [removingEntryId, setRemovingEntryId] = useState<number | null>(null);
  const season = entriesPage?.season ?? board.season;
  const page = entriesPage?.page ?? 1;
  const pageCount = entriesPage === null ? 1 : Math.max(1, Math.ceil(entriesPage.total / entriesPage.pageSize));

  return (
    <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')} aria-label={`Scores of ${board.name}`} role="region">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={PANEL_HEADING}>
          {board.name} · season {season}
          {season !== board.season && <span className="ml-1 text-sm font-normal">(current: {board.season})</span>}
        </h3>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            disabled={isBusy || season <= 1}
            onClick={() => onPage(season - 1, 1)}
          >
            <span className="i-ph:caret-left" aria-hidden="true" />
            Earlier season
          </button>
          <button
            type="button"
            className={PANEL_SECONDARY_BUTTON}
            disabled={isBusy || season >= board.season}
            onClick={() => onPage(season + 1, 1)}
          >
            Later season
            <span className="i-ph:caret-right" aria-hidden="true" />
          </button>
          <button type="button" className={PANEL_SECONDARY_BUTTON} disabled={isBusy} onClick={() => onNewSeason(board)}>
            <span className="i-ph:flag-checkered" aria-hidden="true" />
            Start a new season
          </button>
          <button type="button" className={PANEL_SECONDARY_BUTTON} aria-label="Close the scores" onClick={onClose}>
            <span className="i-ph:x" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className={PANEL_TEXT}>
        Removing a score takes it off the board for good. Hiding a player leaves them out of every board of this game;
        their scores are kept and come back when you show them again.
      </p>

      {entriesPage === null && <p className={PANEL_TEXT}>Reading the scores…</p>}
      {entriesPage !== null && entriesPage.entries.length === 0 && (
        <p className={PANEL_TEXT}>No scores in this season yet.</p>
      )}
      {entriesPage !== null && entriesPage.entries.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-bolt-elements-textSecondary" aria-label="Scores">
            <thead className="text-xs uppercase tracking-wide text-bolt-elements-textTertiary">
              <tr>
                <th className="pb-2 pr-3 text-right font-medium">Rank</th>
                <th className="pb-2 pr-3 font-medium">Player</th>
                <th className="pb-2 pr-3 text-right font-medium">Score</th>
                <th className="pb-2 pr-3 font-medium">
                  <span className="sr-only">Notes</span>
                </th>
                <th className="pb-2 pr-3 font-medium">Achieved</th>
                <th className="pb-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {entriesPage.entries.map((entry) => (
                <EntryRow
                  key={entry.id}
                  entry={entry}
                  scoreFormat={board.scoreFormat}
                  isBusy={isBusy}
                  isConfirmingRemoval={removingEntryId === entry.id}
                  onRemove={(removing) => setRemovingEntryId(removing === null ? null : removing.id)}
                  onConfirmRemove={(removed) => {
                    setRemovingEntryId(null);
                    onRemove(removed);
                  }}
                  onHidden={onHidden}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {entriesPage !== null && entriesPage.total > entriesPage.pageSize && (
        <nav className="flex flex-wrap items-center justify-between gap-2" aria-label="Pages of scores">
          <span className="text-xs text-bolt-elements-textTertiary">
            Page {page} of {pageCount} · {entriesPage.total} scores
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              disabled={isBusy || page <= 1}
              onClick={() => onPage(season, page - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              className={PANEL_SECONDARY_BUTTON}
              disabled={isBusy || page >= pageCount}
              onClick={() => onPage(season, page + 1)}
            >
              Next
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}

/** Which board form is open: none, a new board, or one board being edited. */
type FormState = { mode: 'closed' } | { mode: 'new' } | { mode: 'edit'; board: BoardView };

/**
 * The Leaderboards section.
 * @param props - The section props.
 * @returns The section.
 */
export function LeaderboardsSection({ projectId, status }: BackendSectionProps) {
  const gameId = status.settings.gameId;
  const hasBackend = status.supabase !== null && gameId !== null;
  const [list, setList] = useState<LeaderboardsList | null>(null);
  const [formState, setFormState] = useState<FormState>({ mode: 'closed' });
  const [openBoardId, setOpenBoardId] = useState<string | null>(null);
  const [entriesQuery, setEntriesQuery] = useState<{ season: number | null; page: number }>({ season: null, page: 1 });
  const [entriesPage, setEntriesPage] = useState<BoardEntriesPage | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<BackendCallRefusal | null>(null);

  const loadList = useCallback(async () => {
    if (!hasBackend || gameId === null) {
      return;
    }

    const answer = await callLeaderboardsRoute<LeaderboardsList>(projectId, gameId, { action: 'list' });

    if (answer.ok) {
      setList(answer.value);
      setRefusal(null);
    } else {
      setRefusal(answer);
    }
  }, [projectId, gameId, hasBackend]);

  const loadEntries = useCallback(async () => {
    if (!hasBackend || gameId === null || openBoardId === null) {
      return;
    }

    const answer = await callLeaderboardsRoute<BoardEntriesPage>(projectId, gameId, {
      action: 'entries',
      boardId: openBoardId,
      ...entriesQuery,
    });

    if (answer.ok) {
      setEntriesPage(answer.value);
    } else {
      setRefusal(answer);
    }
  }, [projectId, gameId, hasBackend, openBoardId, entriesQuery]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  if (!hasBackend || gameId === null) {
    return (
      <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
        <p className={PANEL_TEXT}>Leaderboards live in this game's backend. Set one up first.</p>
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

  /**
   * Sends one change, shows its refusal, and reads the list (and the open board's scores) again after it.
   * @param request - The change.
   * @returns The answer, or `null` when it was refused.
   */
  const change = async <Value,>(request: LeaderboardsRequest): Promise<Value | null> => {
    setIsBusy(true);
    setRefusal(null);

    const answer = await callLeaderboardsRoute<Value>(projectId, gameId, request);

    setIsBusy(false);

    if (!answer.ok) {
      setRefusal(answer);
      return null;
    }

    await Promise.all([loadList(), loadEntries()]);

    return answer.value;
  };

  const saveBoard = async (board: BoardForm, create: boolean): Promise<boolean> => {
    const saved = await change<BoardView>({ action: 'save', create, board });

    if (saved === null) {
      return false;
    }

    toast.success(create ? `Board "${saved.name}" created.` : `Board "${saved.name}" saved.`);
    setFormState({ mode: 'closed' });

    return true;
  };

  const setVisibility = async (board: BoardView, visibility: BoardVisibility) => {
    if (await change<BoardView>({ action: 'visibility', boardId: board.boardId, visibility })) {
      toast.success(`${board.name} is ${VISIBILITY_LABELS[visibility].toLowerCase()}.`);
    }
  };

  const startNewSeason = async (board: BoardView) => {
    const answer = await change<{ season: number }>({ action: 'new-season', boardId: board.boardId });

    if (answer !== null) {
      setEntriesQuery({ season: null, page: 1 });
      toast.success(`${board.name} is in season ${answer.season}.`);
    }
  };

  const removeScore = async (entry: BoardEntry) => {
    if (await change<{ removed: boolean }>({ action: 'remove-score', scoreId: entry.id, reason: '' })) {
      toast.success(`Removed ${entry.displayName || entry.discordId}'s score.`);
    }
  };

  const setPlayerHidden = async (entry: BoardEntry, isHidden: boolean) => {
    const action = isHidden ? 'hide-player' : 'unhide-player';
    const name = entry.displayName || entry.discordId;

    if (await change<{ hidden: boolean }>({ action, discordId: entry.discordId })) {
      toast.success(isHidden ? `${name} is hidden from every board.` : `${name} is back on the boards.`);
    }
  };

  const openBoard = (board: BoardView) => {
    setOpenBoardId(board.boardId);
    setEntriesPage(null);
    setEntriesQuery({ season: null, page: 1 });
  };

  const openedBoard = list?.boards.find((board) => board.boardId === openBoardId) ?? null;

  return (
    <div className="flex flex-col gap-4">
      {refusal && <RefusalMessage refusal={refusal} />}
      <BoardListCard
        list={list}
        isBusy={isBusy}
        openBoardId={openBoardId}
        onNew={() => setFormState({ mode: 'new' })}
        onRefresh={() => void loadList()}
        onOpen={openBoard}
        onEdit={(board) => setFormState({ mode: 'edit', board })}
        onVisibility={(board, visibility) => void setVisibility(board, visibility)}
      />
      {formState.mode !== 'closed' && (
        <BoardFormCard
          key={formState.mode === 'edit' ? formState.board.boardId : 'new'}
          editing={formState.mode === 'edit' ? formState.board : null}
          isBusy={isBusy}
          onSave={saveBoard}
          onCancel={() => setFormState({ mode: 'closed' })}
        />
      )}
      {openedBoard !== null && (
        <BoardEntriesCard
          board={openedBoard}
          entriesPage={entriesPage}
          isBusy={isBusy}
          onPage={(season, page) => setEntriesQuery({ season, page })}
          onNewSeason={(board) => void startNewSeason(board)}
          onRemove={(entry) => void removeScore(entry)}
          onHidden={(entry, isHidden) => void setPlayerHidden(entry, isHidden)}
          onClose={() => setOpenBoardId(null)}
        />
      )}
    </div>
  );
}
