/**
 * Kit version 10 has no per-game score keys: a new backend never gets them, an installed one loses them without losing
 * a board or a score, and the score relay takes nothing but a game server's codewrx pass (SPEC §4.15).
 */
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
/* eslint-disable no-restricted-imports -- the kit lives outside `app/`, where `~/` does not reach */
import type { FunctionEnvironment } from '../../../../game-backend-kit/functions/codewrx/environment';
import { relayScore } from '../../../../game-backend-kit/functions/codewrx/scores';
/* eslint-enable no-restricted-imports */
import { openKitDatabase } from './kit-database.testing';
import { KIT_SQL_FILES } from './kit-manifest';

const DATABASE_TIMEOUT_MS = 60_000;

/** What kit version 9 had installed. */
const VERSION_9_SCORE_KEYS = `
  create table codewrx_private.score_keys (
    game_id text primary key references codewrx_private.games on delete cascade,
    key_hash text not null,
    created_at timestamptz not null default now()
  );
  create function codewrx_private.score_key_create(game_id text) returns jsonb language sql as $$ select '{}'::jsonb $$;
  create function codewrx_private.score_key_matches(game_id text, key_hash text) returns boolean language sql as
    $$ select true $$;
  insert into codewrx_private.score_keys (game_id, key_hash) values ('kart', 'hash');
`;

/** Counts what is left of the score keys in the database. */
async function countScoreKeyParts(database: PGlite): Promise<number> {
  const { rows } = await database.query<{ parts: number }>(`
    select (select count(*) from pg_class where relname like 'score_key%')::int
         + (select count(*) from pg_proc where proname like 'score_key%')::int as parts`);

  return rows[0].parts;
}

/** The value of a one-value query. */
async function valueOf(database: PGlite, sql: string): Promise<unknown> {
  const { rows } = await database.query<{ value: unknown }>(`select ${sql} as value`);

  return rows[0].value;
}

describe('the kit database without score keys', () => {
  let database: PGlite;

  beforeAll(async () => {
    database = await openKitDatabase();
    await database.exec(`
      insert into codewrx_private.games (game_id, name) values ('kart', 'Kart');
      update codewrx_private.pass set valid_until = now() + interval '1 day' where id = 1;
      select codewrx_private.board_save('kart', '{"boardId":"ranked","name":"Ranked","sortOrder":"high",
        "scoreFormat":"number","keep":"best","minimumScore":null,"maximumScore":null,"reset":"never",
        "kind":"competitive"}'::jsonb);
      select codewrx_private.record_confirmed_score('kart', 'ranked', '111111111111111111', 4200, null, 'match-1', now());
    `);
  }, DATABASE_TIMEOUT_MS);

  afterAll(() => database.close());

  it('installs none on a new backend', async () => {
    expect(await countScoreKeyParts(database)).toBe(0);
    expect(await valueOf(database, `codewrx_private.board_list('kart')`)).not.toHaveProperty('scoreKeyCreatedAt');
  });

  it('removes them from an installed backend and keeps its boards and scores', async () => {
    await database.exec(VERSION_9_SCORE_KEYS);
    expect(await countScoreKeyParts(database)).toBeGreaterThan(0);

    for (const file of KIT_SQL_FILES.filter((kitFile) => !kitFile.supabaseOnly)) {
      await database.exec(file.sql);
    }

    expect(await countScoreKeyParts(database)).toBe(0);
    expect(await valueOf(database, `codewrx_private.board_list('kart')`)).toMatchObject({
      boards: [{ boardId: 'ranked', entries: 1 }],
    });
  });

  it('still deletes a game’s data', async () => {
    const report = await valueOf(database, `codewrx_private.delete_game_data('kart')`);

    expect(report).toMatchObject({ boards: 1, scores: 1 });
    expect(report).not.toHaveProperty('score_keys');
  });
});

describe('the score relay', () => {
  it('refuses a score key before it reads or writes anything', async () => {
    const fetchFunction = vi.fn();
    const request = new Request('https://ref.supabase.co/functions/v1/codewrx/scores/relay', {
      method: 'POST',
      headers: { 'x-codewrx-score-key': 'an-old-key' },
      body: '{}',
    });
    const answer = await relayScore(request, { fetchFunction } as unknown as FunctionEnvironment);

    expect(answer.status).toBe(401);
    expect(fetchFunction).not.toHaveBeenCalled();
  });
});
