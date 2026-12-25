/**
 * The boards file of **Import boards** (SPEC §4.15): a game's custom leaderboards as JSON, so a game with many boards
 * gets them all at once instead of one form at a time.
 *
 * The file is a list of boards, or `{ "boards": [...] }`. A board needs only `boardId` and `name`; every other setting
 * has the default of the **New board** form. A field this module does not know is refused by name rather than ignored:
 * a misspelled `sortOrder` would otherwise make a board that ranks the wrong way.
 *
 * Isomorphic: no server import. The route checks every board again.
 */
import { isValidGameId } from './game-id';
import type {
  BoardForm,
  BoardKeep,
  BoardKind,
  BoardReset,
  BoardScoreFormat,
  BoardSortOrder,
} from '~/routes/api.projects.$projectId.backend.leaderboards';

/** The most boards one file may hold. */
export const MAXIMUM_IMPORTED_BOARDS = 200;

/** The largest file read, in bytes: far more than 200 boards need. */
export const MAXIMUM_IMPORT_FILE_BYTES = 256 * 1024;

/** The longest board name, in characters (the kit's limit). */
const MAXIMUM_BOARD_NAME_LENGTH = 100;

/** The choices of each setting; the first one is the default, as in the **New board** form. */
const SORT_ORDERS: readonly BoardSortOrder[] = ['high', 'low'];
const SCORE_FORMATS: readonly BoardScoreFormat[] = ['number', 'time'];
const KEEPS: readonly BoardKeep[] = ['best', 'latest', 'total'];
const RESETS: readonly BoardReset[] = ['never', 'daily', 'weekly', 'monthly', 'manual'];
const KINDS: readonly BoardKind[] = ['casual', 'competitive'];

/** Every field a board of the file may have. */
const BOARD_FIELDS: readonly (keyof BoardForm)[] = [
  'boardId',
  'name',
  'sortOrder',
  'scoreFormat',
  'keep',
  'minimumScore',
  'maximumScore',
  'reset',
  'kind',
];

/** One board of the file that cannot be made. */
export interface BoardImportProblem {
  /** Its place in the file, from 1. */
  position: number;

  /** Its board ID, or `null` when it has no readable one. */
  boardId: string | null;
  message: string;
}

/** What a boards file holds, compared with the boards the game has. */
export interface BoardImport {
  /** The boards to make, in the file's order. */
  newBoards: BoardForm[];

  /** The IDs of the file's boards the game already has. The import leaves them as they are. */
  existingBoardIds: string[];

  /** The boards that cannot be made, and why. They stop none of the others. */
  problems: BoardImportProblem[];
}

/** A boards file, read; or why it cannot be. */
export type BoardImportCheck = { ok: true; boards: BoardImport } | { ok: false; message: string };

/**
 * Reads a boards file and sorts its boards into new, already there and refused.
 * @param text - The file's text.
 * @param gameBoardIds - The IDs of the custom boards the game has, archived ones included.
 * @param simpleBoardIds - The IDs of the game's simple boards, which no custom board may take.
 * @returns The boards, or why the whole file is refused: not JSON, no list, an empty list or too many boards.
 */
export function readBoardImport(
  text: string,
  gameBoardIds: readonly string[],
  simpleBoardIds: readonly string[],
): BoardImportCheck {
  const list = boardListOf(text);

  if (list === null) {
    return {
      ok: false,
      message: 'This is not a boards file. It must be JSON: a list of boards, each with a boardId and a name.',
    };
  }

  if (list.length === 0) {
    return { ok: false, message: 'This file lists no boards.' };
  }

  if (list.length > MAXIMUM_IMPORTED_BOARDS) {
    return {
      ok: false,
      message: `This file lists ${list.length} boards. Import at most ${MAXIMUM_IMPORTED_BOARDS} at a time.`,
    };
  }

  const boards: BoardImport = { newBoards: [], existingBoardIds: [], problems: [] };
  const seenBoardIds = new Set<string>();

  list.forEach((entry, index) => {
    const checked = checkImportedBoard(entry);
    const boardId = boardIdOf(entry);
    const refuse = (message: string) => boards.problems.push({ position: index + 1, boardId, message });

    if (!checked.ok) {
      refuse(checked.message);
    } else if (seenBoardIds.has(checked.board.boardId)) {
      refuse('The file lists this ID more than once. The first one is used.');
    } else if (simpleBoardIds.includes(checked.board.boardId)) {
      refuse('A simple leaderboard of this game already uses this ID.');
    } else if (gameBoardIds.includes(checked.board.boardId)) {
      boards.existingBoardIds.push(checked.board.boardId);
    } else {
      boards.newBoards.push(checked.board);
    }

    if (checked.ok) {
      seenBoardIds.add(checked.board.boardId);
    }
  });

  return { ok: true, boards };
}

/**
 * The list of a boards file.
 * @param text - The file's text; a byte order mark in front of it is ignored.
 * @returns The entries, unchecked, or `null` when the text holds no list of boards.
 */
function boardListOf(text: string): unknown[] | null {
  let content: unknown;

  try {
    content = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }

  const list = isRecord(content) ? content.boards : content;

  return Array.isArray(list) ? list : null;
}

/**
 * Checks one board of the file and fills in its defaults.
 * @param entry - The entry as written.
 * @returns The board, or why it is refused.
 */
function checkImportedBoard(entry: unknown): { ok: true; board: BoardForm } | { ok: false; message: string } {
  const refuse = (message: string) => ({ ok: false, message }) as const;

  if (!isRecord(entry)) {
    return refuse('A board is an object with a boardId and a name.');
  }

  const unknownField = Object.keys(entry).find((field) => !(BOARD_FIELDS as readonly string[]).includes(field));

  if (unknownField !== undefined) {
    return refuse(`"${unknownField}" is not a board setting. The settings are ${BOARD_FIELDS.join(', ')}.`);
  }

  const boardId = boardIdOf(entry);

  if (boardId === null || !isValidGameId(boardId)) {
    return refuse('A board ID is lowercase letters and digits joined by single dashes, e.g. fastest-lap.');
  }

  const name = typeof entry.name === 'string' ? entry.name.trim() : '';

  if (name.length === 0 || name.length > MAXIMUM_BOARD_NAME_LENGTH) {
    return refuse(`Give the board a name of 1 to ${MAXIMUM_BOARD_NAME_LENGTH} characters.`);
  }

  const sortOrder = choiceOf(entry.sortOrder, SORT_ORDERS);
  const scoreFormat = choiceOf(entry.scoreFormat, SCORE_FORMATS);
  const keep = choiceOf(entry.keep, KEEPS);
  const reset = choiceOf(entry.reset, RESETS);
  const kind = choiceOf(entry.kind, KINDS);

  if (sortOrder === null) {
    return refuse(choiceText('sortOrder', SORT_ORDERS));
  }

  if (scoreFormat === null) {
    return refuse(choiceText('scoreFormat', SCORE_FORMATS));
  }

  if (keep === null) {
    return refuse(choiceText('keep', KEEPS));
  }

  if (reset === null) {
    return refuse(choiceText('reset', RESETS));
  }

  if (kind === null) {
    return refuse(choiceText('kind', KINDS));
  }

  const minimumScore = scoreLimitOf(entry.minimumScore);
  const maximumScore = scoreLimitOf(entry.maximumScore);

  if (minimumScore === undefined || maximumScore === undefined) {
    return refuse('minimumScore and maximumScore are numbers, or null for no limit.');
  }

  if (minimumScore !== null && maximumScore !== null && minimumScore > maximumScore) {
    return refuse('The lowest score cannot be above the highest.');
  }

  return {
    ok: true,
    board: { boardId, name, sortOrder, scoreFormat, keep, minimumScore, maximumScore, reset, kind },
  };
}

/**
 * The ID an entry names, unchecked.
 * @param entry - The entry as written.
 * @returns The ID, or `null` when it has none.
 */
function boardIdOf(entry: unknown): string | null {
  return isRecord(entry) && typeof entry.boardId === 'string' ? entry.boardId : null;
}

/**
 * One of a setting's choices.
 * @param value - The field as written.
 * @param choices - The allowed values, the default first.
 * @returns The choice, the default for a missing field, or `null` for anything else.
 */
function choiceOf<Choice extends string>(value: unknown, choices: readonly Choice[]): Choice | null {
  return value === undefined ? choices[0] : (choices.find((choice) => choice === value) ?? null);
}

/**
 * Why a setting's value is refused.
 * @param field - The setting.
 * @param choices - The allowed values.
 * @returns The sentence.
 */
function choiceText(field: string, choices: readonly string[]): string {
  return `${field} is one of ${choices.join(', ')}.`;
}

/**
 * A score limit.
 * @param value - The field as written.
 * @returns The limit, `null` for a missing or `null` field, or `undefined` for anything that is not a number.
 */
function scoreLimitOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }

  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Whether a value is a JSON object (not a list, not `null`).
 * @param value - The value.
 * @returns True for an object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
