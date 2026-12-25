/**
 * An App Builder on the developer's own computer stores the backend's pass itself, and only ever extends it.
 */
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendRequest } from './backend-request';
import { openKitDatabase } from './kit-database.testing';
import { deliverLocalPass } from './local-pass';
import { decideOwnerAccess, type OwnerAccess } from './owner-access';

const PROJECT_REF = 'abcdefghijklmnopqrst';
const DATABASE_TIMEOUT_MS = 60_000;
const SECONDS_PER_DAY = 86_400;
const WEEK: OwnerAccess = { state: 'active', validForSeconds: 7 * SECONDS_PER_DAY };

const getBackend = vi.hoisted(() => vi.fn());

vi.mock('./owner-access', () => ({ decideOwnerAccess: vi.fn() }));
vi.mock('./backends', () => ({ getGameBackendStore: () => ({ get: getBackend }) }));

let database: PGlite;

/** Runs the SQL the way the Management API does: the rows of the last statement. */
const runSql = vi.fn(async (_projectRef: string, sql: string) => {
  const results = await database.exec(sql);

  return (results.at(-1)?.rows ?? []) as Record<string, unknown>[];
});

/** A guarded request of an App Builder at this address. */
function requestAt(appUrl: string): BackendRequest {
  return { appUrl, project: { id: 'project-1' }, api: { runSql } } as unknown as BackendRequest;
}

/** Sets how many days the stored pass still lasts; negative is offline. */
async function storePassLasting(days: number): Promise<void> {
  await database.exec(`update codewrx_private.pass set state = 'active', notice_ends_at = null,
    valid_until = now() + interval '${days} days' where id = 1`);
}

/** The stored pass: its state and the whole days it still lasts. */
async function readStoredPass(): Promise<{ state: string; days: number }> {
  const { rows } = await database.query<{ state: string; days: number }>(
    `select state, round(extract(epoch from valid_until - now()) / ${SECONDS_PER_DAY})::int as days
       from codewrx_private.pass where id = 1`,
  );

  return rows[0];
}

/** Why a player may not play, as the game asks it. */
async function readPlayRefusal(): Promise<string | null> {
  const { rows } = await database.query<{ reason: string | null }>(
    `select codewrx.can_play('kart') ->> 'reason' as reason`,
  );

  return rows[0].reason;
}

describe('the pass of a backend set up from this computer', () => {
  beforeAll(async () => {
    database = await openKitDatabase();
    await database.exec(`insert into codewrx_private.games (game_id, name) values ('kart', 'Kart')`);
  }, DATABASE_TIMEOUT_MS);

  afterAll(() => database.close());

  beforeEach(async () => {
    runSql.mockClear();
    getBackend.mockReset().mockResolvedValue({ projectRef: PROJECT_REF, userId: 'owner-1' });
    vi.mocked(decideOwnerAccess).mockReset().mockResolvedValue(WEEK);
    await storePassLasting(-1);
  });

  it('brings an offline backend online for the owner of the backend', async () => {
    expect(await readPlayRefusal()).toBe('backend_offline');

    await deliverLocalPass(requestAt('http://localhost:7773'), PROJECT_REF, undefined);

    expect(await readPlayRefusal()).toBeNull();
    expect(await readStoredPass()).toEqual({ state: 'active', days: 7 });
    expect(vi.mocked(decideOwnerAccess).mock.calls[0][0]).toBe('owner-1');
  });

  it('leaves the pass to the backend when the App Builder has a public address', async () => {
    await deliverLocalPass(requestAt('https://codewrx.ai'), PROJECT_REF, undefined);

    expect(runSql).not.toHaveBeenCalled();
  });

  it('extends a pass that is running out', async () => {
    await storePassLasting(2);
    await deliverLocalPass(requestAt('http://localhost:7773'), PROJECT_REF, undefined);

    expect((await readStoredPass()).days).toBe(7);
  });

  it('never shortens a pass', async () => {
    const noticeEndsAt = new Date(Date.now() + 2 * SECONDS_PER_DAY * 1000).toISOString();

    await storePassLasting(5);
    vi.mocked(decideOwnerAccess).mockResolvedValue({
      state: 'notice',
      validForSeconds: 2 * SECONDS_PER_DAY,
      noticeEndsAt,
    });
    await deliverLocalPass(requestAt('http://localhost:7773'), PROJECT_REF, undefined);

    expect(await readStoredPass()).toEqual({ state: 'active', days: 5 });
  });

  it('stores a notice with its end', async () => {
    const noticeEndsAt = new Date(Date.now() + 3 * SECONDS_PER_DAY * 1000).toISOString();

    vi.mocked(decideOwnerAccess).mockResolvedValue({
      state: 'notice',
      validForSeconds: 3 * SECONDS_PER_DAY,
      noticeEndsAt,
    });
    await deliverLocalPass(requestAt('http://localhost:7773'), PROJECT_REF, undefined);

    expect(await readStoredPass()).toEqual({ state: 'notice', days: 3 });
  });

  it.each(['refused', 'retry'] as const)('changes nothing when the plan answer is %s', async (state) => {
    vi.mocked(decideOwnerAccess).mockResolvedValue({ state });
    await deliverLocalPass(requestAt('http://localhost:7773'), PROJECT_REF, undefined);

    expect(runSql).not.toHaveBeenCalled();
  });

  it('never throws, so the panel still opens', async () => {
    runSql.mockRejectedValueOnce(new Error('Supabase is down'));

    await expect(deliverLocalPass(requestAt('http://localhost:7773'), PROJECT_REF, undefined)).resolves.toBeUndefined();
  });
});
