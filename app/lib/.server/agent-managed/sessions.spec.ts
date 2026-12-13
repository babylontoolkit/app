/**
 * One Managed Agents session per chat (`sessions.ts`, managed-agents-engine plan T4).
 *
 * Every case runs against the REAL `FsChatIndex` in a throwaway directory — never the developer's
 * `.data/chats` (the index falls back to it) — and a "second device" is a second call with nothing
 * shared but the index, which is exactly what a second browser has.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsChatIndex, setChatIndex, SupabaseChatIndex } from '~/lib/.server/projects/chat-index';
import { NotFoundError } from '~/lib/.server/projects/ownership';
import { setObjectStore } from '~/lib/.server/storage';
import { FsObjectStore } from '~/lib/.server/storage/store';
import * as supabase from '~/lib/.server/supabase/client';
import {
  getManagedSessionId,
  getManagedSettledAt,
  getOrCreateManagedSession,
  ManagedSessionError,
  setManagedSettledAt,
} from './sessions';

const USER = 'user-a';
const PROJECT = randomUUID();
const OTHER_PROJECT = randomUUID();

let tmp: string;
let index: FsChatIndex;
let minted: number;

/** A `create` that mints a new fake session id per call and counts them. */
function creator() {
  return vi.fn(async () => `sesn_${++minted}`);
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'managed-sessions-'));
  index = new FsChatIndex(path.join(tmp, 'index'));
  setChatIndex(index);
  setObjectStore(new FsObjectStore(path.join(tmp, 'objects')));
  minted = 0;
});

afterEach(async () => {
  setChatIndex(undefined);
  setObjectStore(undefined);
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('getOrCreateManagedSession', () => {
  it("creates the session on the chat's first managed turn and records it on the chat row", async () => {
    const chatId = randomUUID();
    const create = creator();

    const ref = await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create });

    expect(ref).toEqual({ sessionId: 'sesn_1', created: true });
    expect(create).toHaveBeenCalledTimes(1);
    expect((await index.get(chatId))?.managedSessionId).toBe('sesn_1');
  });

  it('a second device opening the chat continues the SAME session and creates nothing', async () => {
    const chatId = randomUUID();
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    /* Device two: a fresh index instance over the same storage, no in-memory state shared. */
    setChatIndex(new FsChatIndex(path.join(tmp, 'index')));

    const create = creator();
    const ref = await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create });

    expect(ref).toEqual({ sessionId: 'sesn_1', created: false });
    expect(create).not.toHaveBeenCalled();
    expect(await getManagedSessionId(PROJECT, chatId)).toBe('sesn_1');
  });

  it("another project's chat id is refused as not found, and its session is never returned", async () => {
    const chatId = randomUUID();
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    const create = creator();
    const error = await getOrCreateManagedSession({
      userId: 'user-b',
      projectId: OTHER_PROJECT,
      chatId,
      create,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.statusCode).toBe(404);
    expect(error.message).toBe('Chat not found.');
    expect(create).not.toHaveBeenCalled();
    expect(await getManagedSessionId(OTHER_PROJECT, chatId)).toBeNull();

    /* CONTROL: the owner still gets it. */
    expect(await getManagedSessionId(PROJECT, chatId)).toBe('sesn_1');
  });

  it('a chat already indexed under another project (no session yet) is refused too', async () => {
    const chatId = randomUUID();
    const now = new Date().toISOString();
    await index.claimManagedSession({ id: chatId, projectId: OTHER_PROJECT, sessionId: 'sesn_old', now });
    await index.releaseManagedSession({ id: chatId, projectId: OTHER_PROJECT, sessionId: 'sesn_old' });

    const create = creator();
    const error = await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create }).catch((e) => e);

    expect(error).toBeInstanceOf(NotFoundError);
    expect(create).not.toHaveBeenCalled();
    expect((await index.get(chatId))?.projectId).toBe(OTHER_PROJECT);
  });

  it('the same answer for a non-existent and a malformed chat id — the error never teaches the format', async () => {
    const malformed = await getOrCreateManagedSession({
      userId: USER,
      projectId: PROJECT,
      chatId: '../../seeds/x',
      create: creator(),
    }).catch((e) => e);

    expect(malformed).toBeInstanceOf(NotFoundError);
    expect(malformed.message).toBe('Chat not found.');
  });

  it('a turn with no chat id cannot have a session — a descriptive 400, nothing created', async () => {
    const create = creator();
    const error = await getOrCreateManagedSession({
      userId: USER,
      projectId: PROJECT,
      chatId: undefined,
      create,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ManagedSessionError);
    expect(error.statusCode).toBe(400);
    expect(error.message).toMatch(/session per chat/);
    expect(create).not.toHaveBeenCalled();
  });

  it('two racing first turns: the FIRST recorded session wins, the loser is discarded, both continue the winner', async () => {
    const chatId = randomUUID();
    const discard = vi.fn(async () => undefined);

    /*
     * Hold both creates open until both requests have read "no session yet" — the real race. Without
     * the barrier the second call would simply read the first one's row.
     */
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (release = resolve));
    let waiting = 0;

    const create = vi.fn(async () => {
      const id = `sesn_${++minted}`;
      waiting += 1;

      if (waiting === 2) {
        release();
      }

      await barrier;

      return id;
    });

    const [a, b] = await Promise.all([
      getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create, discard }),
      getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create, discard }),
    ]);

    expect(create).toHaveBeenCalledTimes(2);
    expect(a.sessionId).toBe(b.sessionId);
    expect([a.created, b.created].sort()).toEqual([false, true]);

    const stored = (await index.get(chatId))?.managedSessionId;
    expect(stored).toBe(a.sessionId);

    const loser = stored === 'sesn_1' ? 'sesn_2' : 'sesn_1';
    expect(discard).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith(loser);
  });

  it('a failing discard never fails the turn', async () => {
    const chatId = randomUUID();
    await index.claimManagedSession({
      id: chatId,
      projectId: PROJECT,
      sessionId: 'sesn_winner',
      now: new Date().toISOString(),
    });

    /* Simulate the read-before-claim seeing nothing (the race), then a claim that loses. */
    const real = index.get.bind(index);
    let first = true;
    vi.spyOn(index, 'get').mockImplementation(async (id) => {
      if (first) {
        first = false;
        return null;
      }

      return real(id);
    });

    const ref = await getOrCreateManagedSession({
      userId: USER,
      projectId: PROJECT,
      chatId,
      create: async () => 'sesn_loser',
      discard: async () => {
        throw new Error('archive failed');
      },
    });

    expect(ref).toEqual({ sessionId: 'sesn_winner', created: false });
  });
});

/**
 * The billing sweep reads only chats that were active recently (`listWithManagedSession({updatedSince})`), and
 * nothing else writes the row once the conversation is a file on the user's computer. Without this a chat used
 * for longer than the window after its first turn would drop out of the sweep while it is still in use.
 */
describe('a later turn keeps the chat in the billing sweep', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /* A chat from before AI sessions, or one whose session was cleared: its row is old and holds no session. */
  it('the FIRST turn on an old chat without a session moves its last activity', async () => {
    const chatId = randomUUID();
    const longAgo = '2026-01-01T12:00:00.000Z';

    await index.claimManagedSession({ id: chatId, projectId: PROJECT, sessionId: 'sesn_gone', now: longAgo });
    await index.releaseManagedSession({ id: chatId, projectId: PROJECT, sessionId: 'sesn_gone' });
    expect(await index.get(chatId), 'CONTROL: an old row with no session').toEqual({
      id: chatId,
      projectId: PROJECT,
      createdAt: longAgo,
      updatedAt: longAgo,
    });

    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-20T12:00:00Z') });
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    const swept = await index.listWithManagedSession({ updatedSince: '2026-10-13T12:00:00Z' });
    expect(swept.map((row) => [row.id, row.managedSessionId])).toEqual([[chatId, 'sesn_1']]);
    expect((await index.get(chatId))?.createdAt).toBe(longAgo);
  });

  it('a claim that loses moves nothing', async () => {
    const claim = { id: randomUUID(), projectId: PROJECT };
    await index.claimManagedSession({ ...claim, sessionId: 'sesn_first', now: '2026-01-01T12:00:00Z' });

    const before = await index.get(claim.id);
    await index.claimManagedSession({ ...claim, sessionId: 'sesn_late', now: '2026-10-20T12:00:00Z' });

    expect(await index.get(claim.id)).toEqual(before);
  });

  it('the database claim writes the activity too, and only where no session is set', async () => {
    const sent: unknown[][] = [];

    /** Records every call of the query and answers it with "no row". */
    const query: Record<string, unknown> = { error: null, data: null };

    for (const method of ['from', 'upsert', 'update', 'select', 'eq', 'is', 'maybeSingle']) {
      query[method] = (...args: unknown[]) => {
        sent.push([method, ...args]);

        return query;
      };
    }

    vi.spyOn(supabase, 'createAdminClient').mockResolvedValue(
      query as unknown as Awaited<ReturnType<typeof supabase.createAdminClient>>,
    );

    const claim = { id: randomUUID(), projectId: PROJECT, sessionId: 'sesn_1', now: '2026-10-20T12:00:00Z' };
    await new SupabaseChatIndex().claimManagedSession(claim);

    const update = sent.findIndex(([method]) => method === 'update');
    expect(sent.slice(update, update + 4)).toEqual([
      ['update', { managed_session_id: 'sesn_1', updated_at: claim.now }],
      ['eq', 'id', claim.id],
      ['eq', 'project_id', PROJECT],
      ['is', 'managed_session_id', null],
    ]);
  });

  it('a turn on a chat that already has a session moves its last activity', async () => {
    const chatId = randomUUID();

    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    vi.setSystemTime(new Date('2026-10-20T12:00:00Z'));

    const lastWeek = { updatedSince: '2026-10-13T12:00:00Z' };
    expect(await index.listWithManagedSession(lastWeek), 'CONTROL: it had dropped out').toEqual([]);

    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    expect((await index.listWithManagedSession(lastWeek)).map((row) => row.id)).toEqual([chatId]);
    expect(await getManagedSessionId(PROJECT, chatId)).toBe('sesn_1');
    expect((await index.get(chatId))?.createdAt).toBe('2026-10-01T12:00:00.000Z');
  });

  it('a settlement alone does not, or the sweep would keep every chat in its own window for ever', async () => {
    const chatId = randomUUID();

    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    vi.setSystemTime(new Date('2026-10-20T12:00:00Z'));
    await setManagedSettledAt(PROJECT, chatId, '2026-10-01T12:00:00Z');

    expect((await index.get(chatId))?.updatedAt).toBe('2026-10-01T12:00:00.000Z');
  });

  it("never touches another project's chat, and a failed write never refuses the turn", async () => {
    const chatId = randomUUID();
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    const before = await index.get(chatId);

    await index.markActive({ id: chatId, projectId: OTHER_PROJECT, now: '2030-01-01T00:00:00Z' });
    await index.markActive({ id: randomUUID(), projectId: PROJECT, now: '2030-01-01T00:00:00Z' });
    expect(await index.get(chatId)).toEqual(before);

    vi.spyOn(index, 'markActive').mockRejectedValueOnce(new Error('the database is down'));

    expect(await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() })).toEqual({
      sessionId: 'sesn_1',
      created: false,
    });
  });
});

describe('a chat file written by an older version', () => {
  it('still loads with its session, and loses its title and its length on the next write', async () => {
    const chatId = randomUUID();
    const file = path.join(tmp, 'index', `${chatId}.json`);
    const stored = {
      id: chatId,
      projectId: PROJECT,
      title: 'My secret kart',
      messageCount: 4,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      managedSessionId: 'sesn_old',
      managedSettledAt: '2026-01-01T00:00:00Z',
    };

    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(stored));

    const { title: _title, messageCount: _messageCount, ...kept } = stored;

    expect(await index.get(chatId)).toEqual(kept);
    expect(await index.listByProject(PROJECT)).toEqual([kept]);

    await index.setManagedSettledAt({ id: chatId, projectId: PROJECT, settledAt: '2026-01-02T00:00:00Z' });

    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ ...kept, managedSettledAt: '2026-01-02T00:00:00Z' });
  });
});

describe('settlement cursor (T7)', () => {
  it('reads back what was written, only for the owning project', async () => {
    const chatId = randomUUID();
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    expect(await getManagedSettledAt(PROJECT, chatId)).toBeNull();

    await setManagedSettledAt(PROJECT, chatId, '2026-10-01T12:00:00.123Z');

    expect(await getManagedSettledAt(PROJECT, chatId)).toBe('2026-10-01T12:00:00.123Z');
    expect(await getManagedSettledAt(OTHER_PROJECT, chatId)).toBeNull();
    expect(await getManagedSessionId(PROJECT, chatId)).toBe('sesn_1');
  });

  it("refuses to write another project's cursor", async () => {
    const chatId = randomUUID();
    await getOrCreateManagedSession({ userId: USER, projectId: PROJECT, chatId, create: creator() });

    await expect(setManagedSettledAt(OTHER_PROJECT, chatId, '2026-10-01T12:00:00Z')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await getManagedSettledAt(PROJECT, chatId)).toBeNull();
  });
});
