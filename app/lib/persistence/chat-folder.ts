/**
 * The one place that loads and saves a conversation (SPEC §4.5.4d).
 *
 * A conversation is a file in its project's folder. This browser also keeps a copy, so a chat still opens
 * when the folder is closed, but the folder wins whenever the two differ. Our servers hold neither.
 *
 * Saving: `saveChatToFolder` may be called on every change of a reply. Each chat writes at most once every
 * two seconds and once more at the end, and keeps trying when the disk refuses.
 *
 * 🔴 A save carries its own project id, chat id and messages, taken when it was asked for. Nothing here
 * reads "the open chat" at write time, so a save that lands after the user moved to another chat still goes
 * into the chat it came from.
 */
import { atom } from 'nanostores';
import type { Message } from 'ai';
import {
  findLocalProjectFolder,
  FOLDER_NOT_OPEN_MESSAGE,
  listLocalProjects,
  localProjectState,
  projectFacts,
  type LocalProjectState,
} from '~/lib/local-project';
import type { ProjectFolder } from '~/lib/local-project/fsa-store';
import { listChats, readChat, saveChat } from '~/lib/local-project/project-chats';
import { refreshProjectLibrary } from '~/lib/local-project/project-library';
import { ProjectDataError, type LocalChat } from '~/lib/local-project/project-format';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('chat-folder');

/** The shortest time between two writes of one chat while a reply is arriving. */
export const CHAT_SAVE_INTERVAL_MS = 2_000;

/** How long to wait before trying a failed write again; the last value repeats. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

/** A project that is being created has no folder for a moment. After this many tries it is a failure. */
const TRIES_BEFORE_MISSING_FOLDER_IS_SHOWN = 4;

/** One conversation, exactly as it should be on disk. */
export interface ChatToSave {
  projectId: string;

  /** The server chat id: a UUID, and the name of the chat's file. */
  chatId: string;
  createdAt: string;

  /** Used until the chat's file has a title. After that, only a rename changes it. */
  title?: string;
  messages: Message[];
}

/** Where this tab's conversations stand on disk. */
export type ChatSaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved' }

  /** `retrying` is false when trying again cannot help, so the user has to act. */
  | { status: 'failed'; message: string; retrying: boolean };

export const chatSaveState = atom<ChatSaveState>({ status: 'idle' });

/** What the saver needs from outside; injected so its timing can be tested without a browser. */
export interface ChatSaverDependencies {
  findFolder: (projectId: string) => Promise<ProjectFolder | undefined>;
  folderState: () => LocalProjectState;
  now: () => number;
  setTimer: (run: () => void, delayMs: number) => unknown;
  clearTimer: (handle: unknown) => void;
  onState: (state: ChatSaveState) => void;

  /** A conversation is on disk for the first time, so lists of chats are out of date. */
  onNewChat: () => void;
}

interface ChatWriter {
  /** The newest conversation that is not on disk yet. Replaced, never queued: each one is whole. */
  pending?: ChatToSave;

  /** The write in progress. Never rejects. */
  running?: Promise<void>;
  timer?: unknown;
  lastWriteAt: number;
  failedTries: number;
  failure?: { message: string; retrying: boolean };

  /** The user went back to an earlier message, so a shorter conversation is right. */
  mayShrink: boolean;
  messagesOnDisk: number;
  hasTitleOnDisk: boolean;
}

type WriteResult =
  | { status: 'saved'; messageCount: number }
  | { status: 'no-folder'; message: string; mayAppear: boolean }
  | { status: 'older-copy'; message: string }
  | { status: 'failed'; message: string };

function describeClosedFolder(state: LocalProjectState): string {
  switch (state.kind) {
    case 'needs-permission':
      return `This conversation is not saved. Your browser needs a click before it can write to ${state.folderName}.`;
    case 'unavailable':
      return 'This conversation is not saved. This browser cannot write to a folder on your computer.';
    case 'signed-out':
      return 'This conversation is not saved, because you are signed out.';
    default:
      return 'This conversation is not saved. Choose your projects folder in Settings to keep it.';
  }
}

/** Saves conversations into project folders. One per tab; see `chatSaver`. */
export class ChatFolderSaver {
  readonly #dependencies: ChatSaverDependencies;
  readonly #writers = new Map<string, ChatWriter>();

  constructor(dependencies: ChatSaverDependencies) {
    this.#dependencies = dependencies;
  }

  /** Ask for this conversation to be on disk. Cheap and synchronous; a newer call replaces this one. */
  save(chat: ChatToSave): void {
    const writer = this.#writerFor(chat.chatId);
    writer.pending = chat;
    this.#schedule(writer);
    this.#publish();
  }

  /** The user went back to an earlier message: let the next saves of this chat be shorter than its file. */
  allowShorter(chatId: string): void {
    this.#writerFor(chatId).mayShrink = true;
  }

  /** What a chat that was just read from its file already holds there. */
  noteLoaded(chatId: string, loaded: { messageCount: number; hasTitle: boolean }): void {
    const writer = this.#writerFor(chatId);
    writer.messagesOnDisk = loaded.messageCount;
    writer.hasTitleOnDisk = loaded.hasTitle;
  }

  /**
   * Write everything that is waiting, now.
   * @returns Whether every conversation is on disk.
   */
  async flush(): Promise<boolean> {
    await Promise.all([...this.#writers.values()].map((writer) => this.#flushWriter(writer)));

    return [...this.#writers.values()].every((writer) => !writer.pending && !writer.failure);
  }

  #writerFor(chatId: string): ChatWriter {
    const known = this.#writers.get(chatId);

    if (known) {
      return known;
    }

    const writer: ChatWriter = {
      lastWriteAt: Number.NEGATIVE_INFINITY,
      failedTries: 0,
      mayShrink: false,
      messagesOnDisk: 0,
      hasTitleOnDisk: false,
    };
    this.#writers.set(chatId, writer);

    return writer;
  }

  async #flushWriter(writer: ChatWriter): Promise<void> {
    await writer.running;

    if (writer.pending) {
      this.#cancelTimer(writer);
      await this.#start(writer);
    }
  }

  #cancelTimer(writer: ChatWriter): void {
    if (writer.timer !== undefined) {
      this.#dependencies.clearTimer(writer.timer);
      writer.timer = undefined;
    }
  }

  #schedule(writer: ChatWriter): void {
    if (writer.running || writer.timer !== undefined) {
      return;
    }

    const interval = writer.failedTries === 0 ? CHAT_SAVE_INTERVAL_MS : retryDelay(writer.failedTries);
    const wait = writer.lastWriteAt + interval - this.#dependencies.now();

    if (wait <= 0) {
      void this.#start(writer);
      return;
    }

    writer.timer = this.#dependencies.setTimer(() => {
      writer.timer = undefined;
      void this.#start(writer);
    }, wait);
  }

  /** Write what is pending. A change that arrives meanwhile is written afterwards. */
  #start(writer: ChatWriter): Promise<void> {
    const chat = writer.pending;

    if (writer.running || !chat) {
      return writer.running ?? Promise.resolve();
    }

    writer.pending = undefined;
    writer.lastWriteAt = this.#dependencies.now();

    writer.running = this.#write(chat, writer).then((result) => {
      writer.running = undefined;
      this.#settle(writer, chat, result);
      this.#publish();
    });

    return writer.running;
  }

  async #write(chat: ChatToSave, writer: ChatWriter): Promise<WriteResult> {
    try {
      const folder = await this.#dependencies.findFolder(chat.projectId);

      if (!folder) {
        return this.#missingFolder();
      }

      const result = await saveChat(folder, toLocalChat(chat, writer.hasTitleOnDisk), { rewind: writer.mayShrink });

      if (result.status === 'saved') {
        return { status: 'saved', messageCount: result.summary.messageCount };
      }

      return {
        status: 'older-copy',
        message:
          'Your project folder holds a newer copy of this conversation, from another tab or computer. ' +
          'Reload this page to see it. What you add here is not being saved.',
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.error(`Could not write chat ${chat.chatId} to its project folder`, error);

      return { status: 'failed', message: `This conversation could not be written to your project folder: ${reason}` };
    }
  }

  #missingFolder(): WriteResult {
    const state = this.#dependencies.folderState();
    const isOpen = state.kind === 'connected' || state.kind === 'unknown';

    return {
      status: 'no-folder',
      mayAppear: isOpen,
      message: isOpen
        ? 'This conversation is not saved, because this project has no folder in your projects folder.'
        : describeClosedFolder(state),
    };
  }

  #settle(writer: ChatWriter, chat: ChatToSave, result: WriteResult): void {
    if (result.status === 'saved') {
      writer.failedTries = 0;
      writer.failure = undefined;
      writer.hasTitleOnDisk = writer.hasTitleOnDisk || chat.title !== undefined;

      if (writer.messagesOnDisk === 0) {
        this.#dependencies.onNewChat();
      }

      // Used up once the file really got shorter, or grew again: a later accident must be refused.
      writer.mayShrink = writer.mayShrink && result.messageCount === writer.messagesOnDisk;
      writer.messagesOnDisk = result.messageCount;
    } else if (result.status === 'older-copy') {
      writer.failure = { message: result.message, retrying: false };
    } else {
      writer.pending ??= chat;
      writer.failedTries++;

      const isStillAppearing =
        result.status === 'no-folder' && result.mayAppear && writer.failedTries < TRIES_BEFORE_MISSING_FOLDER_IS_SHOWN;

      writer.failure = isStillAppearing ? undefined : { message: result.message, retrying: true };
    }

    if (writer.pending) {
      this.#schedule(writer);
    }
  }

  #publish(): void {
    const writers = [...this.#writers.values()];
    const failure = writers.find((writer) => writer.failure)?.failure;

    if (failure) {
      this.#dependencies.onState({ status: 'failed', ...failure });
    } else if (writers.some((writer) => writer.pending || writer.running)) {
      this.#dependencies.onState({ status: 'saving' });
    } else if (writers.some((writer) => writer.messagesOnDisk > 0)) {
      this.#dependencies.onState({ status: 'saved' });
    }
  }
}

function retryDelay(failedTries: number): number {
  return RETRY_DELAYS_MS[Math.min(failedTries, RETRY_DELAYS_MS.length) - 1];
}

function toLocalChat(chat: ChatToSave, hasTitleOnDisk: boolean): LocalChat {
  return {
    id: chat.chatId,
    createdAt: chat.createdAt,
    updatedAt: new Date().toISOString(),

    // Left out once the file has one: an old title here would undo a rename.
    ...(hasTitleOnDisk || chat.title === undefined ? {} : { title: chat.title }),
    messages: chat.messages,
  };
}

/** Equal states keep their identity, so nothing redraws while a reply is written every two seconds. */
function publishState(state: ChatSaveState): void {
  const shown = chatSaveState.get();
  const isSame =
    shown.status === state.status &&
    (shown.status !== 'failed' || (state.status === 'failed' && shown.message === state.message));

  if (!isSame) {
    chatSaveState.set(state);
  }
}

const chatSaver = new ChatFolderSaver({
  findFolder: findLocalProjectFolder,
  folderState: () => localProjectState.get(),
  now: () => Date.now(),
  setTimer: (run, delayMs) => setTimeout(run, delayMs),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  onState: publishState,
  onNewChat: () => void refreshProjectLibrary(),
});

/** Ask for a conversation to be on disk: at once when it can be, and at most every two seconds. */
export function saveChatToFolder(chat: ChatToSave): void {
  chatSaver.save(chat);
}

/**
 * Write every waiting conversation now: at the end of a reply, and when the page is being left.
 * @returns Whether all of them are on disk.
 */
export function flushChatSaves(): Promise<boolean> {
  return chatSaver.flush();
}

/**
 * The user went back to an earlier message (undo, retry, a resumed reply), so the next saves of this chat
 * may hold fewer messages than its file. Without this call a shorter save is refused.
 */
export function allowShorterChat(chatId: string | undefined): void {
  if (chatId) {
    chatSaver.allowShorter(chatId);
  }
}

/** Write what is waiting while the page can still run. Best effort: a browser may not let it finish. */
function flushWhenHidden(): void {
  if (document.visibilityState === 'hidden') {
    void flushChatSaves();
  }
}

let wasFolderOpen = false;

/** Opening the folder is what a failed save was waiting for. Only the change counts, not every reading of it. */
function flushWhenFolderOpens(state: LocalProjectState): void {
  const isFolderOpen = state.kind === 'connected';
  const hasJustOpened = isFolderOpen && !wasFolderOpen;
  wasFolderOpen = isFolderOpen;

  if (hasJustOpened && chatSaveState.get().status === 'failed') {
    void flushChatSaves();
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', flushWhenHidden);
  localProjectState.subscribe(flushWhenFolderOpens);

  // A new project's folder has just been made: its first messages were waiting for it.
  projectFacts.listen((facts) => facts && void flushChatSaves());
}

/* --------------------------------------------------------------------------------- adding chats */

/** A conversation that is not in the project yet: imported, or forked from another one. */
export interface ChatToAdd {
  title: string;
  createdAt: string;
  messages: Message[];
}

/**
 * Write conversations into a project as new chats. The chats it has are not touched.
 * @returns The new chats' ids, in the given order. Each is also the chat's address (`/chat/<id>`).
 * @throws When the folder cannot be reached or written. Chats written before that stay.
 */
export async function addChatsToProject(projectId: string, chats: readonly ChatToAdd[]): Promise<string[]> {
  const folder = await findLocalProjectFolder(projectId);

  if (!folder) {
    throw new Error(FOLDER_NOT_OPEN_MESSAGE);
  }

  const chatIds: string[] = [];

  try {
    for (const { title, createdAt, messages } of chats) {
      const id = crypto.randomUUID();
      await saveChat(folder, { id, title, createdAt, updatedAt: new Date().toISOString(), messages });
      chatIds.push(id);
    }
  } finally {
    await refreshProjectLibrary();
  }

  return chatIds;
}

/* --------------------------------------------------------------------------------- opening a chat */

/** A conversation to show, and which copy it is. */
export interface OpenedChat {
  source: 'folder' | 'browser';
  chat: LocalChat;

  /** Why the folder's copy was not used, as a sentence for the user. */
  problem?: string;
}

export interface OpenChatRequest {
  projectId: string;

  /** Absent: the chat that was used last. */
  chatId?: string;

  /** This browser's copy, read only when the folder has none. */
  readBrowserCopy: (chatId: string | undefined) => Promise<LocalChat | undefined>;
}

async function readFromFolder(projectId: string, chatId: string | undefined): Promise<LocalChat | undefined> {
  const folder = await findLocalProjectFolder(projectId);

  if (!folder) {
    return undefined;
  }

  const wantedId = chatId ?? (await listChats(folder)).chats[0]?.id;

  return wantedId ? readChat(folder, wantedId) : undefined;
}

/**
 * Read a conversation: the project's folder first, this browser's copy only when the folder has none.
 * @returns `undefined` when neither has it, which is normal for a project that was never talked to.
 * @throws {ProjectDataError} When the chat's file is damaged and this browser has no copy of it.
 */
export async function openChat(request: OpenChatRequest): Promise<OpenedChat | undefined> {
  const { projectId, chatId, readBrowserCopy } = request;
  let damage: ProjectDataError | undefined;

  try {
    const chat = await readFromFolder(projectId, chatId);

    if (chat) {
      chatSaver.noteLoaded(chat.id, { messageCount: chat.messages.length, hasTitle: chat.title !== undefined });

      return { source: 'folder', chat };
    }
  } catch (error) {
    if (!(error instanceof ProjectDataError)) {
      throw error;
    }

    damage = error;
  }

  const browserCopy = await readBrowserCopy(chatId);

  if (!browserCopy) {
    if (damage) {
      throw damage;
    }

    return undefined;
  }

  return { source: 'browser', chat: browserCopy, ...(damage ? { problem: damage.message } : {}) };
}

/** The project a chat belongs to, looked up in the projects folder. `undefined` when no project has it. */
export async function findProjectOfChat(chatId: string): Promise<string | undefined> {
  const entries = (await listLocalProjects()) ?? [];

  for (const entry of entries) {
    if (entry.kind !== 'project') {
      continue;
    }

    // A damaged chat is found too, so opening it can say what is wrong with it.
    if ([...entry.chats, ...(entry.unreadableChats ?? [])].some((chat) => chat.id === chatId)) {
      return entry.data.projectId;
    }
  }

  return undefined;
}
