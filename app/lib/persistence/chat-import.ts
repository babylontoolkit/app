/**
 * Conversations brought into the project that is open: from an exported JSON file, or forked from one of its
 * own chats (SPEC §4.5.4d). Both become new chats in the project's folder, next to the ones it has.
 */
import type { Message } from 'ai';
import { addChatsToProject, type ChatToAdd } from './chat-folder';
import { createChatFromMessages, getMessages, type IChatMetadata } from './db';
import { mintServerChatId } from './projects';
import { projectId } from './useChatHistory';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('chat-import');

/** Shown when a chat file is chosen and there is no project for it to go into. */
export const NO_PROJECT_FOR_IMPORT_MESSAGE =
  'Open a project first. A chat is kept in the folder of its project, so it needs one to go into.';

const DEFAULT_TITLE = 'Imported chat';
const CHAT_ROLES: readonly unknown[] = ['user', 'assistant', 'system'];

/**
 * One message as it goes into the project. Annotations are left out: they say what a reply did to the project
 * it came from, and this one would count them as its own finished build steps.
 */
function readMessage(value: unknown): Message {
  const { id, role, content, createdAt } = (value ?? {}) as Record<string, unknown>;

  if (!CHAT_ROLES.includes(role) || typeof content !== 'string') {
    throw new Error('A message in this file has no author or no text.');
  }

  return {
    id: typeof id === 'string' && id ? id : crypto.randomUUID(),
    role: role as Message['role'],
    content,
    ...(isDate(createdAt) ? { createdAt: new Date(createdAt) } : {}),
  };
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function readChat(value: unknown): ChatToAdd {
  const { description, messages, timestamp } = (value ?? {}) as Record<string, unknown>;

  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('A chat in this file has no messages.');
  }

  return {
    title: typeof description === 'string' && description ? description : DEFAULT_TITLE,
    createdAt: isDate(timestamp) ? new Date(timestamp).toISOString() : new Date().toISOString(),
    messages: messages.map(readMessage),
  };
}

/**
 * The chats in an exported file: one chat ("Export chat") or many ("Export all chats").
 * @throws With a sentence for the user when the file is neither. Nothing is read halfway.
 */
export function readChatFile(text: string): ChatToAdd[] {
  let file: { chats?: unknown; messages?: unknown } | null;

  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('This file is not JSON.');
  }

  if (Array.isArray(file?.chats) && file.chats.length > 0) {
    return file.chats.map(readChat);
  }

  if (Array.isArray(file?.messages)) {
    return [readChat(file)];
  }

  throw new Error('This file holds no chats.');
}

/**
 * Add the chats of an exported file to the open project.
 * @returns How many were added.
 * @throws With a sentence for the user: no project is open, the folder is closed, or the file is not usable.
 */
export async function importChatFile(text: string): Promise<number> {
  const openProjectId = projectId.get();

  if (!openProjectId) {
    throw new Error(NO_PROJECT_FOR_IMPORT_MESSAGE);
  }

  return (await addChatsToProject(openProjectId, readChatFile(text))).length;
}

/**
 * Start a new chat from an existing one, up to and including one of its messages.
 * @param chatId - The browser's id of the open chat.
 * @returns The address of the new chat: `/chat/<address>`.
 */
export async function forkChat(db: IDBDatabase, chatId: string, messageId: string): Promise<string> {
  const chat = await getMessages(db, chatId);
  const messageIndex = chat?.messages.findIndex(({ id }) => id === messageId) ?? -1;

  if (messageIndex === -1) {
    throw new Error('That message is not in this chat any more.');
  }

  const title = chat.description ? `${chat.description} (fork)` : 'Forked chat';
  const messages = chat.messages.slice(0, messageIndex + 1);
  const project = chat.metadata?.projectId;

  // Only a chat that belongs to no project lives in this browser alone.
  if (!project) {
    return createChatFromMessages(db, title, messages);
  }

  const [forkedChatId] = await addChatsToProject(project, [{ title, createdAt: new Date().toISOString(), messages }]);

  return forkedChatId;
}

/**
 * Keep the conversation an import starts with: in its project's folder, and in this browser.
 *
 * The chat gets its id here, once, because the import ends in a page load. Left to that page, each save that runs
 * while the project opens would name the chat itself, and one import would leave several copies of it.
 * @returns The address of the chat: `/chat/<address>`.
 */
export async function storeImportedChat(
  db: IDBDatabase,
  title: string,
  messages: Message[],
  metadata?: IChatMetadata,
): Promise<string> {
  if (!metadata?.projectId) {
    return createChatFromMessages(db, title, messages, metadata);
  }

  const serverChatId = await writeImportedChat(metadata.projectId, {
    title,
    createdAt: new Date().toISOString(),
    messages,
  });

  return createChatFromMessages(db, title, messages, { ...metadata, serverChatId });
}

/** The id the chat has from now on. A folder that refuses it does not undo the import: the open chat tries again. */
async function writeImportedChat(projectId: string, chat: ChatToAdd): Promise<string> {
  try {
    const [serverChatId] = await addChatsToProject(projectId, [chat]);

    return serverChatId;
  } catch (error) {
    logger.error('Could not write the conversation of the import to its project folder', error);

    return mintServerChatId();
  }
}
