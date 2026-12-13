/** Forking a chat: the new chat belongs to the same project, so it is written to that project's folder. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const seams = vi.hoisted(() => ({ getMessages: vi.fn(), createChatFromMessages: vi.fn(), addChatsToProject: vi.fn() }));

vi.mock('./db', () => ({ getMessages: seams.getMessages, createChatFromMessages: seams.createChatFromMessages }));
vi.mock('./chat-folder', () => ({ addChatsToProject: seams.addChatsToProject }));
vi.mock('./projects', () => ({ mintServerChatId: () => 'minted-id' }));
vi.mock('./useChatHistory', () => ({ projectId: { get: () => undefined } }));

import { forkChat, storeImportedChat } from './chat-import';

const DATABASE = {} as IDBDatabase;
const FORK_ID = '33333333-3333-4333-8333-333333333333';
const MESSAGES = [
  { id: 'u1', role: 'user', content: 'Add drifting' },
  { id: 'a1', role: 'assistant', content: 'Drifting is in.' },
  { id: 'u2', role: 'user', content: 'Now a boost pad' },
];

beforeEach(() => {
  vi.clearAllMocks();
  seams.addChatsToProject.mockResolvedValue([FORK_ID]);
  seams.createChatFromMessages.mockResolvedValue('5');
});

describe('forking a chat', () => {
  it('writes the messages up to the chosen one into the project, as a new chat', async () => {
    seams.getMessages.mockResolvedValue({
      description: 'Kart physics',
      messages: MESSAGES,
      metadata: { projectId: 'prj_1', serverChatId: 'the-original' },
    });

    expect(await forkChat(DATABASE, '1', 'a1')).toBe(FORK_ID);
    expect(seams.addChatsToProject).toHaveBeenCalledWith('prj_1', [
      { title: 'Kart physics (fork)', createdAt: expect.any(String), messages: MESSAGES.slice(0, 2) },
    ]);
    expect(seams.createChatFromMessages).not.toHaveBeenCalled();
  });

  it('keeps a chat that has no project in this browser, where the original is', async () => {
    seams.getMessages.mockResolvedValue({ messages: MESSAGES });

    expect(await forkChat(DATABASE, '1', 'u1')).toBe('5');
    expect(seams.addChatsToProject).not.toHaveBeenCalled();
  });

  it('refuses a message that is no longer in the chat', async () => {
    seams.getMessages.mockResolvedValue({ messages: MESSAGES });

    await expect(forkChat(DATABASE, '1', 'gone')).rejects.toThrow('not in this chat any more');
  });
});

describe('the conversation an import starts with', () => {
  const importedChat = [expect.objectContaining({ title: 'kart', messages: MESSAGES })];

  it('is written to the project once, and this browser keeps it under the same id', async () => {
    await storeImportedChat(DATABASE, 'kart', MESSAGES as never, { projectId: 'prj_1', gitUrl: 'octocat/kart' });

    expect(seams.addChatsToProject.mock.calls).toEqual([['prj_1', importedChat]]);
    expect(seams.createChatFromMessages).toHaveBeenCalledWith(DATABASE, 'kart', MESSAGES, {
      projectId: 'prj_1',
      gitUrl: 'octocat/kart',
      serverChatId: FORK_ID,
    });
  });

  it('has its id even when the folder refuses it, so the page that opens it writes one file', async () => {
    seams.addChatsToProject.mockRejectedValue(new Error('the disk is full'));
    await storeImportedChat(DATABASE, 'kart', MESSAGES as never, { projectId: 'prj_1' });

    expect(seams.createChatFromMessages).toHaveBeenCalledWith(DATABASE, 'kart', MESSAGES, {
      projectId: 'prj_1',
      serverChatId: 'minted-id',
    });
  });
});
