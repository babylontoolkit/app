/**
 * What the sidebar lists (SPEC §4.5.6): the chats of the projects in the projects folder, and nothing else.
 * No server list and no browser cache is merged in, so a chat that shows up here is a file the user has.
 */
import type { LibraryItem } from '~/lib/local-project/project-library';

/** A chat without a title still lists, or it would be a conversation the user cannot find. */
export const UNTITLED_CHAT = 'Untitled chat';

/** One sidebar row. */
export interface SidebarChat {
  /** Unique in the list. A chat id alone is not: a copied project folder keeps the ids of its chats. */
  key: string;
  chatId: string;
  projectId: string;
  folderName: string;
  projectName: string;
  title: string;

  /** ISO date of the last activity, which the list is ordered by. */
  updatedAt: string;
}

/**
 * The chats of every project that is (or may still turn out to be) this account's, newest first. Chats in a
 * folder that has to be claimed first are left out, because they cannot be opened yet.
 */
export function chatsOfProjects(items: readonly LibraryItem[]): SidebarChat[] {
  return items
    .flatMap((item) => {
      if (item.kind !== 'project') {
        return [];
      }

      const { folderName, entry } = item;
      const { projectId, name } = entry.data;

      return entry.chats.map(
        (chat): SidebarChat => ({
          key: `${projectId}/${chat.id}`,
          chatId: chat.id,
          projectId,
          folderName,
          projectName: name || folderName,
          title: chat.title?.trim() || UNTITLED_CHAT,
          updatedAt: chat.updatedAt,
        }),
      );
    })
    .sort(byNewestFirst);
}

/** The chats whose title or project contains the words typed into the search field. */
export function searchChats(chats: readonly SidebarChat[], query: string): SidebarChat[] {
  const wanted = query.trim().toLowerCase();

  return chats.filter((chat) => `${chat.title}\n${chat.projectName}`.toLowerCase().includes(wanted));
}

/** The key breaks a tie: two chats saved in the same millisecond must not swap places between renders. */
function byNewestFirst(a: SidebarChat, b: SidebarChat): number {
  return b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key);
}
