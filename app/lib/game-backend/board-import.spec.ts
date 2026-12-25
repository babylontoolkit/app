/** The boards file of Import boards: what is read, what is refused, and that nothing misspelled slips through. */
import { describe, expect, it } from 'vitest';
import { MAXIMUM_IMPORTED_BOARDS, readBoardImport, type BoardImport } from './board-import';

/** Reads a file holding `content`, for a game that has the board `old` and the simple board `high-score`. */
const read = (content: unknown) => readBoardImport(JSON.stringify(content), ['old'], ['high-score']);

/** The boards of a readable file. */
function boardsOf(content: unknown): BoardImport {
  const check = read(content);

  if (!check.ok) {
    throw new Error(check.message);
  }

  return check.boards;
}

describe('readBoardImport', () => {
  it('fills in the defaults of the New board form, and keeps every setting written out', () => {
    const written = {
      boardId: 'fastest-lap',
      name: 'Fastest lap',
      sortOrder: 'low',
      scoreFormat: 'time',
      keep: 'latest',
      minimumScore: 1000,
      maximumScore: null,
      reset: 'weekly',
      kind: 'competitive',
    };

    expect(boardsOf([{ boardId: 'points', name: ' Points ' }, written]).newBoards).toEqual([
      {
        boardId: 'points',
        name: 'Points',
        sortOrder: 'high',
        scoreFormat: 'number',
        keep: 'best',
        minimumScore: null,
        maximumScore: null,
        reset: 'never',
        kind: 'casual',
      },
      written,
    ]);
  });

  it('reads a list, or an object with boards, with or without a byte order mark', () => {
    const board = { boardId: 'a', name: 'A' };

    expect(boardsOf({ boards: [board] })).toEqual(boardsOf([board]));
    expect(readBoardImport(`\uFEFF${JSON.stringify([board])}`, [], []).ok).toBe(true);
  });

  it('leaves boards the game has alone, and refuses a simple board’s ID and a repeated one', () => {
    const boards = boardsOf([
      { boardId: 'old', name: 'Old', sortOrder: 'low' },
      { boardId: 'high-score', name: 'High score' },
      { boardId: 'new', name: 'New' },
      { boardId: 'new', name: 'New again' },
    ]);

    expect(boards.existingBoardIds).toEqual(['old']);
    expect(boards.newBoards.map((board) => board.name)).toEqual(['New']);
    expect(boards.problems.map((problem) => [problem.position, problem.boardId])).toEqual([
      [2, 'high-score'],
      [4, 'new'],
    ]);
  });

  it.each([
    [{ boardId: 'a', name: 'A', sortorder: 'low' }, '"sortorder" is not a board setting'],
    [{ boardId: 'a', name: 'A', sortOrder: 'down' }, 'sortOrder is one of high, low.'],
    [{ boardId: 'a', name: 'A', scoreFormat: 'laps' }, 'scoreFormat is one of number, time.'],
    [{ boardId: 'a', name: 'A', keep: null }, 'keep is one of best, latest, total.'],
    [{ boardId: 'a', name: 'A', reset: 'yearly' }, 'reset is one of'],
    [{ boardId: 'a', name: 'A', kind: 'ranked' }, 'kind is one of casual, competitive.'],
    [{ boardId: 'a', name: 'A', minimumScore: '5' }, 'numbers, or null'],
    [{ boardId: 'a', name: 'A', minimumScore: 5, maximumScore: 1 }, 'cannot be above the highest'],
    [{ boardId: 'A Lap', name: 'A' }, 'A board ID is'],
    [{ name: 'A' }, 'A board ID is'],
    [{ boardId: 'a' }, 'a name of 1 to 100'],
    ['a', 'A board is an object'],
  ])('refuses %j and still takes the board beside it', (entry, message) => {
    const boards = boardsOf([entry, { boardId: 'good', name: 'Good' }]);

    expect(boards.newBoards.map((board) => board.boardId)).toEqual(['good']);
    expect(boards.problems).toEqual([expect.objectContaining({ message: expect.stringContaining(message) })]);
  });

  it('refuses a file that is no boards file, an empty one and one with too many boards', () => {
    const tooMany = Array.from({ length: MAXIMUM_IMPORTED_BOARDS + 1 }, (_, index) => ({
      boardId: `b-${index}`,
      name: 'B',
    }));

    expect(readBoardImport('| id | name |', [], [])).toMatchObject({ ok: false });
    expect(read({ leaderboards: [] })).toMatchObject({ ok: false });
    expect(read([])).toMatchObject({ ok: false, message: 'This file lists no boards.' });
    expect(read(tooMany)).toMatchObject({ ok: false, message: expect.stringContaining('lists 201 boards') });
  });
});
