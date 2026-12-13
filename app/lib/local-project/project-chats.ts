/**
 * The project's conversations, one file each in `.btk/chats/` (SPEC §4.5.4d).
 *
 * The chat FILES are the truth. `index.json` only saves opening every one of them to draw a list: an entry
 * counts only while its stamp matches its file, so a chat edited, copied in or deleted by hand is picked
 * up, and a lost or damaged index costs one slower listing.
 */
import {
  CHAT_INDEX_FILE,
  CHATS_DIR,
  chatFilePath,
  chatIdOfPath,
  damagedChatFilePath,
  formatChat,
  formatChatIndex,
  parseChat,
  parseChatIndex,
  ProjectDataError,
  summarizeChat,
  timeOf,
  type ChatIndex,
  type ChatIndexEntry,
  type LocalChat,
  type LocalChatSummary,
  type UnreadableChat,
} from './project-format';
import type { ProjectFolder } from './fsa-store';
import type { DiskFileStamp } from './types';
import { queueProjectWrite } from './write-queue';

/** Every chat of a project, newest first, and the ones whose file is damaged. */
export interface ChatListing {
  chats: LocalChatSummary[];
  unreadable: UnreadableChat[];
}

export interface SaveChatOptions {
  /** The user deliberately went back to an earlier message, so a shorter conversation is right. */
  rewind?: boolean;
}

export type SaveChatResult =
  | { status: 'saved'; summary: LocalChatSummary }

  /** Nothing was written: the file holds more messages than this save does. */
  | { status: 'refused'; reason: 'fewer-messages'; savedMessageCount: number; givenMessageCount: number };

type ChatOnDisk =
  | { status: 'missing' }
  | { status: 'readable'; entry: ChatIndexEntry }
  | { status: 'damaged'; message: string };

/* ------------------------------------------------------------------------------- the index */

function isSameStamp(left: DiskFileStamp, right: DiskFileStamp): boolean {
  return left.size === right.size && left.lastModified === right.lastModified;
}

async function readIndex(dataFolder: ProjectFolder): Promise<ChatIndex> {
  return parseChatIndex((await dataFolder.readText(CHAT_INDEX_FILE)) ?? '');
}

/**
 * Change the index. Best effort on purpose: the chat file is already safe by now, and a stale index puts
 * itself right on the next listing, so a failure here must not be reported as a chat that did not save.
 */
async function changeIndex(dataFolder: ProjectFolder, change: (index: ChatIndex) => void): Promise<void> {
  try {
    const index = await readIndex(dataFolder);
    change(index);
    await dataFolder.writeFile(CHAT_INDEX_FILE, formatChatIndex(index));
  } catch {
    // The stamps no longer match, so the next listing rebuilds the entry from the file.
  }
}

/** What the folder holds for one chat, from the index when its stamp still matches, else from the file. */
async function inspectChat(
  dataFolder: ProjectFolder,
  chatId: string,
  stamp: DiskFileStamp | undefined,
  cached: ChatIndexEntry | undefined,
): Promise<ChatOnDisk> {
  // Zero bytes is a chat file that was created and never written (a tab closed in between).
  if (!stamp || stamp.size === 0) {
    return { status: 'missing' };
  }

  if (cached && isSameStamp(cached, stamp)) {
    return { status: 'readable', entry: cached };
  }

  const file = await dataFolder.readStamped(chatFilePath(chatId));

  if (!file || file.stamp.size === 0) {
    return { status: 'missing' };
  }

  try {
    const chat = parseChat(new TextDecoder().decode(file.bytes), chatId);

    return { status: 'readable', entry: { ...file.stamp, summary: summarizeChat(chat) } };
  } catch (error) {
    if (error instanceof ProjectDataError) {
      return { status: 'damaged', message: error.message };
    }

    throw error;
  }
}

/* --------------------------------------------------------------------------------- reading */

/** One chat file's state, where a disk error counts as "this chat cannot be read", not as a failed list. */
async function inspectForListing(
  dataFolder: ProjectFolder,
  chatId: string,
  stamp: DiskFileStamp,
  cached: ChatIndexEntry | undefined,
): Promise<ChatOnDisk> {
  try {
    return await inspectChat(dataFolder, chatId, stamp, cached);
  } catch (error) {
    return { status: 'damaged', message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Every chat of the project. One damaged file is reported in `unreadable` and the others still list.
 * Puts a stale index right on the way; a folder with no chats is not written to at all.
 */
export async function listChats(folder: ProjectFolder): Promise<ChatListing> {
  const dataFolder = await folder.openDataFolder({ create: false });

  if (!dataFolder) {
    return { chats: [], unreadable: [] };
  }

  const [stamps, index] = await Promise.all([dataFolder.listFiles(CHATS_DIR), readIndex(dataFolder)]);
  const fresh: ChatIndex = {};
  const unreadable: UnreadableChat[] = [];

  await Promise.all(
    Object.entries(stamps).map(async ([dataPath, stamp]) => {
      const chatId = chatIdOfPath(dataPath);

      if (!chatId) {
        return;
      }

      const onDisk = await inspectForListing(dataFolder, chatId, stamp, index[chatId]);

      if (onDisk.status === 'readable') {
        fresh[chatId] = onDisk.entry;
      } else if (onDisk.status === 'damaged') {
        unreadable.push({ id: chatId, message: onDisk.message });
      }
    }),
  );

  await repairIndex(folder, dataFolder, index, fresh);

  return {
    chats: Object.values(fresh)
      .map((entry) => entry.summary)
      .sort((left, right) => timeOf(right.updatedAt) - timeOf(left.updatedAt) || left.id.localeCompare(right.id)),
    unreadable: unreadable.sort((left, right) => left.id.localeCompare(right.id)),
  };
}

/** Write back only the entries this listing found wrong, over whatever the index holds by then. */
async function repairIndex(
  folder: ProjectFolder,
  dataFolder: ProjectFolder,
  before: ChatIndex,
  fresh: ChatIndex,
): Promise<void> {
  const rebuilt = Object.entries(fresh).filter(([chatId, entry]) => before[chatId] !== entry);
  const gone = Object.keys(before).filter((chatId) => !(chatId in fresh));

  if (rebuilt.length === 0 && gone.length === 0) {
    return;
  }

  await queueProjectWrite(folder, () =>
    changeIndex(dataFolder, (index) => {
      Object.assign(index, Object.fromEntries(rebuilt));
      gone.forEach((chatId) => delete index[chatId]);
    }),
  );
}

/**
 * One conversation, whole.
 * @returns `undefined` when the project has no such chat.
 * @throws {ProjectDataError} When its file is damaged. Show it; never treat it as an empty chat.
 * @throws {ChatIdError} When the id may not name a file.
 */
export async function readChat(folder: ProjectFolder, chatId: string): Promise<LocalChat | undefined> {
  const path = chatFilePath(chatId);
  const dataFolder = await folder.openDataFolder({ create: false });
  const text = await dataFolder?.readText(path);

  return text ? parseChat(text, chatId) : undefined;
}

/* --------------------------------------------------------------------------------- writing */

/** Write the chat's file, then its index entry. Runs inside the queue. */
async function writeChatNow(dataFolder: ProjectFolder, chat: LocalChat, text: string): Promise<LocalChatSummary> {
  const summary = summarizeChat(chat);
  const stamp = await dataFolder.writeFile(chatFilePath(chat.id), text);

  await changeIndex(dataFolder, (index) => {
    index[chat.id] = { ...stamp, summary };
  });

  return summary;
}

/** Move a damaged chat file's bytes aside, so the save that replaces it loses nothing. */
async function keepDamagedCopy(dataFolder: ProjectFolder, chatId: string): Promise<void> {
  const bytes = await dataFolder.readFile(chatFilePath(chatId));

  if (bytes) {
    await dataFolder.writeFile(damagedChatFilePath(chatId), bytes);
  }
}

/**
 * Save a whole conversation. Saves of one project run in the order they were called, so the last call
 * wins even when an earlier one failed, and a file is replaced in one step: a reader sees the old chat or
 * the new one, never part of one.
 *
 * Refused when the file already holds MORE messages: that is a tab left open on an older copy, or a chat
 * that has not finished loading, and it would erase the rest. Pass `rewind` when the user really went back.
 * A save with no `title` keeps the saved one, so a rename made meanwhile is not undone.
 * @throws When the disk refuses the write (the caller shows it and tries again).
 * @throws {ChatIdError} When the id may not name a file.
 */
export async function saveChat(
  folder: ProjectFolder,
  chat: LocalChat,
  options: SaveChatOptions = {},
): Promise<SaveChatResult> {
  const path = chatFilePath(chat.id);

  // Taken NOW: the caller keeps appending to these messages while the save waits its turn.
  const text = formatChat(chat);
  const snapshot = parseChat(text, chat.id);

  return queueProjectWrite(folder, async (): Promise<SaveChatResult> => {
    const dataFolder = await folder.openDataFolder({ create: true });
    const index = await readIndex(dataFolder);
    const onDisk = await inspectChat(dataFolder, chat.id, await dataFolder.stat(path), index[chat.id]);
    const saved = onDisk.status === 'readable' ? onDisk.entry.summary : undefined;

    if (saved && !options.rewind && snapshot.messages.length < saved.messageCount) {
      return {
        status: 'refused',
        reason: 'fewer-messages',
        savedMessageCount: saved.messageCount,
        givenMessageCount: snapshot.messages.length,
      };
    }

    if (onDisk.status === 'damaged') {
      await keepDamagedCopy(dataFolder, chat.id);
    }

    if (snapshot.title === undefined && saved?.title !== undefined) {
      const titled: LocalChat = { ...snapshot, title: saved.title };

      return { status: 'saved', summary: await writeChatNow(dataFolder, titled, formatChat(titled)) };
    }

    return { status: 'saved', summary: await writeChatNow(dataFolder, snapshot, text) };
  });
}

/**
 * Give a chat a new title. Its date does not change: renaming is not activity.
 * @returns The new summary, or `undefined` when the project has no such chat.
 * @throws {ProjectDataError} When its file is damaged; it is left as it is.
 */
export async function renameChat(
  folder: ProjectFolder,
  chatId: string,
  title: string,
): Promise<LocalChatSummary | undefined> {
  return queueProjectWrite(folder, async () => {
    const chat = await readChat(folder, chatId);

    if (!chat) {
      return undefined;
    }

    const renamed: LocalChat = { ...chat, title };
    const dataFolder = await folder.openDataFolder({ create: true });

    return writeChatNow(dataFolder, renamed, formatChat(renamed));
  });
}

/**
 * Delete a chat's file. A chat that is already gone is not an error. Another tab still writing to this
 * chat will save it again: stop the chat before deleting it.
 * @throws {ChatIdError} When the id may not name a file.
 */
export async function deleteChat(folder: ProjectFolder, chatId: string): Promise<void> {
  const path = chatFilePath(chatId);

  await queueProjectWrite(folder, async () => {
    const dataFolder = await folder.openDataFolder({ create: false });

    if (!dataFolder) {
      return;
    }

    await dataFolder.remove(path);
    await dataFolder.remove(damagedChatFilePath(chatId));
    await changeIndex(dataFolder, (index) => {
      delete index[chatId];
    });
  });
}
