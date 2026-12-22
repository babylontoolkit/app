/**
 * The checks and views of leaderboards, shared by the Game Backend and Player Services routes. Here rather than in
 * the route: a route may export nothing that needs server code but its `loader` and `action`, or the build fails.
 */
import { isValidGameId } from '~/lib/game-backend/game-id';
import type {
  BoardEntry,
  BoardForm,
  BoardKeep,
  BoardKind,
  BoardReset,
  BoardScoreFormat,
  BoardSortOrder,
  BoardView,
  BoardVisibility,
} from '~/routes/api.projects.$projectId.backend.leaderboards';
import { BackendRefusal } from './backend-request';

/** A cell of a kit answer, before it is checked. */
type KitRecord = Record<string, unknown>;

/** How many entries one page holds (`board_entries`' page size). */
export const BOARD_ENTRIES_PAGE_SIZE = 50;

/** The longest board name, in characters (`board_save`). */
export const MAXIMUM_BOARD_NAME_LENGTH = 100;

/** The choices of each board setting, in the order the form offers them. */
export const BOARD_CHOICES = {
  sortOrder: ['high', 'low'] as readonly BoardSortOrder[],
  scoreFormat: ['number', 'time'] as readonly BoardScoreFormat[],
  keep: ['best', 'latest', 'total'] as readonly BoardKeep[],
  reset: ['never', 'daily', 'weekly', 'monthly', 'manual'] as readonly BoardReset[],
  kind: ['casual', 'competitive'] as readonly BoardKind[],
  visibility: ['shown', 'hidden', 'archived'] as readonly BoardVisibility[],
};

/**
 * Checks the board form, as the kit would, so a refusal says why in plain words.
 * @param board - The body's `board`.
 * @returns The form.
 * @throws BackendRefusal (400 `board_invalid`).
 */
export function requireBoardForm(board: unknown): BoardForm {
  if (board === null || typeof board !== 'object') {
    throw new BackendRefusal(400, 'board_invalid', 'The board form is missing.');
  }

  const fields = board as KitRecord;
  const name = typeof fields.name === 'string' ? fields.name.trim() : '';

  if (name.length === 0 || name.length > MAXIMUM_BOARD_NAME_LENGTH) {
    throw new BackendRefusal(
      400,
      'board_invalid',
      `Give the board a name of 1 to ${MAXIMUM_BOARD_NAME_LENGTH} characters.`,
    );
  }

  const form: BoardForm = {
    boardId: requireBoardId(fields.boardId),
    name,
    sortOrder: requireChoice(fields.sortOrder, BOARD_CHOICES.sortOrder, 'Choose high or low first.'),
    scoreFormat: requireChoice(fields.scoreFormat, BOARD_CHOICES.scoreFormat, 'Choose a number or a time.'),
    keep: requireChoice(fields.keep, BOARD_CHOICES.keep, 'Choose best, latest or total.'),
    minimumScore: requireScoreLimit(fields.minimumScore),
    maximumScore: requireScoreLimit(fields.maximumScore),
    reset: requireChoice(fields.reset, BOARD_CHOICES.reset, 'Choose when the board starts a new season.'),
    kind: requireChoice(fields.kind, BOARD_CHOICES.kind, 'Choose Casual or Competitive.'),
  };

  if (form.minimumScore !== null && form.maximumScore !== null && form.minimumScore > form.maximumScore) {
    throw new BackendRefusal(400, 'board_invalid', 'The lowest score cannot be above the highest.');
  }

  return form;
}

/**
 * A board ID, checked: the same rule as a game ID.
 * @param boardId - The body's board ID.
 * @returns The board ID.
 * @throws BackendRefusal (400 `board_invalid`).
 */
export function requireBoardId(boardId: unknown): string {
  if (typeof boardId !== 'string' || !isValidGameId(boardId)) {
    throw new BackendRefusal(
      400,
      'board_invalid',
      'A board ID is lowercase letters and digits joined by single dashes, e.g. fastest-lap.',
    );
  }

  return boardId;
}

/**
 * One of a setting's choices.
 * @param value - The value sent.
 * @param choices - The allowed choices.
 * @param message - What the refusal says.
 * @returns The choice.
 * @throws BackendRefusal (400 `board_invalid`).
 */
export function requireChoice<Choice extends string>(
  value: unknown,
  choices: readonly Choice[],
  message: string,
): Choice {
  if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) {
    throw new BackendRefusal(400, 'board_invalid', message);
  }

  return value as Choice;
}

/**
 * A score limit: a finite number, or `null` for none.
 * @param value - The value sent.
 * @returns The limit.
 * @throws BackendRefusal (400 `board_invalid`).
 */
function requireScoreLimit(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new BackendRefusal(400, 'board_invalid', 'A score limit is a number, or empty for none.');
  }

  return value;
}

/**
 * One board as the panel shows it.
 * @param board - The board as `board_list` or `board_save` answers it.
 * @returns The board.
 */
export function boardViewOf(board: KitRecord): BoardView {
  return {
    boardId: textOf(board.boardId),
    name: textOf(board.name),
    sortOrder: board.sortOrder === 'low' ? 'low' : 'high',
    scoreFormat: board.scoreFormat === 'time' ? 'time' : 'number',
    keep: BOARD_CHOICES.keep.find((choice) => choice === board.keep) ?? 'best',
    minimumScore: numberOrNullOf(board.minimumScore),
    maximumScore: numberOrNullOf(board.maximumScore),
    reset: BOARD_CHOICES.reset.find((choice) => choice === board.reset) ?? 'never',
    kind: board.kind === 'competitive' ? 'competitive' : 'casual',
    visibility: BOARD_CHOICES.visibility.find((choice) => choice === board.visibility) ?? 'shown',
    season: countOf(board.season),
    createdAt: typeof board.createdAt === 'string' ? board.createdAt : null,
    entries: countOf(board.entries),
  };
}

/**
 * One score as the panel shows it.
 * @param entry - The score as `board_entries` answers it.
 * @returns The entry.
 */
export function boardEntryOf(entry: KitRecord): BoardEntry {
  return {
    id: countOf(entry.id),
    rank: numberOrNullOf(entry.rank),
    discordId: textOf(entry.discordId),
    displayName: textOf(entry.displayName),
    score: countOf(entry.score),
    confirmed: entry.confirmed === true,
    achievedAt: typeof entry.achievedAt === 'string' ? entry.achievedAt : null,
    hidden: entry.hidden === true,
  };
}

/**
 * A text field of a kit answer.
 * @param value - The field.
 * @returns The text, or empty when it is none.
 */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * A number field of a kit answer that may be `null`: Postgres answers `numeric` and `bigint` as text through
 * some drivers.
 * @param value - The field.
 * @returns The number, or `null` when it is none.
 */
function numberOrNullOf(value: unknown): number | null {
  const number = typeof value === 'string' ? Number(value) : value;

  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

/**
 * A count or score from a kit answer.
 * @param value - The field.
 * @returns The number, or 0 when it is none.
 */
export function countOf(value: unknown): number {
  return numberOrNullOf(value) ?? 0;
}
