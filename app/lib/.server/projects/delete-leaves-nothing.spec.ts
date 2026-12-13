/**
 * Deleting a project leaves nothing of it on the server (SPEC §4.5.4d, §4.8, §5).
 *
 * The project id is the only handle on what is stored for it, and it goes with the row, so anything left behind
 * is unreachable as well as undeleted. This asserts the property rather than the calls: after a delete, storage
 * holds nothing belonging to that project, including what an older version of the app had stored there.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsObjectStore } from '~/lib/.server/storage/store';
import { setObjectStore } from '~/lib/.server/storage';
import { FsChatIndex, setChatIndex } from './chat-index';
import { FsProjectStore, getProjectStore, setProjectStore } from './store';
import { getPublishedGameStore, setPublishedGameStore } from '~/lib/.server/share/published-games';
import type { Project } from './types';

const USER = { id: 'user-1', email: 'a@example.com', emailVerified: true } as const;

vi.mock('~/lib/.server/supabase/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireVerifiedUser: async () => USER,
  requireUser: async () => USER,
}));

/**
 * The sandbox reaper is mocked, not driven: `~/lib/.server/sandbox/service` imports `@codesandbox/sdk`
 * at module scope, so an unmocked route import drags the vendor SDK (and its API-key requirement) into
 * a test about object storage. What matters here is the CALL — that the VM is reaped, exactly once,
 * with the id the row carried, before the row that names it is gone.
 */
const deleteSandbox = vi.fn<(sandboxId: string, context?: unknown) => Promise<void>>();

vi.mock('~/lib/.server/sandbox/service', () => ({
  deleteSandbox: (...args: [string, unknown?]) => deleteSandbox(...args),
}));

/** The monitor is stubbed so the best-effort failure path can be asserted as REPORTED, not swallowed. */
const captureException = vi.fn();

vi.mock('~/lib/.server/monitoring', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMonitor: () => ({
    captureException,
    captureMessage: vi.fn(),
    alert: vi.fn(),
    track: vi.fn(),
  }),
}));

let tmp: string;
let objects: FsObjectStore;
let chats: FsChatIndex;
let projects: FsProjectStore;
let mine: Project;
let theirs: Project;

beforeEach(async () => {
  deleteSandbox.mockReset();
  deleteSandbox.mockResolvedValue(undefined);
  captureException.mockReset();

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'project-delete-'));
  objects = new FsObjectStore(path.join(tmp, 'objects'));
  projects = new FsProjectStore(path.join(tmp, 'projects'));

  setObjectStore(objects);

  // Every store, or this writes into the developer's real `.data/`.
  chats = new FsChatIndex(path.join(tmp, 'index'));
  setChatIndex(chats);
  setProjectStore(projects);

  mine = await projects.create({ userId: USER.id, templateId: 'racing' });
  theirs = await projects.create({ userId: 'someone-else', templateId: 'racing' });
});

afterEach(async () => {
  setObjectStore(undefined);
  setChatIndex(undefined);
  setProjectStore(undefined);
  await fs.rm(tmp, { recursive: true, force: true });
});

const deleteProject = async (projectId: string) => {
  const { action } = await import('~/routes/api.projects.$projectId');

  return action({
    request: new Request('https://app.example.com/api/projects/p', { method: 'DELETE' }),
    params: { projectId },
    context: {},
  } as never);
};

/** Rows with no AI session: what a session costs a delete is `delete-settle.spec.ts`'s business. */
const giveItChats = async (projectId: string, count = 2) => {
  for (let i = 0; i < count; i++) {
    const claim = { id: crypto.randomUUID(), projectId, sessionId: 'sesn_done' };

    await chats.claimManagedSession({ ...claim, now: '2026-01-01T00:00:00.000Z' });
    await chats.releaseManagedSession(claim);
  }
};

/** Everything an older version of the app stored for a project. */
const oldCopiesOf = (projectId: string) => [
  `messages/${projectId}.json`,
  `messages/${projectId}/${crypto.randomUUID()}.json`,
  `messages/${projectId}/${crypto.randomUUID()}.json`,
  `seeds/${projectId}.json`,
  `working/${projectId}.json`,
];

const storeAll = async (keys: string[]) => {
  for (const key of keys) {
    await objects.put(key, new TextEncoder().encode('{"content":"the user\u2019s game"}'));
  }
};

describe('deleting a project leaves nothing behind', () => {
  it('forgets every chat, not merely the first', async () => {
    await giveItChats(mine.id, 5);
    expect(await chats.listByProject(mine.id)).toHaveLength(5);

    await deleteProject(mine.id);

    expect(await chats.listByProject(mine.id)).toEqual([]);
  });

  it('deletes the conversations and the copies an older version stored', async () => {
    await storeAll(oldCopiesOf(mine.id));
    expect(await objects.list('')).toHaveLength(5);

    await deleteProject(mine.id);

    expect(await objects.list('')).toEqual([]);
  });

  /*
   * The VM (migration 0013, plan T4). Same orphan rule as the bytes above, with money attached: the
   * sandbox id lives ONLY on this row, so a delete that skips the reap leaves a machine billing by the
   * second that nothing in the product can name. The legacy per-user registry already produced a fleet
   * of exactly these (`scripts/sweep-legacy-sandboxes.mjs`); this is what stops the delete path from
   * making more.
   */
  it('deletes the project’s sandbox when the row carries one', async () => {
    await projects.update(mine.id, { sandboxId: 'sbx_mine' });

    await deleteProject(mine.id);

    expect(deleteSandbox).toHaveBeenCalledTimes(1);
    expect(deleteSandbox.mock.calls[0][0]).toBe('sbx_mine');
  });

  /**
   * The common case — a WebContainer or local build, where no VM was ever created. A provider call on
   * a project with no sandbox is not merely wasted: `deleteSandbox` requires the API key, so on a build
   * with none configured it would THROW on every delete.
   */
  it('never calls the provider when there is no sandbox', async () => {
    await deleteProject(mine.id);

    expect(deleteSandbox).not.toHaveBeenCalled();
  });

  /**
   * 🔴 Ordering, not tidiness: the row is the only thing that names the VM. Reap after the row is gone
   * and a failure in `store.delete` — or a crash between the two — strands a billing machine with
   * nothing left that can address it, which is the exact failure this whole file is about. Asserted by
   * READING the store from inside the provider call rather than by call order, because "the row still
   * exists at that moment" is the property; the sequence of two statements is only how it is achieved.
   */
  it('reaps the sandbox BEFORE deleting the row that names it', async () => {
    await projects.update(mine.id, { sandboxId: 'sbx_mine' });

    let rowAtReapTime: Project | null = null;

    deleteSandbox.mockImplementation(async () => {
      rowAtReapTime = await projects.get(mine.id);
    });

    await deleteProject(mine.id);

    expect(rowAtReapTime).not.toBeNull();
    expect(await projects.get(mine.id)).toBeNull();
  });

  /**
   * Best-effort, per `deleteSandbox`'s own contract: a provider outage must not make a project
   * undeletable — the user pressed Delete, and refusing would hold their project hostage to a vendor.
   * But best-effort is not silent: an orphan VM is a bill nobody sees, so the failure is REPORTED.
   */
  it('still deletes the project when the provider fails, and reports the failure', async () => {
    await projects.update(mine.id, { sandboxId: 'sbx_mine' });
    deleteSandbox.mockRejectedValue(new Error('provider is down'));

    const response = await deleteProject(mine.id);

    expect(response.status).toBe(200);
    expect(await projects.get(mine.id)).toBeNull();
    expect(captureException).toHaveBeenCalledTimes(1);
    expect((captureException.mock.calls[0][0] as Error).message).toBe('provider is down');
    expect(captureException.mock.calls[0][1]).toMatchObject({
      tags: { projectId: mine.id, sandboxId: 'sbx_mine' },
    });
  });

  it('deletes the project row', async () => {
    await deleteProject(mine.id);

    expect(await projects.get(mine.id)).toBeNull();
  });

  /**
   * The property, not the call list. A field added to a project later — another object at another
   * derived key — should fail here rather than quietly leak, so this asserts on ALL storage rather
   * than on the two things that happen to exist today.
   */
  it('leaves NOTHING in storage under that project id', async () => {
    await giveItChats(mine.id);
    await storeAll([...oldCopiesOf(mine.id), `media/tasks/${mine.id}/one.json`]);

    await deleteProject(mine.id);

    const everything = await objects.list('');

    expect(everything.filter((o) => o.key.includes(mine.id))).toEqual([]);
  });

  // The record of a paid render sits outside every other prefix, and its prompt is the user's own text.
  it('deletes the records of its renders, and nobody else’s', async () => {
    const render = {
      userId: USER.id,
      kind: 'image',
      model: 'm',
      prompt: 'a red kart',
      status: 'completed',
      costCredits: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
    } as const;

    await objects.put(`media/tasks/${mine.id}/one.json`, new TextEncoder().encode(JSON.stringify(render)));
    await objects.put(`media/tasks/${theirs.id}/two.json`, new TextEncoder().encode(JSON.stringify(render)));

    await deleteProject(mine.id);

    expect((await objects.list('media/tasks/')).map(({ key }) => key)).toEqual([`media/tasks/${theirs.id}/two.json`]);
  });

  it('reports success', async () => {
    const response = await deleteProject(mine.id);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});

describe('a delete cannot reach across projects', () => {
  /** The walls come first: someone else's id is indistinguishable from a nonexistent one (§4.5.3). */
  it('404s for someone else’s project and touches nothing', async () => {
    await giveItChats(theirs.id);
    await storeAll(oldCopiesOf(theirs.id));

    expect((await deleteProject(theirs.id)).status).toBe(404);

    expect(await projects.get(theirs.id)).not.toBeNull();
    expect(await chats.listByProject(theirs.id)).toHaveLength(2);
    expect(await objects.list('')).toHaveLength(5);
  });

  it('404s for an id that does not exist, identically', async () => {
    expect((await deleteProject('prj_does_not_exist')).status).toBe(404);
  });

  it('leaves other projects’ bytes alone', async () => {
    const theirKeys = oldCopiesOf(theirs.id);

    await giveItChats(mine.id);
    await giveItChats(theirs.id);
    await storeAll([...oldCopiesOf(mine.id), ...theirKeys]);

    await deleteProject(mine.id);

    expect(await chats.listByProject(theirs.id)).toHaveLength(2);
    expect((await objects.list('')).map(({ key }) => key).sort()).toEqual(theirKeys.sort());
  });
});

/**
 * Games published by an older version get their record from the project files, the first time the records are
 * read. Deleting or changing such a project before that would lose the only place that names the game.
 */
describe('the game of an old shared project', () => {
  it.each(['delete', 'update'] as const)('keeps its link when the first thing that happens is: %s', async (change) => {
    const data = path.join(tmp, 'data');
    const shared = {
      id: 'prj_old',
      userId: USER.id,
      name: 'Kart',
      templateId: 'racing',
      shareId: 'share1234',
      sharedAt: '2026-01-02T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    await fs.mkdir(path.join(data, 'projects'), { recursive: true });
    await fs.writeFile(path.join(data, 'projects', 'prj_old.json'), JSON.stringify(shared));

    vi.stubEnv('PLATFORM_DATA_DIR', data);
    vi.stubEnv('SUPABASE_URL', '');
    setProjectStore(undefined);
    setPublishedGameStore(undefined);

    try {
      const store = getProjectStore();

      await (change === 'delete' ? store.delete('prj_old') : store.update('prj_old', { sandboxId: 'csb_1' }));

      setPublishedGameStore(undefined);
      expect(await getPublishedGameStore().get('share1234')).toMatchObject({ title: 'Kart', userId: USER.id });
    } finally {
      setPublishedGameStore(undefined);
      vi.unstubAllEnvs();
    }
  });
});

describe('deleting a project that has nothing stored', () => {
  /** The common case — a project deleted before it ever generated. The reaper must not throw. */
  it('succeeds when there is no chat and no old copy', async () => {
    expect((await deleteProject(mine.id)).status).toBe(200);
    expect(await projects.get(mine.id)).toBeNull();
  });
});
