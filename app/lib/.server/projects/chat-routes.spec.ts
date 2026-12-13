/**
 * `DELETE /api/projects/:projectId/chats/:chatId` (SPEC §4.5.3, §4.5.6, §5).
 *
 * Both ids are values the CALLER chooses, so this pins both walls: the project goes through
 * `requireOwnedProject` (404, never 403 — a 403 confirms the id exists and is an enumeration oracle), and the
 * chat id must be one we could have minted. It also pins that the session is settled before the row goes.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeleteSettleReport } from '~/lib/.server/agent-managed/delete-settle';
import { FsObjectStore } from '~/lib/.server/storage/store';
import { setObjectStore } from '~/lib/.server/storage';
import { FsChatIndex, setChatIndex } from './chat-index';
import { FsProjectStore, setProjectStore } from './store';
import type { Project } from './types';

const USER = { id: 'user-1', email: 'a@example.com', emailVerified: true } as const;

vi.mock('~/lib/.server/supabase/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireUser: async () => USER,
}));

const settleBeforeDelete = vi.fn<(input: { projectId: string; chatIds?: string[] }) => Promise<DeleteSettleReport>>();

vi.mock('~/lib/.server/agent-managed/delete-settle', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  settleBeforeDelete: (input: { projectId: string; chatIds?: string[] }) => settleBeforeDelete(input),
}));

const SETTLED: DeleteSettleReport = {
  sessions: 1,
  settled: 1,
  credits: 3,
  orphaned: 0,
  legacyRows: 0,
  unconfirmed: 0,
};

const CHAT_A = '11111111-1111-4111-8111-111111111111';
const CHAT_B = '22222222-2222-4222-8222-222222222222';

let tmp: string;
let objects: FsObjectStore;
let index: FsChatIndex;
let mine: Project;
let theirs: Project;

beforeEach(async () => {
  settleBeforeDelete.mockReset();
  settleBeforeDelete.mockResolvedValue(SETTLED);

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-routes-'));
  objects = new FsObjectStore(path.join(tmp, 'objects'));
  index = new FsChatIndex(path.join(tmp, 'index'));

  const projects = new FsProjectStore(path.join(tmp, 'projects'));

  // Every store, or this writes into the developer's real `.data/`.
  setObjectStore(objects);
  setChatIndex(index);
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

const giveItAChat = (projectId: string, id: string) =>
  index.claimManagedSession({ id, projectId, sessionId: `sesn_${id.slice(0, 4)}`, now: '2026-01-01T00:00:00Z' });

const callRoute = async (projectId: string, chatId: string, method = 'DELETE') => {
  const { action } = await import('~/routes/api.projects.$projectId.chats.$chatId');

  return action({
    request: new Request('https://app.example.com/x', { method }),
    params: { projectId, chatId },
    context: {},
  } as never);
};

describe('deleting one chat', () => {
  it('forgets it and leaves its siblings alone', async () => {
    await giveItAChat(mine.id, CHAT_A);
    await giveItAChat(mine.id, CHAT_B);

    const response = await callRoute(mine.id, CHAT_A);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(await index.get(CHAT_A)).toBeNull();
    expect(await index.get(CHAT_B)).not.toBeNull();
  });

  it('settles that chat while its row still exists', async () => {
    await giveItAChat(mine.id, CHAT_A);

    let rowWhileSettling: unknown = null;

    settleBeforeDelete.mockImplementation(async () => {
      rowWhileSettling = await index.get(CHAT_A);
      return SETTLED;
    });

    await callRoute(mine.id, CHAT_A);

    expect(settleBeforeDelete).toHaveBeenCalledTimes(1);
    expect(settleBeforeDelete).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER.id, projectId: mine.id, chatIds: [CHAT_A] }),
    );
    expect(rowWhileSettling).toMatchObject({ managedSessionId: 'sesn_1111' });
  });

  it('keeps the row and asks for a retry when the cost could not be secured', async () => {
    await giveItAChat(mine.id, CHAT_A);
    settleBeforeDelete.mockResolvedValue({ ...SETTLED, unconfirmed: 1 });

    const response = await callRoute(mine.id, CHAT_A);

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ isRetryable: true });
    expect(await index.get(CHAT_A)).not.toBeNull();
  });

  it('removes the transcript an older version stored, and only that one', async () => {
    await giveItAChat(mine.id, CHAT_A);
    await objects.put(`messages/${mine.id}/${CHAT_A}.json`, new TextEncoder().encode('{}'));
    await objects.put(`messages/${mine.id}/${CHAT_B}.json`, new TextEncoder().encode('{}'));

    await callRoute(mine.id, CHAT_A);

    expect((await objects.list('messages/')).map(({ key }) => key)).toEqual([`messages/${mine.id}/${CHAT_B}.json`]);
  });

  it('404s for a chat the AI never answered, which has no row', async () => {
    expect((await callRoute(mine.id, CHAT_A)).status).toBe(404);
    expect(settleBeforeDelete).not.toHaveBeenCalled();
  });

  it('404s for a chat of another project, for someone else’s project and for one that does not exist', async () => {
    await giveItAChat(theirs.id, CHAT_A);

    expect((await callRoute(mine.id, CHAT_A)).status).toBe(404);
    expect((await callRoute(theirs.id, CHAT_A)).status).toBe(404);
    expect((await callRoute('prj_nope', CHAT_A)).status).toBe(404);
    expect(await index.get(CHAT_A)).not.toBeNull();
    expect(settleBeforeDelete).not.toHaveBeenCalled();
  });

  /** 🔴 The id is caller-supplied and becomes part of a storage key. Ownership is decided before it is read. */
  it('400s on an id that is not a chat id, but 404s first when the project is not theirs', async () => {
    for (const nasty of ['../../seeds/prj_other', '1', 'not-a-uuid']) {
      expect((await callRoute(mine.id, nasty)).status).toBe(400);
    }

    expect((await callRoute(theirs.id, '../escape')).status).toBe(404);
  });

  it('takes nothing but DELETE: a conversation cannot be written here', async () => {
    await giveItAChat(mine.id, CHAT_A);

    for (const method of ['PUT', 'POST', 'PATCH']) {
      expect((await callRoute(mine.id, CHAT_A, method)).status).toBe(405);
    }

    expect(await index.get(CHAT_A)).not.toBeNull();
  });
});
