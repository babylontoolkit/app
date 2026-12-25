/**
 * The copies of projects that the browser used to keep, and moving them out (SPEC §4.5.4d, §4.12).
 *
 * Until 2026-12-23 every checkpoint was a full copy of the project in IndexedDB, and so was the snapshot of every chat:
 * gigabytes for one large game, and enough to kill the tab. Undo is in the project's folder now
 * (`local-project/undo-history.ts`), and NOTHING WRITES A PROJECT HERE ANY MORE. What is left is:
 *
 *   - `moveBrowserCopies`: turns the old checkpoints into that history, then deletes them;
 *   - `readProjectCopy`: opens a project that has files here and no folder, whose only copy this is.
 *
 * 🔴 A copy is deleted only when the project has a folder with all its files, and a checkpoint only after it is in that
 * folder's history. A copy whose folder cannot be found stays.
 *
 * One row is a whole project, so rows are read one at a time. Reading them together is what killed the tab.
 */
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import type { ProjectFolder } from '~/lib/local-project/fsa-store';
import { readProjectData } from '~/lib/local-project/project-data';
import { isSameProject, type ProjectPhoto, type UndoHistory } from '~/lib/local-project/undo-history';
import { createScopedLogger } from '~/utils/logger';
import { openBrowserCopy } from './browser-copy-reader';
import { getAll } from './db';

const logger = createScopedLogger('browser-copies');

const CHECKPOINTS = 'projectSnapshots';
const STATE = 'projectState';
const CHAT_SNAPSHOTS = 'snapshots';

/** The label of the checkpoint that opening a project used to add, changed or not. */
const OPENED_LABEL = 'Loaded from disk';

/** One checkpoint as it was stored: the whole project. */
export interface BrowserCopy {
  id: string;
  projectId: string;
  files: SerializedFileMap;
  seq: number;
  messageId?: string;
  label?: string;
  kind?: 'top-up';
  createdAt: string;
}

interface ProjectStateRow {
  projectId: string;
  currentSnapshotId?: string;
  nextSeq?: number;
  syncedSeq?: number;

  /** The history in the folder has its place for these checkpoints. A move that was cut off must not ask again. */
  isContinued?: boolean;
}

/** Where the browser's own history of a project stands. */
export interface BrowserCopyState {
  nextSeq: number;
  localSeq?: number;
  syncedSeq?: number;
  messageId?: string;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Wait for the TRANSACTION, not just the request — a write is not durable until the tx commits. */
function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

function readState(db: IDBDatabase, projectId: string): Promise<ProjectStateRow | undefined> {
  return promisify(db.transaction(STATE, 'readonly').objectStore(STATE).get(projectId));
}

async function writeState(db: IDBDatabase, state: ProjectStateRow): Promise<void> {
  const tx = db.transaction(STATE, 'readwrite');

  tx.objectStore(STATE).put(state);
  await transactionDone(tx);
}

function readRow(db: IDBDatabase, id: string): Promise<BrowserCopy | undefined> {
  return promisify(db.transaction(CHECKPOINTS, 'readonly').objectStore(CHECKPOINTS).get(id));
}

/** Keys only: no files are read. */
function rowIds(db: IDBDatabase, projectId: string): Promise<IDBValidKey[]> {
  const rows = db.transaction(CHECKPOINTS, 'readonly').objectStore(CHECKPOINTS);

  return promisify(rows.index('projectId').getAllKeys(IDBKeyRange.only(projectId)));
}

async function deleteRow(db: IDBDatabase, id: IDBValidKey): Promise<void> {
  const tx = db.transaction(CHECKPOINTS, 'readwrite');

  tx.objectStore(CHECKPOINTS).delete(id);
  await transactionDone(tx);
}

/** The project as this browser last had it. It may be its only copy. */
export async function readProjectCopy(db: IDBDatabase, projectId: string): Promise<BrowserCopy | undefined> {
  const currentId = (await readState(db, projectId))?.currentSnapshotId;

  return currentId ? readRow(db, currentId) : undefined;
}

/** @returns `undefined` when this browser has no copy of the project, which is the normal state. */
export async function readProjectCopyState(db: IDBDatabase, projectId: string): Promise<BrowserCopyState | undefined> {
  const state = await readState(db, projectId);

  if (!state) {
    return undefined;
  }

  const current = await readProjectCopy(db, projectId);

  return {
    nextSeq: state.nextSeq ?? 0,
    localSeq: current?.seq,
    syncedSeq: state.syncedSeq,
    messageId: current?.messageId,
  };
}

/** Delete everything this browser has of a project: it was deleted, or its folder has it all. */
export async function deleteBrowserCopies(db: IDBDatabase, projectId: string): Promise<void> {
  const ids = await rowIds(db, projectId);
  const chats = (await getAll(db)).filter((chat) => chat.metadata?.projectId === projectId);
  const tx = db.transaction([CHECKPOINTS, STATE, CHAT_SNAPSHOTS], 'readwrite');

  for (const id of ids) {
    tx.objectStore(CHECKPOINTS).delete(id);
  }

  for (const chat of chats) {
    tx.objectStore(CHAT_SNAPSHOTS).delete(chat.id);
  }

  tx.objectStore(STATE).delete(projectId);
  await transactionDone(tx);
}

/* ------------------------------------------------------------------------------ moving them out */

/** Projects whose copies are being moved in this tab. `start` ends the wait for `ProjectFolders.ready`. */
const moving = new Map<string, { done: Promise<void>; start: () => void }>();

/**
 * Resolves when the older checkpoints of this project are in its history. At once when nothing is being moved.
 * Somebody is waiting for them, so a move that has not started does so now.
 */
export async function browserCopiesMoved(projectId: string): Promise<void> {
  const move = moving.get(projectId);

  move?.start();
  await move?.done;
}

/** Where the copies go. */
export interface ProjectFolders {
  /** The project's folder, or `undefined` when there is none on this computer. */
  findFolder: (projectId: string) => Promise<ProjectFolder | undefined>;

  /** The project's history: for the open project the one its folder is being written through. */
  openHistory: (projectId: string) => Promise<UndoHistory>;

  /** Resolves when nothing else that needs much memory is going on. The open project's copies wait for it. */
  ready?: Promise<unknown>;
}

/**
 * Move the copies of every project that has a folder, the open project first. Never rejects: what could not be moved
 * stays where it is, and is tried again the next time a project is opened.
 */
export async function moveBrowserCopies(
  db: IDBDatabase,
  openProjectId: string,
  folders: ProjectFolders,
): Promise<void> {
  let start!: () => void;
  const started = new Promise<void>((resolve) => (start = resolve));

  const moveFirst = async () => {
    const projects = await projectsWithCopies(db).catch(() => new Set<string>());

    if (projects.delete(openProjectId)) {
      await Promise.race([folders.ready, started]);
      await moveProject(db, openProjectId, folders);
    }

    return projects;
  };

  const first = moveFirst().finally(() => moving.delete(openProjectId));

  moving.set(openProjectId, { done: first.then(() => undefined), start });

  const others = await first;

  await folders.ready;

  for (const projectId of others) {
    await moveProject(db, projectId, folders);
  }
}

async function projectsWithCopies(db: IDBDatabase): Promise<Set<string>> {
  const states = await promisify(db.transaction(STATE, 'readonly').objectStore(STATE).getAllKeys());
  const snapshots = new Set(
    await promisify(db.transaction(CHAT_SNAPSHOTS, 'readonly').objectStore(CHAT_SNAPSHOTS).getAllKeys()),
  );
  const chats = (await getAll(db)).filter((chat) => snapshots.has(chat.id));

  return new Set([...(states as string[]), ...chats.flatMap((chat) => chat.metadata?.projectId ?? [])]);
}

async function moveProject(
  db: IDBDatabase,
  projectId: string,
  { findFolder, openHistory }: ProjectFolders,
): Promise<void> {
  try {
    const folder = await findFolder(projectId);

    if (!folder || !(await isComplete(folder))) {
      return;
    }

    const state = await readState(db, projectId);

    if (state) {
      await moveCheckpoints(db, await openHistory(projectId), projectId, state);
    }

    await deleteBrowserCopies(db, projectId);
  } catch (error) {
    logger.error(`The browser's copies of project ${projectId} stay for now`, error);
  }
}

/** Does the folder hold the whole project? One whose creation was cut off is finished from the copy here. */
async function isComplete(folder: ProjectFolder): Promise<boolean> {
  const facts = await readProjectData(folder);

  return (
    !!facts && !facts.unfinishedFiles && Object.keys((await folder.readTree({ withBytes: false })).index).length > 0
  );
}

async function moveCheckpoints(
  db: IDBDatabase,
  history: UndoHistory,
  projectId: string,
  state: ProjectStateRow,
): Promise<void> {
  if (!state.isContinued) {
    await history.continueFrom({ nextSeq: state.nextSeq ?? 0, syncedSeq: state.syncedSeq });
    await writeState(db, { ...state, isContinued: true });
  }

  let previous: ProjectPhoto | undefined;
  let moved = 0;

  // Their keys start with the time they were made, so this is close to their order. `seq` decides the real one.
  for (const id of await rowIds(db, projectId)) {
    const copy = await openBrowserCopy(db, id as string);

    if (copy) {
      const { checkpoint, source, close } = copy;
      const photo = await history.photograph(source).finally(close);

      // Opening a project used to add a checkpoint each time. The ones that changed nothing are not worth a step.
      if (checkpoint.label === OPENED_LABEL && previous && isSameProject(previous, photo)) {
        history.discard(photo);
      } else {
        await history.insert({ ...checkpoint, fileCount: 0, totalBytes: 0 }, photo);
        moved++;
      }

      previous = photo;
    }

    await deleteRow(db, id);
  }

  if (moved > 0) {
    logger.info(`Moved ${moved} checkpoint(s) of project ${projectId} from the browser into its folder`);
  }
}
