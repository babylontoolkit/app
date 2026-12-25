/**
 * What a project keeps beside its files, and how it is spelled on disk (SPEC §4.5.4d). Pure.
 *
 * ```
 * <projects folder>/<slug>/
 *   .btk-project.json          the marker: which project this folder is (`dir-name.ts`)
 *   .btk/.gitignore            one line, `*` — the folder ignores itself in Git
 *   .btk/project.json          LocalProjectData
 *   .btk/chats/<chatId>.json   LocalChat, one file per conversation
 *   .btk/chats/index.json      a cache of the chat summaries, for fast listing
 *   .btk/history/              the undo history (`undo-history.ts`)
 * ```
 *
 * 🔴 `.btk/` never leaves the computer: not into the file map, a commit, a published build or the AI.
 * `ProjectFolder` refuses it at every ordinary door (`isProjectDataPath`), and `project-data.ts`,
 * `project-chats.ts` and `undo-history.ts` are the only readers and writers.
 *
 * This file has no browser, sandbox or store in it, and no TypeScript that needs compiling, so a plain
 * Node script and the browser share one definition of the format.
 */
import type { ProjectCompanion } from '~/lib/bridge/companions';
import { parseProjectCompanion } from '~/lib/bridge/validate';
import { isServerChatId } from '~/lib/persistence/chat-id';
import { IMPORT_TEMPLATE_ID } from '~/lib/registry/import-origin';
import type { GamePlatformId } from '~/types/game-registry';
import type { DiskFileStamp, ProjectMarker } from './types';

/** The hidden folder, at the root of a project folder. */
export const PROJECT_DATA_DIR = '.btk';

/** Paths INSIDE `.btk/`, as its own `ProjectFolder` (`openDataFolder`) takes them. */
export const DATA_GITIGNORE_FILE = '.gitignore';
export const PROJECT_DATA_FILE = 'project.json';
export const CHATS_DIR = 'chats';
export const CHAT_INDEX_FILE = `${CHATS_DIR}/index.json`;

/** Ignores everything in `.btk/`, itself included, so no Git client ever offers to commit a chat. */
export const DATA_GITIGNORE_CONTENT = '*\n';

export const PROJECT_DATA_VERSION = 1;

/** What the platform knows about a project, kept beside its files. */
export interface LocalProjectData {
  version: 1;
  projectId: string;
  name: string;
  platform?: GamePlatformId;

  /** Empty when only the marker is known: a project made before `.btk/` existed. */
  templateId: string;
  createdAt: string;

  /** The first request, kept until the first build has used it. */
  buildBrief?: string;
  gitLink?: LocalGitLink;

  /** The public game this project publishes to. */
  publishedShareId?: string;
  remixedFrom?: { shareId: string; title: string; repositoryUrl: string };

  /**
   * The Unity, Unreal or Blender project this game keeps its 3D content in, by name. Absent until the work first
   * needs one. A copy, a remix and an import start without one: two games never share a companion by accident.
   */
  companion?: ProjectCompanion;

  /**
   * Present while the project's own files are still being written: where they come from, so that a project whose
   * tab closed in the middle can be finished. Read it with `unfinishedFilesOf`, never directly.
   */
  unfinishedFiles?: FilesSource;
}

/** Where the files of a new project come from. `starter` is served again without a charge; `folder` cannot be repeated. */
export type FilesSource =
  | { from: 'starter'; title?: string }
  | { from: 'repository'; repository: string; branch?: string; provider?: 'github' | 'gitlab' }
  | { from: 'remix' }
  | { from: 'folder' };

export interface LocalGitLink {
  provider: 'github' | 'gitlab';
  repository: string;
  branch: string;
  lastSyncedCommit?: string;
}

/** One conversation, exactly as the chat shows it. */
export interface LocalChat {
  id: string;
  title?: string;
  createdAt: string;
  updatedAt: string;

  /** Stored as JSON: a `Date` inside a message comes back as its ISO string. */
  messages: unknown[];
}

/** A conversation without its messages: what a list needs. */
export interface LocalChatSummary {
  id: string;
  title?: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

/** A chat file that is there but cannot be read. Reported, so it is never mistaken for a missing chat. */
export interface UnreadableChat {
  id: string;
  message: string;
}

/** One entry of the projects folder, for the dashboard and the sidebar. */
export type LocalProjectEntry =
  | {
      kind: 'project';
      folderName: string;
      data: LocalProjectData;
      chats: LocalChatSummary[];

      /** Epoch milliseconds of the newest chat activity, or of the project's creation when it has none. */
      modifiedAt: number;

      /** Present only when at least one chat file is damaged. The readable chats are still in `chats`. */
      unreadableChats?: UnreadableChat[];
    }
  | { kind: 'unclaimed'; folderName: string; reason: 'no-marker' | 'duplicate-id' }
  | { kind: 'unreadable'; folderName: string; message: string };

/** One cached summary, plus the stamp of the file it was read from. */
export interface ChatIndexEntry extends DiskFileStamp {
  summary: LocalChatSummary;
}

/** `chatId → entry`. Only a cache: an entry whose stamp does not match its file is rebuilt from the file. */
export type ChatIndex = Record<string, ChatIndexEntry>;

/** A file in `.btk/` that exists but does not hold what it should. Nothing is ever written over it blindly. */
export class ProjectDataError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`${PROJECT_DATA_DIR}/${path} could not be read: ${reason}`);
    this.name = 'ProjectDataError';
    this.path = path;
  }
}

/** A chat id that may not become a file name (`../x`, an index, a browser's local "1"). */
export class ChatIdError extends Error {
  constructor(chatId: string) {
    super(`"${chatId}" is not a chat id, so it cannot name a file.`);
    this.name = 'ChatIdError';
  }
}

/* ----------------------------------------------------------------------------------- paths */

/**
 * Does this project-relative path point at, or into, a `.btk` folder — at any depth?
 *
 * Compared the way macOS and Windows compare names: `.BTK` is the same folder there, and Windows drops
 * trailing dots and spaces. Matching only the exact spelling would leave a second way in.
 */
export function isProjectDataPath(relativePath: string): boolean {
  return relativePath.split('/').some((segment) => segment.toLowerCase().replace(/[. ]+$/, '') === PROJECT_DATA_DIR);
}

/**
 * The chat's file, inside `.btk/`.
 * @throws {ChatIdError} When the id is not one the platform mints (`isServerChatId`, a UUID).
 */
export function chatFilePath(chatId: string): string {
  if (!isServerChatId(chatId)) {
    throw new ChatIdError(chatId);
  }

  return `${CHATS_DIR}/${chatId}.json`;
}

/** Where the bytes of a damaged chat file are kept when a good save replaces it. Never listed as a chat. */
export function damagedChatFilePath(chatId: string): string {
  return `${chatFilePath(chatId)}.damaged`;
}

/** The chat id a file inside `.btk/` belongs to; `undefined` for the index and anything not a chat. */
export function chatIdOfPath(dataPath: string): string | undefined {
  const match = /^chats\/([^/]+)\.json$/.exec(dataPath);

  return match && isServerChatId(match[1]) ? match[1] : undefined;
}

/* ------------------------------------------------------------------------------------ JSON */

/** Indented, because these files are the user's to open in a text editor. */
function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse a file that must hold a JSON object. */
function parseRecord(text: string, path: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProjectDataError(path, 'it is not valid JSON');
  }

  if (!isRecord(parsed)) {
    throw new ProjectDataError(path, 'it does not hold a JSON object');
  }

  return parsed;
}

function requireStrings(record: Record<string, unknown>, fields: readonly string[], path: string, owner = ''): void {
  for (const field of fields) {
    if (typeof record[field] !== 'string') {
      throw new ProjectDataError(path, `"${owner}${field}" is missing or is not text`);
    }
  }
}

function requireOptionalStrings(
  record: Record<string, unknown>,
  fields: readonly string[],
  path: string,
  owner = '',
): void {
  requireStrings(
    record,
    fields.filter((field) => record[field] !== undefined),
    path,
    owner,
  );
}

/** Check a Git link: provider, repository and branch together, or the file is refused. */
function requireGitLink(value: unknown, path: string): void {
  if (!isRecord(value) || (value.provider !== 'github' && value.provider !== 'gitlab')) {
    throw new ProjectDataError(path, '"gitLink" does not name GitHub or GitLab');
  }

  requireStrings(value, ['repository', 'branch'], path, 'gitLink.');
  requireOptionalStrings(value, ['lastSyncedCommit'], path, 'gitLink.');
}

export function formatProjectData(data: LocalProjectData): string {
  return formatJson(data);
}

/**
 * Read `project.json`. Fields this version does not know are kept, so an older tab saving a change does
 * not erase what a newer one wrote.
 * @throws {ProjectDataError} Naming the field that is wrong.
 */
export function parseProjectData(text: string): LocalProjectData {
  const path = PROJECT_DATA_FILE;
  const record = parseRecord(text, path);

  if (record.version !== PROJECT_DATA_VERSION) {
    throw new ProjectDataError(path, `its version is ${JSON.stringify(record.version)}, not ${PROJECT_DATA_VERSION}`);
  }

  requireStrings(record, ['projectId', 'name', 'templateId', 'createdAt'], path);
  requireOptionalStrings(record, ['platform', 'buildBrief', 'publishedShareId'], path);

  if (record.gitLink !== undefined) {
    requireGitLink(record.gitLink, path);
  }

  if (record.remixedFrom !== undefined) {
    if (!isRecord(record.remixedFrom)) {
      throw new ProjectDataError(path, '"remixedFrom" is not an object');
    }

    requireStrings(record.remixedFrom, ['shareId', 'title', 'repositoryUrl'], path, 'remixedFrom.');
  }

  // A damaged companion is no companion: the game opens, and the next one it uses is remembered instead.
  const companion = parseProjectCompanion(record.companion);

  if (companion) {
    record.companion = companion;
  } else {
    delete record.companion;
  }

  return record as unknown as LocalProjectData;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function parseFilesSource(value: unknown): FilesSource | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  switch (value.from) {
    case 'starter':
      return { from: 'starter', title: optionalText(value.title) };
    case 'repository': {
      const repository = optionalText(value.repository);
      const provider = value.provider === 'github' || value.provider === 'gitlab' ? value.provider : undefined;

      return repository ? { from: 'repository', repository, branch: optionalText(value.branch), provider } : undefined;
    }
    case 'remix':
    case 'folder':
      return { from: value.from };
    default:
      return undefined;
  }
}

/**
 * Where the files a project is still missing come from; `undefined` when it has all its files.
 *
 * A mark that cannot be understood still means "not complete": what else the project knows about itself decides
 * where its files come from, and a project that knows nothing cannot be finished here.
 */
export function unfinishedFilesOf(data: LocalProjectData): FilesSource | undefined {
  if (!data.unfinishedFiles) {
    return undefined;
  }

  const source = parseFilesSource(data.unfinishedFiles);

  if (source) {
    return source;
  }

  if (data.remixedFrom) {
    return { from: 'remix' };
  }

  // Imports are recorded with the import template, which is also a starter: that one is not a certain answer.
  return data.templateId && data.templateId !== IMPORT_TEMPLATE_ID ? { from: 'starter' } : { from: 'folder' };
}

/** The facts of a project made before `.btk/` existed: all its marker knows. */
export function projectDataFromMarker(marker: ProjectMarker): LocalProjectData {
  return {
    version: PROJECT_DATA_VERSION,
    projectId: marker.projectId,
    name: marker.name,
    templateId: '',
    createdAt: marker.createdAt,
  };
}

export function formatChat(chat: LocalChat): string {
  return formatJson(chat);
}

/**
 * Read one chat file.
 * @throws {ProjectDataError} When it is damaged, or holds a different chat than its name says.
 */
export function parseChat(text: string, chatId: string): LocalChat {
  const path = chatFilePath(chatId);
  const record = parseRecord(text, path);

  requireStrings(record, ['id', 'createdAt', 'updatedAt'], path);
  requireOptionalStrings(record, ['title'], path);

  if (record.id !== chatId) {
    throw new ProjectDataError(path, `it holds the chat "${String(record.id)}"`);
  }

  if (!Array.isArray(record.messages)) {
    throw new ProjectDataError(path, '"messages" is missing or is not a list');
  }

  return record as unknown as LocalChat;
}

export function summarizeChat(chat: LocalChat): LocalChatSummary {
  return {
    id: chat.id,
    ...(chat.title === undefined ? {} : { title: chat.title }),
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    messageCount: chat.messages.length,
  };
}

export function formatChatIndex(index: ChatIndex): string {
  return formatJson({ version: PROJECT_DATA_VERSION, chats: index });
}

function isChatIndexEntry(chatId: string, value: unknown): value is ChatIndexEntry {
  if (!isRecord(value) || !isRecord(value.summary)) {
    return false;
  }

  const { summary } = value;

  return (
    typeof value.size === 'number' &&
    typeof value.lastModified === 'number' &&
    summary.id === chatId &&
    (summary.title === undefined || typeof summary.title === 'string') &&
    typeof summary.createdAt === 'string' &&
    typeof summary.updatedAt === 'string' &&
    typeof summary.messageCount === 'number'
  );
}

/** Read the index. Never throws: it is a cache, so anything wrong in it is simply not in it. */
export function parseChatIndex(text: string): ChatIndex {
  try {
    const record = parseRecord(text, CHAT_INDEX_FILE);

    if (record.version !== PROJECT_DATA_VERSION || !isRecord(record.chats)) {
      return {};
    }

    const index: ChatIndex = {};

    for (const [chatId, entry] of Object.entries(record.chats)) {
      if (isChatIndexEntry(chatId, entry)) {
        index[chatId] = entry;
      }
    }

    return index;
  } catch {
    return {};
  }
}

/** Epoch milliseconds of an ISO date, or 0 when it is not one. */
export function timeOf(isoDate: string): number {
  const time = Date.parse(isoDate);

  return Number.isNaN(time) ? 0 : time;
}
