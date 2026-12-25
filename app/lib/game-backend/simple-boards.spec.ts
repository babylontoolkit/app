/**
 * The game's default leaderboards, listed in its settings file (SIMPLE_LEADERBOARD.md).
 *
 * What is pinned: the list survives every read and write of the settings file (a parser that drops it would erase
 * a developer's boards the next time the game key is stamped); every refusal names its entry and never blocks the
 * valid ones; and the plan never deletes, never changes the rules of a board with scores, and archives only the
 * empty, unlisted automatic board, before anything is made, so five listed boards fit.
 */
import { describe, expect, it } from 'vitest';
import { EMPTY_BACKEND_SETTINGS, formatProjectBackendSettings, parseProjectBackendSettings } from './project-settings';
import {
  AUTOMATIC_BOARD_ID,
  checkSimpleBoards,
  planSimpleBoardSync,
  simpleBoardSettingOf,
  type ExistingSimpleBoard,
  type SimpleBoard,
} from './simple-boards';
import { stampedSettings } from './player-services-stamp';

/** A checked board with the defaults. */
function board(boardId: string, overrides: Partial<SimpleBoard> = {}): SimpleBoard {
  return {
    boardId,
    name: boardId,
    sortOrder: 'high',
    scoreFormat: 'number',
    keep: 'best',
    minimumScore: null,
    maximumScore: null,
    ...overrides,
  };
}

/** A board the game has. */
function existing(boardId: string, overrides: Partial<ExistingSimpleBoard> = {}): ExistingSimpleBoard {
  return { ...board(boardId), visibility: 'shown', entries: 0, ...overrides };
}

/** The automatic board of a new game: shown, empty. */
const freshAutomaticBoard = existing(AUTOMATIC_BOARD_ID, { name: 'High scores' });

describe('the settings file keeps defaultLeaderboards', () => {
  it('reads the list as written, invalid entries included', () => {
    const list = [{ boardId: 'arcade', name: 'Arcade' }, { boardId: 'Bad ID' }, 'nonsense'];
    const settings = parseProjectBackendSettings(JSON.stringify({ version: 1, defaultLeaderboards: list }));

    expect(settings.defaultLeaderboards).toEqual(list);
  });

  it('reads a file without the field as null, and writes it back without one', () => {
    const text = formatProjectBackendSettings({ ...EMPTY_BACKEND_SETTINGS, services: [] });

    expect(parseProjectBackendSettings(text).defaultLeaderboards).toBeNull();
    expect(text).not.toContain('defaultLeaderboards');
  });

  it('round-trips a list, and writes it after every other field', () => {
    const list = [{ boardId: 'arcade', name: 'Arcade', sortOrder: 'low' }];
    const text = formatProjectBackendSettings({ ...EMPTY_BACKEND_SETTINGS, services: [], defaultLeaderboards: list });

    expect(parseProjectBackendSettings(text).defaultLeaderboards).toEqual(list);
    expect(Object.keys(JSON.parse(text))).toEqual([
      'enabled',
      'version',
      'gameId',
      'supabaseRef',
      'supabaseUrl',
      'publishableKey',
      'gameServerUrl',
      'services',
      'kitVersion',
      'playerServices',
      'defaultLeaderboards',
    ]);
  });

  it('keeps the list when the game key is stamped', () => {
    const list = [{ boardId: 'arcade', name: 'Arcade' }];
    const stamped = stampedSettings(
      { ...EMPTY_BACKEND_SETTINGS, services: [], defaultLeaderboards: list },
      {
        isConfigured: true,
        gameKey: 'cwx-aaaaaaaaaaaaaaaaaaaa',
        url: 'https://codewrx.ai',
        title: '',
        fixedReturnAddresses: [],
        returnAddresses: [],
        access: 'open',
      },
    );

    expect(stamped?.defaultLeaderboards).toEqual(list);
  });
});

describe('checkSimpleBoards', () => {
  it('fills in the defaults: high, number, best, no limits', () => {
    expect(checkSimpleBoards([{ boardId: 'arcade', name: ' Arcade ' }])).toEqual({
      boards: [board('arcade', { name: 'Arcade' })],
      problems: [],
    });
  });

  it('refuses more than five entries whole', () => {
    const list = ['a', 'b', 'c', 'd', 'e', 'f'].map((boardId) => ({ boardId, name: boardId }));
    const checked = checkSimpleBoards(list);

    expect(checked.boards).toEqual([]);
    expect(checked.problems).toEqual([expect.objectContaining({ boardId: null, reason: 'too_many_boards' })]);
  });

  it('refuses each bad entry by name and keeps the good ones', () => {
    const first = checkSimpleBoards([
      { boardId: 'good', name: 'Good' },
      { boardId: 'Bad ID', name: 'Bad' },
      { boardId: 'no-name', name: '  ' },
      { boardId: 'ranked', name: 'Ranked', kind: 'competitive' },
      { boardId: 'good', name: 'Again' },
    ]);
    const second = checkSimpleBoards([
      { boardId: 'weekly', name: 'Weekly', reset: 'weekly' },
      { boardId: 'limits', name: 'Limits', minimumScore: 10, maximumScore: 5 },
      { boardId: 'order', name: 'Order', sortOrder: 'sideways' },
      { boardId: 'coins', name: 'Coins', keep: 'total' },
      { boardId: 'fine', name: 'Fine' },
    ]);

    expect(first.boards.map((listed) => listed.boardId)).toEqual(['good']);
    expect(second.boards.map((listed) => listed.boardId)).toEqual(['fine']);
    expect([...first.problems, ...second.problems].map((problem) => [problem.boardId, problem.reason])).toEqual([
      ['Bad ID', 'board_invalid'],
      ['no-name', 'board_invalid'],
      ['ranked', 'competitive_board'],
      ['good', 'board_invalid'],
      ['weekly', 'board_invalid'],
      ['limits', 'board_invalid'],
      ['order', 'board_invalid'],
      ['coins', 'board_invalid'],
    ]);
    expect(second.problems.at(-1)?.message).toContain('stores only its top 10 scores');
  });

  it('accepts casual and never written out', () => {
    expect(checkSimpleBoards([{ boardId: 'a', name: 'A', kind: 'casual', reset: 'never' }]).problems).toEqual([]);
  });

  it('refuses an ID a custom board uses', () => {
    const checked = checkSimpleBoards([{ boardId: 'fastest-lap', name: 'Fastest lap' }], ['fastest-lap']);

    expect(checked.boards).toEqual([]);
    expect(checked.problems).toEqual([expect.objectContaining({ boardId: 'fastest-lap', reason: 'board_id_taken' })]);
  });
});

describe('planSimpleBoardSync', () => {
  it('does nothing for an empty list, not even archive the automatic board', () => {
    expect(planSimpleBoardSync([], [freshAutomaticBoard])).toEqual({ steps: [], results: [] });
  });

  it('archives the empty, unlisted automatic board first, then creates the list', () => {
    const plan = planSimpleBoardSync(
      ['a', 'b', 'c', 'd', 'e'].map((boardId) => board(boardId)),
      [freshAutomaticBoard],
    );

    expect(plan.steps[0]).toEqual({ kind: 'archive', boardId: AUTOMATIC_BOARD_ID });
    expect(plan.steps.slice(1).map((step) => step.kind)).toEqual(['create', 'create', 'create', 'create', 'create']);
  });

  it('keeps the automatic board when it is listed', () => {
    const plan = planSimpleBoardSync(
      [board(AUTOMATIC_BOARD_ID, { name: 'High scores' }), board('rush')],
      [freshAutomaticBoard],
    );

    expect(plan.steps).toEqual([{ kind: 'create', board: board('rush') }]);
    expect(plan.results).toEqual([{ boardId: AUTOMATIC_BOARD_ID, outcome: 'ready', message: null }]);
  });

  it('keeps the automatic board when it has scores', () => {
    const plan = planSimpleBoardSync([board('rush')], [{ ...freshAutomaticBoard, entries: 3 }]);

    expect(plan.steps).toEqual([{ kind: 'create', board: board('rush') }]);
  });

  it('changes the rules of a board without scores', () => {
    const listed = board('arcade', { sortOrder: 'low' });

    expect(planSimpleBoardSync([listed], [existing('arcade')]).steps).toEqual([{ kind: 'update', board: listed }]);
  });

  it('never changes the rules of a board with scores, and says so', () => {
    const plan = planSimpleBoardSync([board('arcade', { keep: 'latest' })], [existing('arcade', { entries: 1 })]);

    expect(plan.steps).toEqual([]);
    expect(plan.results).toEqual([expect.objectContaining({ boardId: 'arcade', outcome: 'rules_differ' })]);
  });

  it('renames a board with scores: a name is not a rule', () => {
    const listed = board('arcade', { name: 'Arcade mode' });

    expect(planSimpleBoardSync([listed], [existing('arcade', { entries: 9 })]).steps).toEqual([
      { kind: 'update', board: listed },
    ]);
  });

  it('shows an archived listed board again', () => {
    const plan = planSimpleBoardSync([board('arcade')], [existing('arcade', { visibility: 'archived' })]);

    expect(plan.steps).toEqual([{ kind: 'show', boardId: 'arcade' }]);
  });

  it('leaves a hidden listed board hidden, and an unlisted board alone', () => {
    const plan = planSimpleBoardSync(
      [board('arcade')],
      [existing('arcade', { visibility: 'hidden' }), existing('old-board'), { ...freshAutomaticBoard, entries: 1 }],
    );

    expect(plan.steps).toEqual([]);
    expect(plan.results).toEqual([{ boardId: 'arcade', outcome: 'ready', message: null }]);
  });
});

describe('simpleBoardSettingOf', () => {
  it('writes only what differs from the defaults', () => {
    expect(simpleBoardSettingOf(board('arcade', { name: 'Arcade' }))).toEqual({ boardId: 'arcade', name: 'Arcade' });
    expect(simpleBoardSettingOf(board('lap', { sortOrder: 'low', scoreFormat: 'time', minimumScore: 1000 }))).toEqual({
      boardId: 'lap',
      name: 'lap',
      sortOrder: 'low',
      scoreFormat: 'time',
      minimumScore: 1000,
    });
  });
});
