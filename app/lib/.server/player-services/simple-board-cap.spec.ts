/**
 * The platform's limit on simple leaderboards: each board holds its top 10, so CODEWRX stores at most 50 scores a game
 * (SPEC §4.15).
 *
 * The store enforces it, so this runs the kit's SQL and the Player Services overlay in a real Postgres (PGlite) and
 * posts through the overlay's own functions, as the app does. PGlite has one connection, so two posts at the same
 * moment cannot be played here; the lock that orders them is checked instead.
 */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- the operator script lives outside `app/`
import * as operatorScript from '../../../../scripts/player-services-store.mjs';
import { answerLeaderboardCall } from './boards';
import { readTopScores } from './store';
import { SUPABASE_PRELUDE } from '~/lib/.server/game-backend/kit-database.testing';
import { MAXIMUM_SIMPLE_BOARD_ENTRIES, MAXIMUM_SIMPLE_BOARDS } from '~/lib/game-backend/simple-boards';

vi.mock('./config', () => ({ readPlayerServicesConfig: () => ({}) }));
vi.mock('./owner-gate', () => ({ readGameAccess: async () => 'open' }));
vi.mock('./games', () => ({
  GAME_KEY_PATTERN: /^cwx-/,
  getPlayerServicesGameStore: () => ({ getByKey: async (gameKey: string) => ({ gameKey, ownerId: 'owner' }) }),
}));
vi.mock('./store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./store')>()),
  readTopScores: vi.fn(async () => ({ ok: true, data: [] })),
}));

const { checkStore, listStoreSqlFiles, MOST_BOARD_ENTRIES, SCORES_OVER_LIMIT_QUERY } = operatorScript;

const GAME = 'cwx-game';
const BOARD = 'arcade';

/** The store's SQL without the file that turns on Supabase's own extensions, which PGlite does not have. */
const sqlFiles = listStoreSqlFiles().filter((file) => file.name !== '000_extensions.sql');
const overlaySql = sqlFiles[sqlFiles.length - 1].sql;

let database: PGlite;

/** The first column of a query's first row. */
async function valueOf<Value>(sql: string, parameters: unknown[] = []): Promise<Value> {
  const { rows } = await database.query<{ value: Value }>(sql, parameters);

  return rows[0].value;
}

/** Posts a score as player `discordId` and answers their rank. */
async function post(discordId: number, score: number, boardId = BOARD): Promise<number | null> {
  const answer = await valueOf<{ rank: number | null }>(
    'select codewrx_private.platform_post_score($1, $2, $3, $4, null) as value',
    [GAME, String(discordId), boardId, score],
  );

  return answer.rank;
}

/** Saves a board and answers it. */
function saveBoard(board: Record<string, unknown>): Promise<unknown> {
  return valueOf('select codewrx_private.platform_save_board($1, $2::jsonb) as value', [GAME, JSON.stringify(board)]);
}

/** Every stored row of a board, whatever its state, as `[player, score]`, in the order the board ranks them. */
async function storedRows(boardId = BOARD, direction: 'asc' | 'desc' = 'desc'): Promise<[number, number][]> {
  const { rows } = await database.query<{ discord_id: string; score: string }>(
    `select discord_id, score from codewrx_private.scores where game_id = $1 and board_id = $2
      order by score ${direction}, achieved_at, id`,
    [GAME, boardId],
  );

  return rows.map((row) => [Number(row.discord_id), Number(row.score)]);
}

/** The operator's count, as `check` prints it. */
async function countOverLimit(): Promise<{ stored: number; over_limit: number }> {
  return (await database.query<{ stored: number; over_limit: number }>(SCORES_OVER_LIMIT_QUERY)).rows[0];
}

beforeAll(async () => {
  database = new PGlite();
  await database.exec(SUPABASE_PRELUDE);

  for (const file of sqlFiles) {
    await database.exec(file.sql);
  }

  for (let discordId = 1; discordId <= 14; discordId++) {
    await database.query('select codewrx_private.platform_record_player($1, $2, $2, null)', [
      String(discordId),
      `player${discordId}`,
    ]);
  }
}, 60_000);

afterAll(async () => {
  await database.close();
});

beforeEach(async () => {
  await database.query('select codewrx_private.platform_delete_game($1)', [GAME]);
  await database.query('select codewrx_private.platform_ensure_game($1, $1)', [GAME]);
  await saveBoard({ boardId: BOARD, name: 'Arcade' });
});

describe('the limit', () => {
  it('is one number everywhere: 10 scores a board, 5 boards, 50 a game', async () => {
    expect(MAXIMUM_SIMPLE_BOARD_ENTRIES * MAXIMUM_SIMPLE_BOARDS).toBe(50);
    expect(MOST_BOARD_ENTRIES).toBe(MAXIMUM_SIMPLE_BOARD_ENTRIES);
    expect(await valueOf('select codewrx_private.platform_most_board_entries() as value')).toBe(
      MAXIMUM_SIMPLE_BOARD_ENTRIES,
    );
    expect(
      [...overlaySql.matchAll(/most_simple_boards constant int := (\d+)/g)].map((match) => Number(match[1])),
    ).toEqual([MAXIMUM_SIMPLE_BOARDS, MAXIMUM_SIMPLE_BOARDS]);
  });

  it("is never in the kit's own files, so a developer's Game Backend has none", () => {
    for (const file of sqlFiles.slice(0, -1)) {
      expect(file.sql).not.toContain('platform_');
    }

    const manifest = readFileSync('app/lib/.server/game-backend/kit-manifest.ts', 'utf8');
    expect(manifest).not.toContain('100_player_services');
  });
});

describe('posting', () => {
  it('stores ten scores at most: a better one pushes the lowest out, a worse one is not stored', async () => {
    for (let discordId = 1; discordId <= 10; discordId++) {
      expect(await post(discordId, discordId * 100)).toBe(1);
    }

    expect(await post(11, 50)).toBeNull();
    expect(await storedRows()).toHaveLength(10);
    expect(await post(12, 550)).toBe(6);

    const rows = await storedRows();
    expect(rows).toHaveLength(10);
    expect(rows.map(([discordId]) => discordId)).toEqual([10, 9, 8, 7, 6, 12, 5, 4, 3, 2]);
  });

  it('keeps the lowest ten on a board where lower is better', async () => {
    await saveBoard({ boardId: 'laps', name: 'Laps', sortOrder: 'low', scoreFormat: 'time' });

    for (let discordId = 1; discordId <= 12; discordId++) {
      await post(discordId, discordId * 1000, 'laps');
    }

    expect((await storedRows('laps', 'asc')).map(([discordId]) => discordId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('gives an equal score to whoever was first', async () => {
    for (let discordId = 1; discordId <= 10; discordId++) {
      await post(discordId, 500);
    }

    expect(await post(11, 500)).toBeNull();
    expect((await storedRows()).map(([discordId]) => discordId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('keeps the rank of a player whose new score is worse than their stored best', async () => {
    await post(1, 900);
    await post(2, 800);

    expect(await post(1, 10)).toBe(1);
    expect(await storedRows()).toEqual([
      [1, 900],
      [2, 800],
    ]);
  });

  it('never lets a hidden player take a place on the board', async () => {
    await post(14, 9999);
    await database.query('select codewrx_private.player_hide($1, $2)', [GAME, '14']);

    for (let discordId = 1; discordId <= 10; discordId++) {
      await post(discordId, discordId);
    }

    expect((await storedRows()).map(([discordId]) => discordId)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });

  it('holds the board lock until its transaction ends, so two posts cannot both be the tenth', async () => {
    await database.transaction(async (transaction) => {
      const lockCount = async () =>
        (
          await transaction.query<{ held: number }>(
            `select count(*)::int as held from pg_locks where locktype = 'advisory' and granted
                and ((classid::bigint << 32) | objid::bigint) = hashtextextended('platform_board:${GAME}:${BOARD}', 0)`,
          )
        ).rows[0].held;

      expect(await lockCount()).toBe(0);
      await transaction.query(`select codewrx_private.platform_post_score('${GAME}', '1', '${BOARD}', 5, null)`);
      expect(await lockCount()).toBe(1);
    });
  });
});

describe('what else would leave rows behind', () => {
  it('refuses a running total', async () => {
    await expect(saveBoard({ boardId: 'coins', name: 'Coins', keep: 'total' })).rejects.toThrow('invalid_request');
  });

  it('deletes a removed score, and only through its own game', async () => {
    await post(1, 100);

    const scoreId = await valueOf<number>('select id as value from codewrx_private.scores where game_id = $1', [GAME]);
    const remove = (gameId: string) =>
      valueOf('select codewrx_private.platform_remove_score($1, $2, null) as value', [gameId, scoreId]);

    await expect(remove('cwx-other')).rejects.toThrow('score_missing');
    expect(await remove(GAME)).toEqual({ removed: true });
    expect(await storedRows()).toEqual([]);
  });

  it('empties an archived board, and hiding one keeps its scores', async () => {
    const setVisibility = (visibility: string) =>
      database.query('select codewrx_private.platform_set_board_visibility($1, $2, $3)', [GAME, BOARD, visibility]);

    await post(1, 100);
    await setVisibility('hidden');
    expect(await storedRows()).toHaveLength(1);
    await setVisibility('archived');
    expect(await storedRows()).toEqual([]);
    await setVisibility('shown');
    expect(await post(1, 70)).toBe(1);
  });
});

describe('a store from before the limit', () => {
  it('is counted by check first, then trimmed by setup, once', async () => {
    await saveBoard({ boardId: 'old', name: 'Old' });

    for (const boardId of [BOARD, 'old']) {
      await database.query(
        `insert into codewrx_private.scores (game_id, board_id, season, discord_id, display_name, score, confirmed, achieved_at)
         select $1, $2, 1, 'old-' || number, 'Player', number, false, now() from generate_series(1, 25) as number`,
        [GAME, boardId],
      );
    }

    await database.query(
      `update codewrx_private.scores set removed_at = now() where game_id = $1 and board_id = $2 and score = 25`,
      [GAME, BOARD],
    );
    await database.query(
      `update codewrx_private.boards set visibility = 'archived' where game_id = $1 and board_id = 'old'`,
      [GAME],
    );

    expect(await countOverLimit()).toEqual({ stored: 50, over_limit: 40 });

    await database.exec(overlaySql);

    const { rows } = await database.query<{ score: string }>(
      'select score from codewrx_private.scores order by score desc',
    );
    expect(rows.map((row) => Number(row.score))).toEqual([24, 23, 22, 21, 20, 19, 18, 17, 16, 15]);
    expect(await countOverLimit()).toEqual({ stored: 10, over_limit: 0 });
    expect(await valueOf('select codewrx_private.platform_store_version() as value')).toBe(3);
  });
});

describe("the operator's check", () => {
  it('prints how many scores are over the limit, and only reads', async () => {
    const answers = [[{ version: 3 }], [], [{ account_links: 0, open_schemas: 0 }], [{ stored: 64, over_limit: 14 }]];
    const queries: string[] = [];
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    vi.stubEnv('SUPABASE_ACCESS_TOKEN', 'token');
    vi.stubEnv('SUPABASE_URL', 'https://store.supabase.co');
    vi.stubGlobal('fetch', async (_address: string, init: RequestInit) => {
      queries.push((JSON.parse(String(init.body)) as { query: string }).query);

      return Response.json(answers.shift());
    });

    await checkStore();

    const lastLine = print.mock.lastCall?.[0];
    print.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    expect(lastLine).toBe('Leaderboard scores stored: 64; over the limit of 10 a board: 14');
    expect(queries.join(' ')).not.toMatch(/\b(delete|update|insert|truncate)\b/i);
  });
});

describe('reading', () => {
  /** Asks for a board's top scores as a game's page does. */
  const askTop = (limit?: number) =>
    answerLeaderboardCall(
      new Request('https://codewrx.test/api/players/leaderboards', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ call: 'top', gameKey: GAME, boardId: BOARD, limit }),
      }),
      {},
      0,
    );

  it('answers ten at most, and does not refuse a game that asks for more', async () => {
    for (const [asked, read] of [
      [undefined, 10],
      [3, 3],
      [100, 10],
    ]) {
      expect((await askTop(asked)).status).toBe(200);
      expect(vi.mocked(readTopScores).mock.lastCall?.[1].limit).toBe(read);
    }
  });
});
