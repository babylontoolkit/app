/** The sidebar's list: which chats of the folder it shows, in which order, and what the search finds. */
import { describe, expect, it } from 'vitest';
import type { LibraryItem } from '~/lib/local-project/project-library';
import type { LocalChatSummary } from '~/lib/local-project/project-format';
import { UNTITLED_CHAT, chatsOfProjects, searchChats } from './chat-list';

const FIRST_CHAT = '11111111-1111-4111-8111-111111111111';
const SECOND_CHAT = '22222222-2222-4222-8222-222222222222';

function chat(id: string, updatedAt: string, title?: string): LocalChatSummary {
  return { id, ...(title ? { title } : {}), createdAt: updatedAt, updatedAt, messageCount: 2 };
}

function project(folderName: string, name: string, chats: LocalChatSummary[], confirmed = true): LibraryItem {
  return {
    kind: 'project',
    folderName,
    confirmed,
    entry: {
      kind: 'project',
      folderName,
      data: {
        version: 1,
        projectId: `id-${folderName}`,
        name,
        templateId: 'starter',
        createdAt: '2026-07-01T10:00:00.000Z',
      },
      chats,
      modifiedAt: 0,
    },
  };
}

describe('chatsOfProjects', () => {
  it('lists the chats of every project together, newest first', () => {
    const chats = chatsOfProjects([
      project('kart', 'Kart', [chat(FIRST_CHAT, '2026-07-16T10:00:00.000Z', 'add a boost pad')]),
      project('chess', 'Chess', [chat(SECOND_CHAT, '2026-07-17T10:00:00.000Z', 'animate the pieces')]),
    ]);

    expect(chats.map(({ title, projectName }) => [title, projectName])).toEqual([
      ['animate the pieces', 'Chess'],
      ['add a boost pad', 'Kart'],
    ]);
    expect(chats[0]).toMatchObject({ chatId: SECOND_CHAT, projectId: 'id-chess', folderName: 'chess' });
  });

  it('shows a chat and a project that have no name instead of dropping them', () => {
    const [only] = chatsOfProjects([project('kart', '', [chat(FIRST_CHAT, '2026-07-16T10:00:00.000Z')])]);

    expect(only).toMatchObject({ title: UNTITLED_CHAT, projectName: 'kart' });
  });

  it('keeps the chats of a project the server has not answered about yet', () => {
    const items = [project('kart', 'Kart', [chat(FIRST_CHAT, '2026-07-16T10:00:00.000Z')], false)];

    expect(chatsOfProjects(items)).toHaveLength(1);
  });

  it('lists nothing of a folder that cannot be opened yet', () => {
    const items: LibraryItem[] = [
      { kind: 'claimable', folderName: 'theirs', name: 'Theirs', reason: 'other-account' },
      { kind: 'unreadable', folderName: 'broken', message: 'unreadable' },
    ];

    expect(chatsOfProjects(items)).toEqual([]);
  });

  it('gives the same chat in two copies of a folder two rows, in an order that does not change', () => {
    const sameChat = chat(FIRST_CHAT, '2026-07-16T10:00:00.000Z', 'add a boost pad');
    const items = [project('kart', 'Kart', [sameChat]), project('kart-2', 'Kart 2', [sameChat])];
    const keys = chatsOfProjects(items).map(({ key }) => key);

    expect(new Set(keys).size).toBe(2);
    expect(chatsOfProjects([...items].reverse()).map(({ key }) => key)).toEqual(keys);
  });
});

describe('searchChats', () => {
  const chats = chatsOfProjects([
    project('kart', 'Kart Racer', [chat(FIRST_CHAT, '2026-07-16T10:00:00.000Z', 'add a boost pad')]),
    project('chess', 'Chess', [chat(SECOND_CHAT, '2026-07-17T10:00:00.000Z', 'animate the pieces')]),
  ]);

  it('finds a chat by its title and by its project, whatever the case', () => {
    expect(searchChats(chats, ' BOOST ').map(({ chatId }) => chatId)).toEqual([FIRST_CHAT]);
    expect(searchChats(chats, 'chess').map(({ chatId }) => chatId)).toEqual([SECOND_CHAT]);
  });

  it('shows everything for an empty search and nothing for one that matches nothing', () => {
    expect(searchChats(chats, '  ')).toHaveLength(2);
    expect(searchChats(chats, 'racing line')).toEqual([]);
  });
});
