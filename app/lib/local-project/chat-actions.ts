/**
 * What the sidebar does to one chat in a project folder: rename, delete, export (SPEC §4.5.6).
 *
 * The folder is checked by its marker before each of them, because a row on screen may be older than a folder
 * the user has moved or replaced since.
 */
import { ApiError, deleteChat as deleteChatOnServer } from '~/lib/persistence/projects';
import type { ProjectFolder } from './fsa-store';
import { forgetChatInBrowser } from './forget-project';
import { openLocalFolderByName } from './index';
import { deleteChat, readChat, renameChat } from './project-chats';
import type { LocalChat } from './project-format';

/** The longest chat title, the same as the server's. */
export const MAX_CHAT_TITLE_LENGTH = 100;

/** Which chat, in which folder. A `SidebarChat` is one. */
export interface ChatAddress {
  folderName: string;
  projectId: string;
  chatId: string;
}

async function requireChatFolder({ folderName, projectId }: ChatAddress): Promise<ProjectFolder> {
  const folder = await openLocalFolderByName(folderName);
  const marker = await folder?.readMarker();

  if (!folder || marker?.projectId !== projectId) {
    throw new Error(`The folder "${folderName}" is not where it was. Open the dashboard to see your projects.`);
  }

  return folder;
}

/**
 * Give a chat a new title.
 * @throws With a sentence for the user.
 */
export async function renameProjectChat(address: ChatAddress, title: string): Promise<void> {
  const renamed = await renameChat(await requireChatFolder(address), address.chatId, title);

  if (!renamed) {
    throw new Error('This chat is not in its project folder any more.');
  }
}

/**
 * Read a whole chat.
 * @throws With a sentence for the user.
 */
export async function readProjectChat(address: ChatAddress): Promise<LocalChat> {
  const chat = await readChat(await requireChatFolder(address), address.chatId);

  if (!chat) {
    throw new Error('This chat is not in its project folder any more.');
  }

  return chat;
}

/**
 * Delete a chat. The server goes first: it settles what the chat has cost, and when it refuses the file stays.
 * @throws With a sentence for the user.
 */
export async function deleteProjectChat(address: ChatAddress): Promise<void> {
  const { projectId, chatId } = address;
  const folder = await requireChatFolder(address);

  try {
    await deleteChatOnServer(projectId, chatId);
  } catch (error) {
    // Unknown to the server: never answered by the AI, or deleted there before.
    if (!(error instanceof ApiError && error.statusCode === 404)) {
      throw error;
    }
  }

  await deleteChat(folder, chatId);
  await forgetChatInBrowser(chatId);
}
