/**
 * Migration 0034 against a real Postgres (SPEC §4.8).
 *
 * The fill runs once, on live data, and cannot be repeated with the right answer later: a game it misses loses
 * its link. So this runs every earlier migration, shares a project the old way, and only then applies 0034.
 * The rules a client must not get around (no writes, no reading somebody else's game) are checked as the role a
 * browser has.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SHARED_PROJECT = '33333333-3333-4333-8333-333333333333';
const MIGRATION = '0034_published_games.sql';

/** The parts of Supabase the migrations lean on. `auth.uid()` reads a setting, so a test can be one user. */
const SUPABASE_PRELUDE = `
  create schema if not exists auth;
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('test.user_id', true), '')::uuid $$;
  create role anon;
  create role authenticated;
  create role service_role;
`;

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_PRELUDE);

  const folder = path.join(process.cwd(), 'supabase', 'migrations');
  const migrations = (await fs.readdir(folder)).filter((name) => name.endsWith('.sql')).sort();

  for (const name of migrations.filter((migration) => migration < MIGRATION)) {
    await db.exec(await fs.readFile(path.join(folder, name), 'utf8'));
  }

  await db.exec(`
    insert into auth.users (id, email) values ('${OWNER}', 'owner@example.com'), ('${OTHER}', 'other@example.com');
    insert into public.projects
      (id, user_id, name, template_id, share_id, share_title, share_description, share_slug, shared_at,
       solo_launch, gallery_status)
    values
      ('${SHARED_PROJECT}', '${OWNER}', 'Kart project', 'racing', 'sharedgame12', 'Kart Racer', 'Fast', 'kart-racer',
       '2026-07-14T00:00:00Z', true, 'approved'),
      (gen_random_uuid(), '${OWNER}', 'Only a name', 'racing', 'untitledgame', ' ', null, null,
       '2026-07-15T00:00:00Z', false, 'none'),
      (gen_random_uuid(), '${OWNER}', 'Taken down', 'racing', 'unsharedgame', 'Gone', null, null, null, false, 'none'),
      (gen_random_uuid(), '${OTHER}', 'Never shared', 'racing', null, null, null, null, null, false, 'none');
    insert into public.play_reports (share_id, project_id, reason) values ('sharedgame12', '${SHARED_PROJECT}', 'spam');
  `);

  await db.exec(await fs.readFile(path.join(folder, MIGRATION), 'utf8'));
}, 60_000);

afterAll(async () => {
  await db.close();
});

/** Run as a signed-in browser, then give the connection its full rights back. */
async function asUser<T>(userId: string, work: () => Promise<T>): Promise<T> {
  await db.exec(`set test.user_id = '${userId}'; set role authenticated;`);

  try {
    return await work();
  } finally {
    await db.exec(`reset role; reset test.user_id;`);
  }
}

describe('the fill from shared projects', () => {
  it('an existing shared project keeps its id, title, slug, gallery status and solo flag', async () => {
    const { rows } = await db.query(`select * from public.published_games where share_id = 'sharedgame12'`);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      share_id: 'sharedgame12',
      user_id: OWNER,
      title: 'Kart Racer',
      description: 'Fast',
      slug: 'kart-racer',
      solo_launch: true,
      gallery_status: 'approved',
      published_at: new Date('2026-07-14T00:00:00Z'),
      repository_url: null,
      removed_at: null,
    });
  });

  it('a shared project without a public title uses its name, and one taken offline gets no record', async () => {
    const { rows } = await db.query<{ share_id: string; title: string }>(
      `select share_id, title from public.published_games order by share_id`,
    );

    expect(rows).toEqual([
      { share_id: 'sharedgame12', title: 'Kart Racer' },
      { share_id: 'untitledgame', title: 'Only a name' },
    ]);
  });
});

describe('a game outlives its project', () => {
  it('deleting the project keeps the game and its report', async () => {
    await db.exec(`delete from public.projects where id = '${SHARED_PROJECT}'`);

    const games = await db.query(`select 1 from public.published_games where share_id = 'sharedgame12'`);
    const reports = await db.query(`select project_id from public.play_reports where share_id = 'sharedgame12'`);

    expect(games.rows).toHaveLength(1);
    expect(reports.rows).toEqual([{ project_id: null }]);
  });

  it('a report names a game, never a project', async () => {
    await db.exec(`insert into public.play_reports (share_id) values ('untitledgame')`);

    await expect(db.exec(`insert into public.play_reports (share_id) values ('nosuchgame')`)).rejects.toThrow(
      /play_reports_share_id_fkey/,
    );
  });
});

describe('what a browser may do with the table', () => {
  beforeAll(async () => {
    // Supabase grants the tables to its roles and leaves the decision to the row rules.
    await db.exec(
      `grant usage on schema public, auth to authenticated; grant all on public.published_games to authenticated;`,
    );
  });

  it('reads its own games and nobody else’s', async () => {
    const count = async () => (await db.query(`select 1 from public.published_games`)).rows.length;

    expect(await asUser(OWNER, count)).toBe(2);
    expect(await asUser(OTHER, count)).toBe(0);
  });

  it('writes nothing: no approving itself, no new game, no delete', async () => {
    const approve = await asUser(OWNER, () =>
      db.query(`update public.published_games set gallery_status = 'approved' returning share_id`),
    );
    const remove = await asUser(OWNER, () => db.query(`delete from public.published_games returning share_id`));

    expect(approve.rows).toEqual([]);
    expect(remove.rows).toEqual([]);
    await expect(
      asUser(OWNER, () =>
        db.query(`insert into public.published_games (share_id, user_id, title) values ('x', '${OWNER}', 'x')`),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

it('deleting the account deletes its games and their reports', async () => {
  await db.exec(`delete from auth.users where id = '${OWNER}'`);

  expect((await db.query(`select 1 from public.published_games`)).rows).toEqual([]);
  expect((await db.query(`select 1 from public.play_reports`)).rows).toEqual([]);
});
