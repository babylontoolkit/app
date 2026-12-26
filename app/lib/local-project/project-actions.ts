/**
 * What can be done to a whole project folder: use, duplicate, rename, delete (SPEC §4.1, §4.5.4d).
 *
 * Components only call these and show the answer. Each one re-reads the folder it was given by NAME and
 * checks its marker before touching anything, because the list on screen may be minutes old and the folder
 * is open to the user's own file manager.
 *
 * ## Two places, kept together
 *
 * A project is a folder here and a small record on the server. Creating registers first and undoes the
 * registration when the disk part fails. Deleting lets the server settle the bill and remove its record
 * first, and only then touches the folder: a refusal leaves everything as it was.
 */
import { IMPORT_ORIGIN, IMPORT_TEMPLATE_ID } from '~/lib/registry/import-origin';
import {
  backendSettingsTextForCopy,
  parseProjectBackendSettings,
  PROJECT_BACKEND_SETTINGS_PATH,
} from '~/lib/game-backend/project-settings';
import { detectPlatformFromFiles } from '~/lib/registry/platforms';
import { ApiError, createProject, deleteProject, MAX_PROJECT_NAME_LENGTH } from '~/lib/persistence/projects';
import { createScopedLogger } from '~/utils/logger';
import { MAX_FILES } from '~/utils/fileUtils';
import { detectProjectCommands } from '~/utils/projectCommands';
import { ALREADY_RUNNING, runExclusive, runInTurn } from './action-lock';
import { buildProjectMarker } from './dir-name';
import { findFreeFolderName, FolderTooLargeError, ProjectFolder, removeProjectFolder } from './fsa-store';
import {
  detachFolder,
  isProjectOnDisk,
  localProjectState,
  openLocalFolderByName,
  openProjectsFolder,
  refreshProjectFacts,
} from './index';
import { forgetProjectInBrowser } from './forget-project';
import { readProjectData, updateProjectData, writeProjectData } from './project-data';
import { unfinishedFilesOf, type LocalProjectData, type LocalProjectEntry } from './project-format';
import { listProjectEntries } from './project-list';
import { knownOwnership, rememberOwnership } from './project-ownership';
import { takeGameOffline } from './published-game';
import { refreshProjectLibrary } from './project-library';
import { askOrRestoreOwnership } from './restore-project';
import type { LocalDirectoryHandle } from './types';
import { queueProjectWrite } from './write-queue';

const logger = createScopedLogger('project-actions');

/** Why an action did not run. `message` is the sentence to show; the reason is for the caller's logic. */
export type RefusalReason =
  | 'folder-closed'
  | 'folder-missing'
  | 'not-this-project'
  | 'not-owned'
  | 'cannot-run'
  | 'incomplete'
  | 'server'
  | 'disk'
  | 'invalid-name';

export interface ActionRefusal {
  status: 'refused';
  reason: RefusalReason;
  message: string;
}

/** The same action is already running, in this tab or another one. */
export interface ActionBusy {
  status: 'busy';
  message: string;
}

export type ActionResult<Done extends object = object> = ({ status: 'done' } & Done) | ActionRefusal | ActionBusy;

/** Never copied: both are rebuilt or belong to the original only. `.btk/` is left out by `ProjectFolder` itself. */
const NOT_COPIED = ['node_modules', '.git'];

/** Files copied at the same time. */
const COPY_BATCH_SIZE = 8;

/** How long *Duplicate* waits for the open project's last edits to reach the disk. */
const PENDING_WRITES_TIMEOUT_MS = 10_000;

const PACKAGE_FILE = 'package.json';

const BUSY: ActionBusy = { status: 'busy', message: 'This is already running. Give it a moment to finish.' };

/** An action's own refusal, thrown from the middle of it and turned into its result at the door. */
class ActionRefusedError extends Error {
  constructor(
    readonly reason: RefusalReason,
    message: string,
  ) {
    super(message);
    this.name = 'ActionRefusedError';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The server's own sentence, or one that says it could not be reached. */
function serverMessage(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'We could not reach the server. Check your connection and try again.';
}

function toRefusal(folderName: string, error: unknown): ActionRefusal {
  if (error instanceof ActionRefusedError) {
    return { status: 'refused', reason: error.reason, message: error.message };
  }

  logger.error(`The action on "${folderName}" failed`, error);

  return { status: 'refused', reason: 'disk', message: `Something went wrong on your disk: ${messageOf(error)}` };
}

/** Run one action on one folder: exclusively, with its refusals as results, then refresh the lists. */
async function runAction<Done extends object>(
  folderName: string,
  work: () => Promise<ActionResult<Done>>,
): Promise<ActionResult<Done>> {
  const result = await runExclusive(folderName, work).catch((error: unknown) => toRefusal(folderName, error));

  if (result === ALREADY_RUNNING) {
    return BUSY;
  }

  await refreshProjectLibrary();

  return result;
}

async function requireProjectsFolder(): Promise<LocalDirectoryHandle> {
  const projectsFolder = await openProjectsFolder();

  if (!projectsFolder) {
    throw new ActionRefusedError('folder-closed', 'Open your projects folder first.');
  }

  return projectsFolder;
}

/** The folder as it is listed now, never as it was when the user looked at it. */
async function requireEntry(folderName: string): Promise<LocalProjectEntry> {
  const entries = await listProjectEntries(await requireProjectsFolder());
  const entry = entries.find((candidate) => candidate.folderName === folderName);

  if (!entry) {
    throw new ActionRefusedError('folder-missing', `"${folderName}" is not in your projects folder any more.`);
  }

  return entry;
}

async function requireFolder(folderName: string): Promise<ProjectFolder> {
  const folder = await openLocalFolderByName(folderName);

  if (!folder) {
    throw new ActionRefusedError('folder-closed', 'Open your projects folder first.');
  }

  return folder;
}

/** A listed project of this account. Refuses another account's, and an owner nobody could confirm. */
async function requireOwnProject(folderName: string): Promise<LocalProjectData> {
  const entry = await requireEntry(folderName);

  if (entry.kind !== 'project') {
    throw new ActionRefusedError('not-this-project', `"${folderName}" is not one of your projects.`);
  }

  const { projectId } = entry.data;
  const known = knownOwnership(projectId);
  const ownership = known?.status === 'owned' ? known : await askOrRestoreOwnership(entry);

  if (ownership.status === 'unknown') {
    throw new ActionRefusedError(
      'server',
      'We could not check that this project is yours. Check your connection and try again.',
    );
  }

  if (ownership.status === 'not-owned') {
    throw new ActionRefusedError('not-owned', `"${folderName}" belongs to another account. Use it as a copy first.`);
  }

  return entry.data;
}

/** Confirm, right before opening a project, that this folder still holds one of this account's. */
export async function confirmOwnProject(
  folderName: string,
): Promise<{ status: 'done'; projectId: string } | ActionRefusal> {
  try {
    const { projectId } = await requireOwnProject(folderName);

    return { status: 'done', projectId };
  } catch (error) {
    return toRefusal(folderName, error);
  }
}

/** What helps a folder import that was cut off: the page cannot read the picked folder again, so opening it does not. */
const IMPORT_AGAIN = 'Delete it, then import the original folder again.';

/**
 * Refuse to copy a project whose first files were never all written: the copy would look complete, and nothing
 * would ever finish it.
 * @param howToFinish - What to do when the missing files can still be had.
 */
function requireComplete(folderName: string, data: LocalProjectData, howToFinish: string): void {
  const source = unfinishedFilesOf(data);

  if (source) {
    throw new ActionRefusedError(
      'incomplete',
      `"${folderName}" is missing some of its files, because making it was interrupted. ` +
        (source.from === 'folder' ? IMPORT_AGAIN : howToFinish),
    );
  }
}

/* -------------------------------------------------------------------------------- registering a project */

type NewProjectFacts = Omit<LocalProjectData, 'version' | 'projectId' | 'createdAt'>;

/**
 * Register a project that brings its own files, then let `writeToDisk` give it its folder. When that fails
 * the registration is undone, so there is never a record without a folder.
 */
export async function registerThen(
  facts: NewProjectFacts,
  writeToDisk: (data: LocalProjectData) => Promise<void>,
): Promise<LocalProjectData> {
  const project = await createProject({
    templateId: IMPORT_TEMPLATE_ID,
    platform: facts.platform,
    origin: IMPORT_ORIGIN,
  }).catch((error: unknown) => {
    throw new ActionRefusedError('server', serverMessage(error));
  });

  const data: LocalProjectData = { version: 1, projectId: project.id, createdAt: project.createdAt, ...facts };

  rememberOwnership(project.id, { status: 'owned' });

  try {
    await writeToDisk(data);
  } catch (error) {
    await deleteProject(project.id).catch((cleanupError: unknown) =>
      logger.error(`Could not undo the registration of ${project.id}`, cleanupError),
    );
    rememberOwnership(project.id, { status: 'not-owned' });

    throw error;
  }

  return data;
}

/* ------------------------------------------------------------------------------------ use this project */

/** Refuse a folder that could be registered but never opened or started here, before anything is written. */
async function requireRunnable(folder: ProjectFolder): Promise<string[]> {
  let filePaths: string[];

  try {
    filePaths = Object.keys((await folder.readTree({ withBytes: false })).index);
  } catch (error) {
    if (error instanceof FolderTooLargeError) {
      throw new ActionRefusedError(
        'cannot-run',
        `"${folder.name}" has more than ${MAX_FILES.toLocaleString()} files, which is more than a project can have here. Nothing was changed.`,
      );
    }

    throw error;
  }

  if (!(await hasStartScript(folder))) {
    throw new ActionRefusedError(
      'cannot-run',
      `"${folder.name}" cannot run here: its ${PACKAGE_FILE} has no "dev", "start" or "preview" script to start it with. Add one and try again. Nothing was changed.`,
    );
  }

  return filePaths;
}

/** The importer's own rule for "is there a script to start it with", asked of this folder's `package.json`. */
async function hasStartScript(folder: ProjectFolder): Promise<boolean> {
  const manifest = await folder.readText(PACKAGE_FILE);

  if (!manifest) {
    return false;
  }

  // Only the start command is read; `nativeAddons` decides how packages are installed.
  const commands = await detectProjectCommands([{ path: PACKAGE_FILE, content: manifest }], { nativeAddons: true });

  return Boolean(commands.startCommand);
}

/** Give a folder its new identity. The marker goes last: until then the folder is still what it was. */
async function claimFolder(folder: ProjectFolder, data: LocalProjectData): Promise<void> {
  const previous = await readProjectData(folder);

  await writeProjectData(folder, data);

  try {
    await folder.writeMarker(buildProjectMarker(data.projectId, data.name, new Date(data.createdAt)));
  } catch (error) {
    if (previous) {
      await writeProjectData(folder, previous).catch((restoreError: unknown) =>
        logger.error(`Could not put back the details of "${folder.name}"`, restoreError),
      );
    }

    throw error;
  }
}

/**
 * *Use this project*: make a folder that is already in the projects folder a project of this account.
 *
 * Its files are not touched and its chats stay. It gets a new id and fresh facts: no repository link and no
 * published game, since those belong to whoever it came from. Free, like any import.
 */
export function useThisProject(folderName: string): Promise<ActionResult<{ projectId: string }>> {
  return runAction(folderName, async () => {
    const entry = await requireEntry(folderName);

    if (entry.kind === 'unreadable') {
      throw new ActionRefusedError('disk', `"${folderName}" could not be read: ${entry.message}`);
    }

    if (entry.kind === 'project') {
      const ownership = await askOrRestoreOwnership(entry);

      // Another tab was faster: the folder is this account's project already.
      if (ownership.status === 'owned') {
        return { status: 'done', projectId: entry.data.projectId };
      }

      if (ownership.status === 'unknown') {
        throw new ActionRefusedError('server', 'We could not reach the server. Check your connection and try again.');
      }

      requireComplete(folderName, entry.data, 'Open it once with the account it belongs to, then use it here.');
    }

    const folder = await requireFolder(folderName);
    const filePaths = await requireRunnable(folder);
    const previous = entry.kind === 'project' ? entry.data : undefined;

    const { projectId } = await registerThen(
      {
        name: (previous?.name || folderName).slice(0, MAX_PROJECT_NAME_LENGTH),
        platform: detectPlatformFromFiles(filePaths),
        templateId: previous?.templateId || IMPORT_TEMPLATE_ID,
        ...(previous?.remixedFrom ? { remixedFrom: previous.remixedFrom } : {}),
      },
      (data) => claimFolder(folder, data),
    );

    return { status: 'done', projectId };
  });
}

/* ------------------------------------------------------------------------------------------- duplicate */

/** Wait until the open project's last edits are on the disk, or the copy would miss them. */
async function waitForPendingWrites(projectId: string): Promise<void> {
  if (!isProjectOnDisk(projectId)) {
    return;
  }

  const openProject = () => {
    const state = localProjectState.get();

    return state.kind === 'connected' ? state.project : undefined;
  };

  await new Promise<void>((resolve, reject) => {
    const stop = localProjectState.listen(() => finishWhenWritten());

    const refuse = (message: string): void => {
      clearTimeout(timer);
      stop();
      reject(new ActionRefusedError('disk', message));
    };

    const timer = setTimeout(
      () => refuse('This project is still being written to your disk. Try again in a moment.'),
      PENDING_WRITES_TIMEOUT_MS,
    );

    const finishWhenWritten = (): void => {
      const project = openProject();

      if (project?.error) {
        refuse(`Some changes of this project could not be saved, so they cannot be copied yet. ${project.error}`);
      } else if (!project?.pending) {
        clearTimeout(timer);
        stop();
        resolve();
      }
    };

    finishWhenWritten();
  });
}

/** Create a folder in the projects folder with a name nothing there uses yet: `kart-racer-copy`, `kart-racer-copy-2` … */
export function createFreeFolder(
  projectsFolder: LocalDirectoryHandle,
  projectName: string,
): Promise<LocalDirectoryHandle> {
  // In turn, because two copies choosing a name at the same moment would be written into one folder.
  return runInTurn('folder-names', () => createFreeFolderNow(projectsFolder, projectName));
}

async function createFreeFolderNow(
  projectsFolder: LocalDirectoryHandle,
  projectName: string,
): Promise<LocalDirectoryHandle> {
  const freeName = await findFreeFolderName(projectsFolder, projectName);

  if (!freeName) {
    throw new ActionRefusedError('disk', `There is no free folder name left for "${projectName}".`);
  }

  return projectsFolder.getDirectoryHandle(freeName, { create: true });
}

/** Copy every file byte for byte, empty folders included. The marker and `.btk/` are not part of the tree. */
async function copyFiles(source: ProjectFolder, destination: ProjectFolder): Promise<void> {
  const tree = await source.readTree({ withBytes: false });

  // A linked worktree has `.git` as a FILE, which points at the original's history.
  const copied = Object.keys(tree.index).filter((path) => path.split('/').pop() !== '.git');

  // `package.json` last: without it an unfinished copy is not listed as a project.
  const filePaths = [...copied.filter((path) => path !== PACKAGE_FILE), PACKAGE_FILE].filter(
    (path) => path in tree.index,
  );

  for (const directory of tree.directories) {
    await destination.mkdir(directory);
  }

  for (let i = 0; i < filePaths.length; i += COPY_BATCH_SIZE) {
    const batch = filePaths.slice(i, i + COPY_BATCH_SIZE);
    await Promise.all(batch.map((path) => copyFile(source, destination, path)));
  }
}

async function copyFile(source: ProjectFolder, destination: ProjectFolder, path: string): Promise<void> {
  const bytes = await source.readFile(path);

  if (!bytes) {
    throw new ActionRefusedError('disk', `"${path}" was removed while the project was being copied. Try again.`);
  }

  await destination.writeFile(path, bytes);
}

/**
 * Which Game Backend a duplicate gets (supabase-game-backend D38): `none` — the copy starts without one; `same` —
 * the copy shares the original's backend, game ID, players and data (for example a test copy).
 */
export type DuplicateBackendChoice = 'none' | 'same';

/** The sentence shown when a copy that was meant to share the backend could not be linked to it. */
export const BACKEND_LINK_FAILED_MESSAGE = 'The copy was made without the backend; open it and set one up.';

/**
 * Whether a project's committed Game Backend settings name a Supabase project, so *Duplicate* has to ask which
 * backend the copy gets. Changes nothing.
 * @param folderName - The project's folder in the projects folder.
 * @returns `true` when `src/config/game-backend.json` has a `supabaseRef`; `false` without one or when unreadable.
 */
export async function projectHasBackend(folderName: string): Promise<boolean> {
  try {
    const folder = await openLocalFolderByName(folderName);
    const settingsText = folder ? await folder.readText(PROJECT_BACKEND_SETTINGS_PATH) : undefined;

    return parseProjectBackendSettings(settingsText).supabaseRef !== null;
  } catch (error) {
    logger.warn(`Could not read the backend settings of "${folderName}"`, error);
    return false;
  }
}

/**
 * Empties a copy's settings file of the original's Game Backend and game key, so the copy has neither. The file
 * stays (the game imports it), with the original's switch and listed leaderboards.
 * @param folder - The copy's folder.
 */
async function emptyBackendSettings(folder: ProjectFolder): Promise<void> {
  const settingsText = await folder.readText(PROJECT_BACKEND_SETTINGS_PATH);

  if (settingsText !== undefined) {
    await folder.writeFile(PROJECT_BACKEND_SETTINGS_PATH, backendSettingsTextForCopy(settingsText));
  }
}

/**
 * Asks the server to give the copy's record the original's backend (`link-copy`). Never throws.
 * @param copyProjectId - The new project.
 * @param sourceProjectId - The project it was copied from.
 * @returns `true` when the server linked it.
 */
async function linkCopyToBackend(copyProjectId: string, sourceProjectId: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(copyProjectId)}/backend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'link-copy', sourceProjectId }),
    });

    return response.ok;
  } catch (error) {
    logger.warn('Could not link the copy to the original backend', error);
    return false;
  }
}

/**
 * Copy a project into a new folder beside it, as a new project of its own.
 *
 * Files are copied byte for byte. Left behind: installed packages, Git history, the chats, the repository
 * link and the published game. Free, like any import. The Game Backend follows `backendChoice`: with `none` the
 * copy's settings file is emptied of it; with `same` it is kept and the server links the copy's record to the original's
 * backend — when that is refused the file is emptied too and the result says `backendLinkFailed`.
 * @param folderName - The original's folder.
 * @param backendChoice - Which backend the copy gets; `none` by default.
 * @returns The copy, or why there is none.
 */
export function duplicateProject(
  folderName: string,
  backendChoice: DuplicateBackendChoice = 'none',
): Promise<ActionResult<{ projectId: string; folderName: string; name: string; backendLinkFailed: boolean }>> {
  return runAction(folderName, async () => {
    const original = await requireOwnProject(folderName);

    requireComplete(folderName, original, 'Open it first, so they can be added, then duplicate it.');
    await waitForPendingWrites(original.projectId);

    const projectsFolder = await requireProjectsFolder();
    const copyOptions = { isExcludedDir: (name: string) => NOT_COPIED.includes(name) };
    const source = new ProjectFolder(await projectsFolder.getDirectoryHandle(folderName), copyOptions);
    const name = `${original.name.slice(0, MAX_PROJECT_NAME_LENGTH - ' copy'.length)} copy`;

    // Filled inside the registration callback; an object, because a `let` set in a callback reads as never set.
    const made: { folder: ProjectFolder | null } = { folder: null };

    const { projectId } = await registerThen(
      {
        name,
        platform: original.platform,
        templateId: original.templateId,
        ...(original.remixedFrom ? { remixedFrom: original.remixedFrom } : {}),
      },
      async (data) => {
        const destination = new ProjectFolder(await createFreeFolder(projectsFolder, name), copyOptions);
        made.folder = destination;

        try {
          await copyFiles(source, destination);

          if (backendChoice === 'none') {
            await emptyBackendSettings(destination);
          }

          await writeProjectData(destination, data);

          // Last, so a copy cut short by a closed tab never looks like a finished project.
          await destination.writeMarker(buildProjectMarker(data.projectId, name, new Date(data.createdAt)));
        } catch (error) {
          await projectsFolder.removeEntry(destination.name, { recursive: true }).catch((cleanupError: unknown) => {
            logger.error(`Could not remove the unfinished copy "${destination.name}"`, cleanupError);
          });
          throw error;
        }
      },
    );

    const copy = made.folder;
    const backendLinkFailed =
      backendChoice === 'same' && copy !== null && !(await linkCopyToBackend(projectId, original.projectId));

    if (backendLinkFailed && copy) {
      await emptyBackendSettings(copy);
    }

    return { status: 'done', projectId, folderName: copy?.name ?? '', name, backendLinkFailed };
  });
}

/* ---------------------------------------------------------------------------------------------- rename */

/** Change a project's name. Only its details in the folder change; the folder keeps its own name. */
export function renameProjectFolder(folderName: string, name: string): Promise<ActionResult<{ name: string }>> {
  return runAction(folderName, async () => {
    const trimmed = name.trim();

    if (!trimmed || trimmed.length > MAX_PROJECT_NAME_LENGTH) {
      throw new ActionRefusedError(
        'invalid-name',
        `A project name has 1 to ${MAX_PROJECT_NAME_LENGTH} characters. Nothing was changed.`,
      );
    }

    await requireOwnProject(folderName);
    await updateProjectData(await requireFolder(folderName), { name: trimmed });

    // The header shows the open project's name from memory.
    await refreshProjectFacts();

    return { status: 'done', name: trimmed };
  });
}

/* ---------------------------------------------------------------------------------------------- delete */

/** What the confirmation has to say before a project is deleted. */
export interface DeletePreview {
  projectId: string;
  folderName: string;
  name: string;

  /** The folder has a Git repository in it, whose unpushed work would be lost with it. */
  hasGit: boolean;

  /** The public game this folder says it was published to, when there is one. */
  shareId?: string;
}

/** Read what deleting this project would remove. Changes nothing. */
export async function inspectProjectForDelete(
  folderName: string,
): Promise<{ status: 'done'; preview: DeletePreview } | ActionRefusal> {
  try {
    const { projectId, name, publishedShareId: shareId } = await requireOwnProject(folderName);
    const projectsFolder = await requireProjectsFolder();
    const hasGit = await containsEntry(await projectsFolder.getDirectoryHandle(folderName), '.git');

    return { status: 'done', preview: { projectId, folderName, name, hasGit, ...(shareId ? { shareId } : {}) } };
  } catch (error) {
    return toRefusal(folderName, error);
  }
}

async function containsEntry(directory: LocalDirectoryHandle, wantedName: string): Promise<boolean> {
  for await (const [name] of directory.entries()) {
    if (name === wantedName) {
      return true;
    }
  }

  return false;
}

export interface DeleteRequest {
  /** From `inspectProjectForDelete`: exactly what the user confirmed. */
  preview: DeletePreview;

  /** The *Also take the game offline* tick. */
  takeOffline: boolean;
}

/** `partly-done`: the project is gone for good, but its game or its folder is not. `message` says what is left. */
export type DeleteResult =
  | ActionResult<{ wasOpen: boolean }>
  | { status: 'partly-done'; message: string; wasOpen: boolean };

/**
 * Delete a project: the server's record (which settles the bill first), then the game if asked, then the folder.
 *
 * The server's refusal changes nothing at all. After its agreement there is no way back, so a later step that
 * fails does not stop the others: what is left is named, with where to finish it. A game that is still online
 * needs no folder for that, because *Published games* lists it from the server.
 *
 * Trying again after an answer that got lost is safe: a record or a game that is already gone counts as done.
 */
export async function deleteProjectFolder({ preview, takeOffline }: DeleteRequest): Promise<DeleteResult> {
  const { folderName, projectId, shareId } = preview;
  const leftovers: string[] = [];

  const result = await runAction<{ wasOpen: boolean }>(folderName, async () => {
    const current = await requireOwnProject(folderName);

    if (current.projectId !== projectId) {
      throw new ActionRefusedError(
        'not-this-project',
        `"${folderName}" holds a different project now. Nothing was deleted.`,
      );
    }

    await deleteServerRecord(projectId);

    if (takeOffline && shareId) {
      try {
        await takeGameOffline({ shareId });
      } catch (error) {
        logger.error(`Project ${projectId} is deleted, but its game ${shareId} is still online`, error);
        leftovers.push(
          'Its game is still online, and anyone with the link can play it. Take it offline under Published games on your dashboard.',
        );
      }
    }

    const wasOpen = isProjectOnDisk(projectId);

    // The mirror first: it would write the open project's files back into the folder.
    if (wasOpen) {
      detachFolder();
    }

    rememberOwnership(projectId, { status: 'not-owned' });

    try {
      await removeFolderFromDisk(folderName, projectId);
    } catch (error) {
      logger.error(`Project ${projectId} is deleted, but its folder "${folderName}" is still there`, error);
      leftovers.push(
        `Its folder "${folderName}" could not be removed from your disk (${messageOf(error)}). You can delete it yourself from your projects folder.`,
      );
    }

    await forgetProjectInBrowser(projectId);

    return { status: 'done', wasOpen };
  });

  if (result.status === 'done' && leftovers.length > 0) {
    return {
      status: 'partly-done',
      message: ['The project was deleted from your account.', ...leftovers].join(' '),
      wasOpen: result.wasOpen,
    };
  }

  return result;
}

async function deleteServerRecord(projectId: string): Promise<void> {
  try {
    await deleteProject(projectId);
  } catch (error) {
    const isAlreadyGone = error instanceof ApiError && error.statusCode === 404;

    if (!isAlreadyGone) {
      // Without an answer the server may have done it, so only this computer can be spoken for.
      const unchanged = error instanceof ApiError ? 'Nothing was deleted.' : 'Your folder was not touched.';

      throw new ActionRefusedError('server', `${serverMessage(error)} ${unchanged}`);
    }
  }
}

/** Remove the project's folder after its last write. Only a folder that still carries its marker goes. */
async function removeFolderFromDisk(folderName: string, projectId: string): Promise<void> {
  const projectsFolder = await requireProjectsFolder();
  const folder = await requireFolder(folderName);

  await queueProjectWrite(folder, () => removeProjectFolder(projectsFolder, folderName, projectId));
}
