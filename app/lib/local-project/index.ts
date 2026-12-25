/**
 * The disk link, wired to the app (SPEC §4.5.4d). Everything with a store, a sandbox or a browser in
 * it lives here; the modules beside it are pure or take their dependencies as arguments.
 *
 * Three doors call in:
 *   - the MOUNT (`useChatHistory.ts`): `openFolderForProject` → `readFolderForMount` → `attachFolder`;
 *   - a NEW project (creation, the import doors): `createFolderForNewProject` right after its registration, then
 *     `ensureFolderForProject` once its files are in the workspace;
 *   - the UI: `chooseProjectsFolder` / `reconnectProjectsFolder` / `disconnectProjectsFolder` /
 *     `reloadFromDisk`, plus `grantFolderAccess` shared by the first-run gate
 *     (`ProjectsFolderGate.client.tsx`) and the boot panel.
 */
import { atom } from 'nanostores';
import { toast } from 'react-toastify';
import { MAP_EXCLUDE_GLOBS, isMapExcludedDir } from '~/lib/stores/files';
import { isRestoreInFlight } from '~/lib/stores/restore-flag';
import { streamingState } from '~/lib/stores/streaming';
import { bootProgress } from '~/lib/stores/boot-progress';
import { localViewerStore } from '~/lib/persistence/local-owner';
import { toProjectRelativePath } from '~/lib/common/sandbox-paths';
import { WORK_DIR } from '~/utils/constants';
import { MAX_FILES } from '~/utils/fileUtils';
import { createScopedLogger } from '~/utils/logger';
import {
  createProjectFolder,
  findProjectFolder,
  ProjectFolder,
  removeProjectFolder,
  type ProjectFolderOptions,
} from './fsa-store';
import {
  clearParentHandle,
  isLocalFolderSupported,
  loadParentHandle,
  ownerKeyFor,
  pickParentFolder,
  queryFolderPermission,
  requestFolderPermission,
  saveParentHandle,
} from './handles';
import { LocalMirror } from './mirror';
import { applyExternalChanges, startExternalChangePoll } from './external-changes';
import { treeToSerializedFileMap } from './scan';
import { localProjectState, type ProjectMirrorStatus } from './status';
import { folderGateRequest, type FolderGateOutcome, type WorkspaceIntent } from './folder-gate';
import { ProjectsFolderDeclinedError, runFolderGate, type RunningFolderGate } from './workspace-gate';
import { listProjectEntries } from './project-list';
import { readProjectData, updateProjectData, writeProjectData, type LocalProjectDataPatch } from './project-data';
import { writeProjectFiles, type ProjectFiles } from './project-files';
import { PROJECT_DATA_VERSION, type LocalProjectData, type LocalProjectEntry } from './project-format';
import { saving } from '~/config/saving';
import type { DiskIndex, LocalDirectoryHandle } from './types';
import { UndoHistory } from './undo-history';
import { queueProjectWrite } from './write-queue';
import type { SerializedFileMap } from '~/lib/binary/binary-files';

export { localProjectState, describeLocalProject } from './status';
export type { LocalProjectState } from './status';
export { decideFolderGate, folderGateCopy, folderGateRequest } from './folder-gate';
export { ProjectsFolderDeclinedError } from './workspace-gate';
export type { FolderGate, FolderGateOutcome, FolderGateRequest, WorkspaceIntent } from './folder-gate';

const logger = createScopedLogger('local-project');

/*
 * 🔴 The sandbox boot module and the workbench store are imported LAZILY, on purpose. This module is
 * imported by the boot screen, the ⋯ menu and a Settings card — components whose specs mount them in
 * jsdom — and `~/lib/sandbox` runs boot-state code at module evaluation. Pulling it into every
 * component's import graph is how a settings card's test comes to fail on a line about sandbox
 * hot-reload state. Only the functions that genuinely need a runtime load it, when they run.
 */
const runtime = () => import('~/lib/sandbox').then((m) => m.sandbox);
const workbench = () => import('~/lib/stores/workbench').then((m) => m.workbenchStore);

const FOLDER_OPTIONS: ProjectFolderOptions = { isExcludedDir: isMapExcludedDir, maxFiles: MAX_FILES };

let parentHandle: LocalDirectoryHandle | undefined;

/** What `.btk/project.json` says about the open project. `undefined` until its folder is attached. */
export const projectFacts = atom<LocalProjectData | undefined>(undefined);

let active:
  | { projectId: string; folder: ProjectFolder; mirror: LocalMirror; history: UndoHistory; stopPoll: () => void }
  | undefined;

/* ------------------------------------------------------------------------------ the parent folder */

function ownerKey(): string | undefined {
  return ownerKeyFor(localViewerStore.get());
}

/** Re-derive the state from the account + what IndexedDB remembers. Silent — never prompts. */
export async function refreshLocalFolderState(): Promise<void> {
  if (!isLocalFolderSupported()) {
    localProjectState.set({ kind: 'unavailable' });
    return;
  }

  const viewer = localViewerStore.get();
  const owner = ownerKeyFor(viewer);

  if (!owner) {
    // `nobody` = accounts are on and no one is signed in; `unknown` = the session has not answered yet.
    localProjectState.set(viewer.status === 'nobody' ? { kind: 'signed-out' } : { kind: 'unknown' });
    return;
  }

  try {
    parentHandle = await loadParentHandle(owner);
  } catch (error) {
    logger.warn(`Could not read the remembered projects folder: ${(error as Error)?.message}`);
    parentHandle = undefined;
  }

  if (!parentHandle) {
    localProjectState.set({ kind: 'unset' });
    return;
  }

  const permission = await queryFolderPermission(parentHandle);

  if (permission === 'granted') {
    localProjectState.set({
      kind: 'connected',
      folderName: parentHandle.name,
      project: currentProjectStatus(),
    });
  } else {
    localProjectState.set({
      kind: 'needs-permission',
      folderName: parentHandle.name,
      project: currentProjectStatus(),
    });
  }
}

/** Subscribe the state to the account. Idempotent; call once at app start. */
let syncing = false;

export function startLocalProjectSync(): void {
  if (syncing) {
    return;
  }

  syncing = true;
  localViewerStore.subscribe(() => void refreshLocalFolderState());
}

/* ------------------------------------------------------------------------ the workspace gate */

let liveGate: RunningFolderGate | undefined;

/**
 * Hold a workspace until this machine has a projects folder (SPEC §4.5.4d).
 *
 * 🔴 **This is the ONLY thing that decides when the gate is seen**, and it is called from the two doors
 * into a workspace — `runStartProject` (creation) and `mountProjectFiles` (open/resume/remix/import).
 * Nothing about a ROUTE is consulted, which is what stops the front page of the app builder being
 * covered by a question that has no meaning until there is a project.
 *
 * Concurrent callers JOIN the gate in flight rather than raising a second one: several
 * `useChatHistory` instances reach the mount, and two panels asking one question is the two-writers
 * drift this repo keeps rediscovering.
 */
export async function requireProjectsFolderForWorkspace(intent: WorkspaceIntent): Promise<FolderGateOutcome> {
  if (liveGate) {
    return liveGate.outcome;
  }

  const running = runFolderGate(intent, {
    refresh: refreshLocalFolderState,
    readState: () => localProjectState.get(),
    subscribeState: (listener) => localProjectState.subscribe(listener),
    ceilingMs: saving.folderGateCheckCeilingMs,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    open: (request) => folderGateRequest.set(request),
    close: () => folderGateRequest.set(null),
  });

  liveGate = running;

  try {
    return await running.outcome;
  } finally {
    liveGate = undefined;
  }
}

/** The panel's *Cancel* — the workspace is not opened at all. */
export function cancelFolderGate(): void {
  liveGate?.cancel();
}

/** USER GESTURE. Pick (or change) the projects folder and remember it for this account. Creates nothing in it. */
export async function chooseProjectsFolder(): Promise<boolean> {
  const owner = ownerKey();

  if (!isLocalFolderSupported() || !owner) {
    return false;
  }

  const picked = await pickParentFolder();

  if (!picked) {
    return false;
  }

  await saveParentHandle(owner, picked);
  parentHandle = picked;
  localProjectState.set({ kind: 'connected', folderName: picked.name, project: currentProjectStatus() });

  /*
   * A mount may be parked on the OLD folder's permission click. The new folder is open, so let it go:
   * `openFolderForProject` continues against the new parent.
   */
  releasePermissionGate();

  return true;
}

/** USER GESTURE. Re-grant this session's access to the remembered folder. */
export async function reconnectProjectsFolder(): Promise<boolean> {
  if (!parentHandle) {
    await refreshLocalFolderState();
  }

  if (!parentHandle) {
    return false;
  }

  const permission = await requestFolderPermission(parentHandle);
  await refreshLocalFolderState();

  return permission === 'granted';
}

/** Forget the folder. Nothing on disk is touched — it is the user's. */
export async function disconnectProjectsFolder(): Promise<void> {
  const owner = ownerKey();

  detachFolder();

  if (owner) {
    await clearParentHandle(owner);
  }

  parentHandle = undefined;
  localProjectState.set(isLocalFolderSupported() ? { kind: 'unset' } : { kind: 'unavailable' });
}

/* --------------------------------------------------------------------------- the permission gate */

/** Set while a mount waits for the click. */
let permissionGate: { resolve: () => void } | undefined;

/**
 * Hold the mount on a click. The browser will not re-grant folder access without a user gesture, so
 * the boot screen shows a button and the mount waits here for it. There is no way past it: a project never
 * opens without its folder, and the other way out of that screen leaves the page.
 */
function awaitFolderPermission(folderName: string): Promise<void> {
  return new Promise((resolve) => {
    permissionGate = { resolve };
    bootProgress.set({ step: 'disk-permission', folderName });
  });
}

/** Let a parked mount continue, now that the folder is open. */
function releasePermissionGate(): void {
  permissionGate?.resolve();
  permissionGate = undefined;
}

/**
 * The reconnect button — a user gesture, which is what `requestPermission` needs. Shared by the first-run
 * gate and the boot panel: whichever the user clicks, the same click re-grants access AND releases a
 * mount parked on it, so the two surfaces can never ask for the same click twice. A click the user declines
 * leaves the mount parked, with the same button still on screen.
 */
export async function grantFolderAccess(): Promise<boolean> {
  const granted = await reconnectProjectsFolder();

  if (granted) {
    releasePermissionGate();
  } else if (permissionGate) {
    toast.warn('Your project stays closed until this page may open your projects folder.');
  }

  return granted;
}

/* ------------------------------------------------------------------------------ project folders */

/**
 * The project's folder on disk, for the mount. May hold the mount on the permission gate.
 * @returns `undefined` when the projects folder is open and holds no folder for this project.
 * @throws When the projects folder is not open or cannot be read. "We could not look" is never reported as
 *   "there is nothing there": the mount would open the project without its files.
 */
export async function openFolderForProject(projectId: string): Promise<ProjectFolder | undefined> {
  if (active && active.projectId !== projectId) {
    detachFolder();
  }

  await refreshLocalFolderState();

  const state = localProjectState.get();

  if (state.kind === 'needs-permission') {
    await awaitFolderPermission(state.folderName);
  }

  if (localProjectState.get().kind !== 'connected' || !parentHandle) {
    throw new ProjectsFolderDeclinedError();
  }

  try {
    return await findProjectFolder(parentHandle, projectId, undefined, FOLDER_OPTIONS);
  } catch (error) {
    logger.error(`Could not look for project ${projectId} in ${parentHandle.name}`, error);
    throw new Error(`Your projects folder could not be read: ${(error as Error)?.message ?? 'unknown error'}`);
  }
}

/* ------------------------------------------------------------------- chats, facts and the list */

/**
 * The folder the user picked, when this browser is already allowed into it. Silent: it never prompts and never
 * holds a mount, so a page can call it on load. `undefined` = not connected; `localProjectState` says why.
 */
export async function openProjectsFolder(): Promise<LocalDirectoryHandle | undefined> {
  await refreshLocalFolderState();

  return localProjectState.get().kind === 'connected' ? parentHandle : undefined;
}

/** The projects in the projects folder; `undefined` when the folder is not open, which is not the same as empty. */
export async function listLocalProjects(): Promise<LocalProjectEntry[] | undefined> {
  const projectsFolder = await openProjectsFolder();

  return projectsFolder && listProjectEntries(projectsFolder);
}

/**
 * One project's folder, to read or write its chats and facts — open in the workspace or not. Silent like
 * `openProjectsFolder`; a mount uses `openFolderForProject`, which may ask for permission.
 * @returns `undefined` when the folder is not open or holds no such project.
 */
export async function findLocalProjectFolder(projectId: string): Promise<ProjectFolder | undefined> {
  if (active?.projectId === projectId) {
    return active.folder;
  }

  const projectsFolder = await openProjectsFolder();

  return projectsFolder && findProjectFolder(projectsFolder, projectId, undefined, FOLDER_OPTIONS);
}

/** Shown when something has to be kept in the project's folder and the folder cannot be reached. */
export const FOLDER_NOT_OPEN_MESSAGE = 'Your projects folder is not open. Reconnect it, then try again.';

/**
 * What the project's folder says about it: its name, first request and Git link.
 * @throws When the folder cannot be reached or its `project.json` is damaged. "We could not look" is never
 *   reported as "there is nothing there": an unreadable link must not look like an unlinked project.
 */
export async function readProjectFacts(projectId: string): Promise<LocalProjectData> {
  const folder = await findLocalProjectFolder(projectId);
  const facts = folder && (await readProjectData(folder));

  if (!facts) {
    throw new Error(FOLDER_NOT_OPEN_MESSAGE);
  }

  return facts;
}

/**
 * Change some of a project's facts, in its folder and then on screen. A key given as `undefined` is removed.
 * @throws When the folder cannot be reached or written. Nothing on screen changes then.
 */
export async function saveProjectFacts(projectId: string, patch: LocalProjectDataPatch): Promise<LocalProjectData> {
  const folder = await findLocalProjectFolder(projectId);

  if (!folder) {
    throw new Error(FOLDER_NOT_OPEN_MESSAGE);
  }

  const facts = await updateProjectData(folder, patch);

  if (active?.projectId === projectId) {
    projectFacts.set(facts);
  }

  return facts;
}

/** Read the open project's facts again: the dashboard may have renamed it while this page was away. */
export async function refreshProjectFacts(): Promise<void> {
  const opened = active;
  const facts = opened && (await readFactsOf(opened.folder));

  if (facts && active === opened) {
    projectFacts.set(facts);
  }
}

/**
 * A folder of the projects folder by its NAME, for an entry the list could not tie to a project (`unclaimed`).
 * @throws A `NotFoundError` when the folder has gone since it was listed.
 */
export async function openLocalFolderByName(folderName: string): Promise<ProjectFolder | undefined> {
  const projectsFolder = await openProjectsFolder();

  return projectsFolder && new ProjectFolder(await projectsFolder.getDirectoryHandle(folderName), FOLDER_OPTIONS);
}

/** Read the whole folder for a mount: the map every restore door speaks, plus the stamps. */
export async function readFolderForMount(
  folder: ProjectFolder,
): Promise<{ files: SerializedFileMap; index: DiskIndex }> {
  const tree = await folder.readTree({ withBytes: true });

  return { files: treeToSerializedFileMap(tree, WORK_DIR), index: tree.index };
}

/** Where the open project stands on disk, failures included: every place that sets the state has to keep them. */
function currentProjectStatus(): ProjectMirrorStatus | undefined {
  return active && { dirName: active.folder.name, ...active.mirror.status };
}

function publishProject(): void {
  const state = localProjectState.get();

  if (active && (state.kind === 'connected' || state.kind === 'needs-permission')) {
    localProjectState.set({ ...state, project: currentProjectStatus() });
  }
}

/**
 * The undo history of a project, open in the workspace or not.
 * @throws When its folder cannot be reached: "we could not look" is never "there is no history".
 */
export async function openUndoHistory(projectId: string): Promise<UndoHistory> {
  if (active?.projectId === projectId) {
    return active.history;
  }

  const folder = await findLocalProjectFolder(projectId);

  if (!folder) {
    throw new Error(FOLDER_NOT_OPEN_MESSAGE);
  }

  return UndoHistory.open(folder);
}

/**
 * Start mirroring the open project into its folder. `initialIndex` is what a disk mount just read, so
 * the replayed watcher events compare as identical rather than rewriting the project.
 */
export async function attachFolder(
  projectId: string,
  folder: ProjectFolder,
  initialIndex: DiskIndex = {},
): Promise<void> {
  detachFolder();

  const sandbox = await runtime();
  const facts = await readFactsOf(folder);
  const history = await UndoHistory.open(folder);
  let isFailing = false;

  const mirror = new LocalMirror(
    {
      sandbox,
      folder,
      excludeGlobs: MAP_EXCLUDE_GLOBS,
      isRestoreInFlight,
      history,
      onStatus: (status) => {
        publishProject();

        // LOUD, once until everything is written again — the "Not saved" bar stays for as long as it is not.
        if (status.error && !isFailing) {
          toast.error(`Could not write to your project folder — ${status.error}`);
        }

        isFailing = status.error !== undefined;
      },
    },
    initialIndex,
  );

  mirror.start();

  const stopPoll = startExternalChangePoll({
    folder,
    mirror,
    sandbox,
    history,
    isBusy: () => streamingState.get() || isRestoreInFlight(),
    isVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    onApplied: (diff) => {
      const n = diff.changed.length + diff.removed.length;
      logger.info(`Applied ${n} external change(s) from ${folder.name}`);
      toast.info(`${n} file${n === 1 ? '' : 's'} changed on disk — loaded into your project.`);
    },
    onError: (error) => logger.warn(`External change poll failed: ${(error as Error)?.message}`),
  });

  active = { projectId, folder, mirror, history, stopPoll };
  projectFacts.set(facts);
  publishProject();
  logger.info(`Project ${projectId} is mirrored to ${folder.name}`);
}

/** The facts of a folder being opened. A damaged file is reported and the project still opens: its files are fine. */
async function readFactsOf(folder: ProjectFolder): Promise<LocalProjectData | undefined> {
  try {
    return await readProjectData(folder);
  } catch (error) {
    logger.error(`Could not read the details of ${folder.name}`, error);
    toast.error((error as Error)?.message ?? `Could not read the details of ${folder.name}.`, { autoClose: false });

    return undefined;
  }
}

/**
 * Stop writing to the open project's folder. Called before the workspace is filled with ANOTHER project's
 * files: while a folder is attached, every file that changes in the workspace is written to it. What could not be
 * written goes with it, and never into the next project's folder.
 */
export function detachFolder(): void {
  if (!active) {
    return;
  }

  if (active.mirror.status.failed > 0) {
    logger.error(`${active.folder.name} was closed with changes that could not be written`, active.mirror.status);
  }

  active.stopPoll();
  active.mirror.stop();
  active = undefined;
  projectFacts.set(undefined);

  const state = localProjectState.get();

  if (state.kind === 'connected' || state.kind === 'needs-permission') {
    localProjectState.set({ kind: state.kind, folderName: state.folderName });
  }
}

/** Project-relative paths of every FILE the store currently holds. */
async function storeFilePaths(): Promise<string[]> {
  return Object.entries((await workbench()).files.get())
    .filter(([, dirent]) => dirent?.type === 'file')
    .map(([key]) => toProjectRelativePath(key));
}

/** What a new project's folder is told about it. */
export type NewProjectFacts = Omit<LocalProjectData, 'version' | 'projectId'>;

/** The folder of a project being made, from its registration until its files are complete. */
export interface NewProjectFolder {
  /** Add what became known after the registration, e.g. the platform of a cloned repository. */
  update: (patch: LocalProjectDataPatch) => Promise<void>;

  /** Write the project's own files. Rejects when one of them cannot be written. */
  write: (files: ProjectFiles) => Promise<void>;

  /** Every file is there: the project is whole from here. Never rejects; a mark that stays is checked on open. */
  markComplete: () => Promise<void>;

  /** Undo a creation that failed: the folder goes, with everything in it. Never rejects. */
  discard: () => Promise<void>;
}

/**
 * Give a project its folder and its details, right after the server registered it and before any of its files
 * exist. The folder is the project's only home: once it is there, a closed tab can no longer lose the project.
 * @param facts - Its name, template and first request, with `unfinishedFiles` saying where its files come from.
 * @throws When the folder cannot be made or written. Nothing is left on the disk then.
 */
export async function createFolderForNewProject(projectId: string, facts: NewProjectFacts): Promise<NewProjectFolder> {
  await refreshLocalFolderState();

  if (localProjectState.get().kind !== 'connected' || !parentHandle) {
    throw new Error(FOLDER_NOT_OPEN_MESSAGE);
  }

  const parent = parentHandle;
  const data: LocalProjectData = { version: PROJECT_DATA_VERSION, projectId, ...facts };
  const folder = await createProjectFolder(parent, projectId, facts.name, FOLDER_OPTIONS, (created) =>
    writeProjectData(created, data),
  );

  logger.info(`Project ${projectId} has its folder ${folder.name}`);

  return {
    update: async (patch) => {
      await updateProjectData(folder, patch);
    },
    write: (files) => writeProjectFiles(folder, files),
    markComplete: () => markProjectComplete(folder),
    discard: async () => {
      try {
        if (active?.projectId === projectId) {
          detachFolder();
        }

        await queueProjectWrite(folder, () => removeProjectFolder(parent, folder.name, projectId));
      } catch (error) {
        logger.error(`Could not remove the folder of the project that was not created: ${folder.name}`, error);
      }
    },
  };
}

/**
 * Say that a project has all its files. Never rejects: they ARE there, and a mark that could not be removed only
 * makes the next open check them again.
 */
export async function markProjectComplete(folder: ProjectFolder): Promise<void> {
  try {
    await updateProjectData(folder, { unfinishedFiles: undefined });
  } catch (error) {
    logger.error(`Could not mark the files of ${folder.name} as complete`, error);
  }
}

/**
 * Make sure the open project is mirrored into its folder: after creation, after an import, and after a mount that
 * came from this browser's copy. Then everything the store holds is written. Never throws: a failure is shown.
 *
 * @param name - What to call a project that has files here and no folder any more. A project whose folder is
 *   missing AND whose workspace is empty gets none: there is nothing to keep, and it would look like a project.
 */
export async function ensureFolderForProject(projectId: string, name?: string): Promise<void> {
  /*
   * Two doors can call this for one project at the same moment. Two creations racing past `findProjectFolder`
   * before either has written its marker would produce `<slug>` AND `<slug>-2`, so the second caller joins.
   */
  const running = ensuring.get(projectId);

  if (running || active?.projectId === projectId) {
    await running;

    return;
  }

  const work = ensureFolderNow(projectId, name).finally(() => ensuring.delete(projectId));
  ensuring.set(projectId, work);
  await work;
}

const ensuring = new Map<string, Promise<void>>();

async function ensureFolderNow(projectId: string, name: string | undefined): Promise<void> {
  await refreshLocalFolderState();

  if (localProjectState.get().kind !== 'connected' || !parentHandle) {
    logger.error(`Project ${projectId} has no folder: the projects folder is not open`);
    toast.error(`Your project is not saved on this computer. ${FOLDER_NOT_OPEN_MESSAGE}`, { autoClose: false });

    return;
  }

  try {
    const existing = await findProjectFolder(parentHandle, projectId, name, FOLDER_OPTIONS);

    if (!existing && (await storeFilePaths()).length === 0) {
      logger.error(`Project ${projectId} has no folder and no files, so no folder was made for it`);
      return;
    }

    const folder = existing ?? (await createFolderForOlderProject(parentHandle, projectId, name));

    // What is on the disk now is known, so the watch for outside changes does not report it as new.
    const { index } = await folder.readTree({ withBytes: false });

    await attachFolder(projectId, folder, index);
    await active!.mirror.syncAll(await storeFilePaths());
  } catch (error) {
    logger.error(`Could not put project ${projectId} on disk`, error);
    toast.error(
      `Could not write your project to ${parentHandle.name}: ${(error as Error)?.message ?? 'unknown error'}`,
    );
  }
}

/** What a project is called when nothing on this computer remembers its name. */
const RECOVERED_PROJECT_NAME = 'Recovered project';

/** A folder for a project whose files are only in this browser, with the little that is known about it. */
function createFolderForOlderProject(
  parent: LocalDirectoryHandle,
  projectId: string,
  name = RECOVERED_PROJECT_NAME,
): Promise<ProjectFolder> {
  return createProjectFolder(parent, projectId, name, FOLDER_OPTIONS, (folder) =>
    writeProjectData(folder, {
      version: PROJECT_DATA_VERSION,
      projectId,
      name,
      templateId: '',
      createdAt: new Date().toISOString(),
    }),
  );
}

/**
 * USER GESTURE. Write now what could not be written. Asks for access first: the browser may have taken it back while
 * the project was open, and gives it again only inside a click.
 */
export async function writeProjectAgain(): Promise<void> {
  if (!active) {
    return;
  }

  await reconnectProjectsFolder();
  await active?.mirror.retryNow();
}

/** The ⋯ menu's "Reload from disk": pull external edits in now, or re-read the whole folder. */
export async function reloadFromDisk(): Promise<void> {
  if (!active) {
    toast.info('This project is not in your projects folder.');
    return;
  }

  try {
    const { folder, mirror, history } = active;
    const diff = await applyExternalChanges({ folder, mirror, history, sandbox: await runtime() });
    const n = diff.changed.length + diff.removed.length;
    const unsaved = active?.mirror.status.failed ?? 0;

    if (unsaved > 0) {
      toast.warn(
        `${unsaved} change${unsaved === 1 ? ' is' : 's are'} not saved in the folder yet, so what is on screen was kept.`,
      );

      return;
    }

    toast.success(
      n === 0
        ? 'Your project already matches the folder on disk.'
        : `Loaded ${n} change${n === 1 ? '' : 's'} from disk.`,
    );
  } catch (error) {
    toast.error(`Could not reload from disk: ${(error as Error)?.message ?? 'unknown error'}`);
  }
}

/** Is the open project mirrored right now? (The menu item is offered only when this is true.) */
export function isProjectOnDisk(projectId: string | undefined): boolean {
  return active !== undefined && active.projectId === projectId;
}
