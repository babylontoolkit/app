/**
 * The leaderboards route's `import` action against the kit's real SQL (PGlite): it makes the boards a game does not
 * have, leaves the others and their scores alone, and makes none when one cannot be made.
 */
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openKitDatabase } from './kit-database.testing';
import { MAXIMUM_IMPORTED_BOARDS } from '~/lib/game-backend/board-import';
import type { BoardForm } from '~/routes/api.projects.$projectId.backend.leaderboards';

const state = vi.hoisted(() => ({ runSql: vi.fn(), requireBackendRequest: vi.fn(), listSimpleBoardIds: vi.fn() }));

vi.mock('./backend-request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./backend-request')>()),
  requireBackendRequest: state.requireBackendRequest,
  requireBackendRef: () => 'ref',
  withAccessCookie: (response: Response) => response,
}));
vi.mock('~/lib/.server/player-services/boards', () => ({
  listSimpleBoardIds: state.listSimpleBoardIds,
  refuseSimpleBoardId: vi.fn(),
}));

const { action } = await import('~/routes/api.projects.$projectId.backend.leaderboards');

const GAME = 'kart';

let database: PGlite;

/** A board to send. */
function board(boardId: string, changes: Partial<BoardForm> = {}): BoardForm {
  return {
    boardId,
    name: boardId,
    sortOrder: 'high',
    scoreFormat: 'number',
    keep: 'best',
    minimumScore: null,
    maximumScore: null,
    reset: 'never',
    kind: 'casual',
    ...changes,
  };
}

/** Sends an import and answers its status and body. */
async function importBoards(boards: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await action({
    request: new Request('http://localhost/', {
      method: 'POST',
      body: JSON.stringify({ action: 'import', gameId: GAME, boards }),
    }),
    params: { projectId: 'p1' },
    context: {},
  } as unknown as Parameters<typeof action>[0]);

  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The boards of a game, by ID. */
async function storedBoards(gameId = GAME): Promise<Record<string, unknown>[]> {
  const { rows } = await database.query<Record<string, unknown>>(
    `select board_id, name, sort_order, score_format, keep, reset, kind, maximum_score::int as maximum_score
       from codewrx_private.boards where game_id = $1 order by board_id`,
    [gameId],
  );

  return rows;
}

beforeAll(async () => {
  database = await openKitDatabase();
  state.runSql.mockImplementation(async (_ref: string, sql: string) => (await database.query(sql)).rows);
  state.requireBackendRequest.mockResolvedValue({ project: { id: 'p1' }, api: { runSql: state.runSql } });
}, 60_000);

afterAll(async () => {
  await database.close();
});

beforeEach(async () => {
  state.listSimpleBoardIds.mockResolvedValue(['high-score']);
  state.requireBackendRequest.mockClear();
  await database.query('delete from codewrx_private.games');
  await database.query(`insert into codewrx_private.games (game_id, name) values ($1, 'Kart'), ('other', 'Other')`, [
    GAME,
  ]);
});

describe('importing boards', () => {
  it('makes a full list in one go, with every rule, in this game only', async () => {
    const boards = Array.from({ length: MAXIMUM_IMPORTED_BOARDS }, (_, index) =>
      board(`board-${index}`, { name: `Koopa's · board ${index}` }),
    );
    boards[7] = board('board-7', {
      name: "Bowser's lap",
      sortOrder: 'low',
      scoreFormat: 'time',
      keep: 'total',
      reset: 'manual',
      kind: 'competitive',
      maximumScore: 3600000,
    });

    const { status, body } = await importBoards(boards);

    expect(status).toBe(200);
    expect(body).toEqual({ created: boards.map((sent) => sent.boardId), skipped: [] });
    expect(await storedBoards()).toHaveLength(MAXIMUM_IMPORTED_BOARDS);
    expect((await storedBoards()).find((stored) => stored.board_id === 'board-7')).toEqual({
      board_id: 'board-7',
      name: "Bowser's lap",
      sort_order: 'low',
      score_format: 'time',
      keep: 'total',
      reset: 'manual',
      kind: 'competitive',
      maximum_score: 3600000,
    });
    expect(await storedBoards('other')).toEqual([]);
    expect(state.requireBackendRequest.mock.lastCall?.[1]).toBe('change');
  });

  it('leaves a board the game has as it is, so a file can be imported again', async () => {
    await importBoards([board('laps', { name: 'Laps' })]);

    const { body } = await importBoards([board('laps', { name: 'Changed', sortOrder: 'low' }), board('wins')]);

    expect(body).toEqual({ created: ['wins'], skipped: ['laps'] });
    expect(await storedBoards()).toEqual([
      expect.objectContaining({ board_id: 'laps', name: 'Laps', sort_order: 'high' }),
      expect.objectContaining({ board_id: 'wins' }),
    ]);
  });

  it.each([
    ['a bad rule', [board('good'), { ...board('bad'), kind: 'ranked' }], 'board_invalid', '"bad": Choose Casual'],
    ['a repeated ID', [board('twice'), board('twice')], 'board_invalid', '"twice" more than once'],
    ['a simple board’s ID', [board('good'), board('high-score')], 'board_id_taken', '"high-score"'],
    ['an empty list', [], 'board_invalid', 'Import 1 to 200'],
    ['no list', 'boards', 'board_invalid', 'Import 1 to 200'],
  ])('makes nothing for %s', async (_what, boards, reason, message) => {
    const { status, body } = await importBoards(boards);

    expect(status).toBe(400);
    expect(body).toMatchObject({ reason, message: expect.stringContaining(message) });
    expect(await storedBoards()).toEqual([]);
  });

  it('makes nothing when the database refuses one of the boards', async () => {
    await database.exec(
      `alter table codewrx_private.boards add constraint no_third_board check (board_id <> 'third') not valid`,
    );

    const { status } = await importBoards([board('first'), board('second'), board('third')]);

    await database.exec('alter table codewrx_private.boards drop constraint no_third_board');
    expect(status).toBeGreaterThanOrEqual(500);
    expect(await storedBoards()).toEqual([]);
  });
});
