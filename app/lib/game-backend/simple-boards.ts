/**
 * The simple leaderboards a game declares in its own settings file (SIMPLE_LEADERBOARD.md).
 *
 * A game lists up to five boards as `defaultLeaderboards` in `src/config/game-backend.json`, and the App Builder makes
 * them in CODEWRX Player Services by itself: no panel, no Game Backend, no Supabase. This module holds the two pure
 * halves of that, shared by the browser and the route so both check the list the same way:
 *
 *  - `checkSimpleBoards` reads the list as the file holds it, with each entry's defaults filled in, and says why
 *    any entry is refused. An invalid entry never blocks the valid ones.
 *  - `planSimpleBoardSync` compares the checked list with the boards the game has, and answers the changes to make
 *    and the boards that need none. It creates, shows and renames freely; it changes the rules of a board only
 *    while it has no scores, because changing them later would reinterpret every score already on it; it never
 *    deletes a board, and it archives only the automatic `high-scores` board, and only while it is unlisted and
 *    empty, so five listed boards fit.
 *
 * A simple board is always Casual and never resets, so neither is a field. Isomorphic: no server import.
 */
import { isValidGameId } from './game-id';

/** How many simple boards a game may have that are not archived. */
export const MAXIMUM_SIMPLE_BOARDS = 5;

/**
 * How many scores one simple board holds: its top 10, so CODEWRX stores at most 50 a game (5 boards × 10). This is the
 * platform's own limit, never a field of a game's settings; more needs the developer's own Game Backend.
 *
 * 🔴 The store enforces it. Change `platform_most_board_entries` in
 * `game-backend-kit/player-services/100_player_services.sql` to the same number, raise that file's version, and run
 * `player-services-store.mjs setup`; `simple-board-cap.spec.ts` fails when the numbers differ.
 */
export const MAXIMUM_SIMPLE_BOARD_ENTRIES = 10;

/** The board CODEWRX gives every new game, with nothing to set up. */
export const AUTOMATIC_BOARD_ID = 'high-scores';

/** The longest board name, in characters (the kit's limit). */
const MAXIMUM_BOARD_NAME_LENGTH = 100;

/** Which way a board ranks. */
export type SimpleBoardSortOrder = 'high' | 'low';

/** How a board's scores are shown: a number, or a time in milliseconds. */
export type SimpleBoardScoreFormat = 'number' | 'time';

/**
 * Which score stands for a player. Not `total`, which a Game Backend's boards have: a player outside the top 10 has no
 * stored score to add to.
 */
export type SimpleBoardKeep = 'best' | 'latest';

/** Why a simple board cannot add up a total, and what to do instead. */
export const TOTAL_NEEDS_BACKEND_TEXT = `A simple leaderboard stores only its top ${MAXIMUM_SIMPLE_BOARD_ENTRIES} scores, so it cannot add up a total. Use best or latest, or make the board in a Game Backend.`;

/** One entry of `defaultLeaderboards` as the settings file may write it: only `boardId` and `name` are required. */
export interface SimpleBoardSetting {
  /** Lowercase letters and digits joined by single dashes, at most 64 characters (the game ID rule). */
  boardId: string;

  /** The name players see, 1 to 100 characters. */
  name: string;

  /** `high` (the default): a bigger score ranks first. `low`: a smaller one does (times, strokes). */
  sortOrder?: SimpleBoardSortOrder;

  /** `number` (the default) or `time` (milliseconds). */
  scoreFormat?: SimpleBoardScoreFormat;

  /** `best` (the default) or `latest`. */
  keep?: SimpleBoardKeep;

  /** The lowest score the board takes; absent or `null` for no limit. */
  minimumScore?: number | null;

  /** The highest score the board takes; absent or `null` for no limit. */
  maximumScore?: number | null;
}

/** One listed board, checked, with every default filled in. */
export interface SimpleBoard {
  boardId: string;
  name: string;
  sortOrder: SimpleBoardSortOrder;
  scoreFormat: SimpleBoardScoreFormat;
  keep: SimpleBoardKeep;
  minimumScore: number | null;
  maximumScore: number | null;
}

/** Why a listed board was refused. */
export type SimpleBoardProblemReason = 'board_invalid' | 'competitive_board' | 'too_many_boards' | 'board_id_taken';

/** One refused entry of the list. */
export interface SimpleBoardProblem {
  /** The entry's board ID when it has a readable one, else `null`. */
  boardId: string | null;
  reason: SimpleBoardProblemReason;
  message: string;
}

/** The list, checked. */
export interface SimpleBoardsCheck {
  /** The entries that may be synced, in the order of the list. */
  boards: SimpleBoard[];

  /** Why each other entry was refused. */
  problems: SimpleBoardProblem[];
}

/** One board the game already has, as the Player Services route lists it. */
export interface ExistingSimpleBoard extends Omit<SimpleBoard, 'keep'> {
  /** `total` only on a board made before simple boards were limited to their top scores. */
  keep: SimpleBoardKeep | 'total';

  visibility: 'shown' | 'hidden' | 'archived';

  /** The number of live scores on the board. */
  entries: number;
}

/** One change the sync makes, in order. */
export type SimpleBoardSyncStep =
  | { kind: 'archive'; boardId: string }
  | { kind: 'show'; boardId: string }
  | { kind: 'create'; board: SimpleBoard }
  | { kind: 'update'; board: SimpleBoard };

/** What the sync did, or found, for one board. */
export type SimpleBoardSyncOutcome =
  | 'created'
  | 'ready'
  | 'updated'
  | 'shown_again'
  | 'archived'
  | 'rules_differ'
  | 'limit_reached'
  | 'unreachable'
  | SimpleBoardProblemReason;

/** The sync's answer for one board. */
export interface SimpleBoardSyncResult {
  /** The board, or `null` for a problem with the whole list (`too_many_boards`). */
  boardId: string | null;
  outcome: SimpleBoardSyncOutcome;

  /** What to tell the developer, or `null` when nothing needs saying. */
  message: string | null;
}

/** The sync's plan. */
export interface SimpleBoardSyncPlan {
  /** The changes to make, in order: an archive first, so a full list fits. */
  steps: SimpleBoardSyncStep[];

  /** The boards that need no change, and those whose rules cannot change because they have scores. */
  results: SimpleBoardSyncResult[];
}

/** The outcomes that need no word to the developer. */
const QUIET_OUTCOMES: ReadonlySet<SimpleBoardSyncOutcome> = new Set(['created', 'ready', 'updated', 'shown_again']);

/** Why a board name is refused. */
const NAME_INVALID_TEXT = `Give the board a name of 1 to ${MAXIMUM_BOARD_NAME_LENGTH} characters.`;

/** Why a board ID is refused. */
const ID_INVALID_TEXT = 'A board ID is lowercase letters and digits joined by single dashes, e.g. fastest-lap.';

/**
 * Reads the `defaultLeaderboards` field of the parsed settings file. Its entries are kept exactly as written, invalid ones
 * too, so a typo is reported rather than erased the next time the file is written.
 * @param value - The field's value.
 * @returns The list, or `null` when the field is absent or not a list.
 */
export function readSimpleBoardsField(value: unknown): unknown[] | null {
  return Array.isArray(value) ? [...value] : null;
}

/**
 * Checks the list as the settings file holds it.
 * @param list - The `defaultLeaderboards` entries, as written.
 * @param takenBoardIds - The board IDs the game's Game Backend uses for custom boards; a simple board may not take
 *   one (one ID, one home).
 * @returns The boards that may be synced and why each other entry is refused. More than five entries refuses the
 *   whole list.
 */
export function checkSimpleBoards(list: readonly unknown[], takenBoardIds: readonly string[] = []): SimpleBoardsCheck {
  if (list.length > MAXIMUM_SIMPLE_BOARDS) {
    return {
      boards: [],
      problems: [
        {
          boardId: null,
          reason: 'too_many_boards',
          message: `defaultLeaderboards lists ${list.length} boards; a game has at most ${MAXIMUM_SIMPLE_BOARDS}. More boards need a Game Backend.`,
        },
      ],
    };
  }

  const boards: SimpleBoard[] = [];
  const problems: SimpleBoardProblem[] = [];
  const seenBoardIds = new Set<string>();

  for (const entry of list) {
    const checked = checkSimpleBoardEntry(entry);

    if (!checked.ok) {
      problems.push(checked.problem);
      continue;
    }

    const { board } = checked;

    if (seenBoardIds.has(board.boardId)) {
      problems.push({
        boardId: board.boardId,
        reason: 'board_invalid',
        message: `defaultLeaderboards lists "${board.boardId}" more than once.`,
      });
      continue;
    }

    seenBoardIds.add(board.boardId);

    if (takenBoardIds.includes(board.boardId)) {
      problems.push({
        boardId: board.boardId,
        reason: 'board_id_taken',
        message: `"${board.boardId}" is a custom board in your Game Backend. Give the simple board another ID.`,
      });
      continue;
    }

    boards.push(board);
  }

  return { boards, problems };
}

/**
 * Checks one entry of the list.
 * @param entry - The entry as written.
 * @returns The board with its defaults, or why it is refused.
 */
function checkSimpleBoardEntry(
  entry: unknown,
): { ok: true; board: SimpleBoard } | { ok: false; problem: SimpleBoardProblem } {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return refuse(null, 'board_invalid', 'Each entry of defaultLeaderboards is an object with a boardId and a name.');
  }

  const fields = entry as Record<string, unknown>;
  const boardId = typeof fields.boardId === 'string' ? fields.boardId : null;

  if (boardId === null || !isValidGameId(boardId)) {
    return refuse(boardId, 'board_invalid', ID_INVALID_TEXT);
  }

  const name = typeof fields.name === 'string' ? fields.name.trim() : '';

  if (name.length === 0 || name.length > MAXIMUM_BOARD_NAME_LENGTH) {
    return refuse(boardId, 'board_invalid', `"${boardId}": ${NAME_INVALID_TEXT}`);
  }

  if (fields.kind !== undefined && fields.kind !== 'casual') {
    return refuse(
      boardId,
      'competitive_board',
      `"${boardId}": simple leaderboards are Casual. A Competitive board needs a Game Backend.`,
    );
  }

  if (fields.reset !== undefined && fields.reset !== 'never') {
    return refuse(
      boardId,
      'board_invalid',
      `"${boardId}": simple leaderboards never reset. Seasons and resets need a Game Backend.`,
    );
  }

  if (fields.keep === 'total') {
    return refuse(boardId, 'board_invalid', `"${boardId}": ${TOTAL_NEEDS_BACKEND_TEXT}`);
  }

  const sortOrder = choiceOf(fields.sortOrder, ['high', 'low'] as const, 'high');
  const scoreFormat = choiceOf(fields.scoreFormat, ['number', 'time'] as const, 'number');
  const keep = choiceOf(fields.keep, ['best', 'latest'] as const, 'best');

  if (sortOrder === null || scoreFormat === null || keep === null) {
    return refuse(
      boardId,
      'board_invalid',
      `"${boardId}": sortOrder is high or low, scoreFormat is number or time, keep is best or latest.`,
    );
  }

  const minimumScore = scoreLimitOf(fields.minimumScore);
  const maximumScore = scoreLimitOf(fields.maximumScore);

  if (minimumScore === undefined || maximumScore === undefined) {
    return refuse(boardId, 'board_invalid', `"${boardId}": a score limit is a number, or null for none.`);
  }

  if (minimumScore !== null && maximumScore !== null && minimumScore > maximumScore) {
    return refuse(boardId, 'board_invalid', `"${boardId}": the lowest score cannot be above the highest.`);
  }

  return { ok: true, board: { boardId, name, sortOrder, scoreFormat, keep, minimumScore, maximumScore } };
}

/**
 * A refused entry.
 * @param boardId - Its board ID, when readable.
 * @param reason - Why.
 * @param message - What to tell the developer.
 * @returns The refusal.
 */
function refuse(
  boardId: string | null,
  reason: SimpleBoardProblemReason,
  message: string,
): { ok: false; problem: SimpleBoardProblem } {
  return { ok: false, problem: { boardId, reason, message } };
}

/**
 * One of a setting's choices, or its default when the field is absent.
 * @param value - The field.
 * @param choices - The allowed values.
 * @param fallback - The default.
 * @returns The choice, or `null` when the field holds something else.
 */
function choiceOf<Choice extends string>(value: unknown, choices: readonly Choice[], fallback: Choice): Choice | null {
  if (value === undefined) {
    return fallback;
  }

  return choices.find((choice) => choice === value) ?? null;
}

/**
 * A score limit: absent or `null` for none, else a finite number.
 * @param value - The field.
 * @returns The limit, `null` for none, or `undefined` when the field holds something else.
 */
function scoreLimitOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }

  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Whether two boards rank, show, keep and limit scores the same way. The name is not a rule: renaming a board
 * with scores changes nothing about them.
 * @param listed - The board as the file lists it.
 * @param existing - The board as the game has it.
 * @returns True when the rules match.
 */
function hasSameRules(listed: SimpleBoard, existing: ExistingSimpleBoard): boolean {
  return (
    listed.sortOrder === existing.sortOrder &&
    listed.scoreFormat === existing.scoreFormat &&
    listed.keep === existing.keep &&
    listed.minimumScore === existing.minimumScore &&
    listed.maximumScore === existing.maximumScore
  );
}

/**
 * The changes that make the game's simple boards match its list.
 * @param boards - The checked list (`checkSimpleBoards`).
 * @param existing - Every simple board the game has: shown, hidden and archived.
 * @returns The steps, in order, and the boards that need no step.
 */
export function planSimpleBoardSync(
  boards: readonly SimpleBoard[],
  existing: readonly ExistingSimpleBoard[],
): SimpleBoardSyncPlan {
  const steps: SimpleBoardSyncStep[] = [];
  const results: SimpleBoardSyncResult[] = [];

  if (boards.length === 0) {
    return { steps, results };
  }

  const existingById = new Map(existing.map((board) => [board.boardId, board]));
  const automaticBoard = existingById.get(AUTOMATIC_BOARD_ID);
  const isAutomaticBoardListed = boards.some((board) => board.boardId === AUTOMATIC_BOARD_ID);

  // The automatic board holds one of the five places. Unlisted and empty, it gives its place to the list.
  if (
    automaticBoard !== undefined &&
    !isAutomaticBoardListed &&
    automaticBoard.visibility !== 'archived' &&
    automaticBoard.entries === 0
  ) {
    steps.push({ kind: 'archive', boardId: AUTOMATIC_BOARD_ID });
  }

  for (const board of boards) {
    const current = existingById.get(board.boardId);

    if (current === undefined) {
      steps.push({ kind: 'create', board });
      continue;
    }

    if (current.visibility === 'archived') {
      steps.push({ kind: 'show', boardId: board.boardId });
    }

    if (!hasSameRules(board, current)) {
      if (current.entries > 0) {
        results.push({
          boardId: board.boardId,
          outcome: 'rules_differ',
          message: `"${board.boardId}" already has scores, so its rules were not changed. Change them in Backend ▸ Leaderboards, or give the board a new ID.`,
        });
      } else {
        steps.push({ kind: 'update', board });
      }

      continue;
    }

    if (board.name !== current.name) {
      steps.push({ kind: 'update', board });
      continue;
    }

    if (current.visibility !== 'archived') {
      results.push({ boardId: board.boardId, outcome: 'ready', message: null });
    }
  }

  return { steps, results };
}

/**
 * What a step did, when it worked.
 * @param step - The step.
 * @returns Its outcome.
 */
export function outcomeOfStep(step: SimpleBoardSyncStep): SimpleBoardSyncOutcome {
  const outcomes: Record<SimpleBoardSyncStep['kind'], SimpleBoardSyncOutcome> = {
    archive: 'archived',
    show: 'shown_again',
    create: 'created',
    update: 'updated',
  };

  return outcomes[step.kind];
}

/**
 * The board a step is about.
 * @param step - The step.
 * @returns Its board ID.
 */
export function boardIdOfStep(step: SimpleBoardSyncStep): string {
  return step.kind === 'create' || step.kind === 'update' ? step.board.boardId : step.boardId;
}

/**
 * Whether a result needs saying to the developer.
 * @param result - The result.
 * @returns False for a board that is simply there now.
 */
export function isNoticeableSyncResult(result: SimpleBoardSyncResult): boolean {
  return !QUIET_OUTCOMES.has(result.outcome);
}

/**
 * The message of an archived automatic board.
 * @returns The sentence.
 */
export function automaticBoardArchivedMessage(): string {
  return `"${AUTOMATIC_BOARD_ID}" was archived: defaultLeaderboards does not list it and it had no scores. List it to bring it back.`;
}

/**
 * A board as the settings file writes it: the defaults left out, so a board made in the panel reads as briefly as
 * one a developer typed.
 * @param board - The board.
 * @returns The entry.
 */
export function simpleBoardSettingOf(board: SimpleBoard): SimpleBoardSetting {
  const setting: SimpleBoardSetting = { boardId: board.boardId, name: board.name };

  if (board.sortOrder !== 'high') {
    setting.sortOrder = board.sortOrder;
  }

  if (board.scoreFormat !== 'number') {
    setting.scoreFormat = board.scoreFormat;
  }

  if (board.keep !== 'best') {
    setting.keep = board.keep;
  }

  if (board.minimumScore !== null) {
    setting.minimumScore = board.minimumScore;
  }

  if (board.maximumScore !== null) {
    setting.maximumScore = board.maximumScore;
  }

  return setting;
}
