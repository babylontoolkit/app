/**
 * "Is the render really on the user's computer?" — and, once it is, telling the server (SPEC §4.16).
 *
 * The server holds a render's prompt only until this module confirms the file is saved. So the check looks at
 * the DISK, not at the write into the running project: the folder copy is made a moment later by the mirror,
 * and it can fail. A render that is not found there is simply not reported — the server then keeps the record
 * whole, and the Media panel can still save the file again.
 *
 * The report itself can be lost too (a closed tab, no network). The next time the project opens,
 * `resumePendingMediaTasks` hands every finished, unreported render back to this module.
 */
import { findProjectFolder } from '~/lib/local-project/fsa-store';
import {
  isLocalFolderSupported,
  loadParentHandle,
  ownerKeyFor,
  queryFolderPermission,
} from '~/lib/local-project/handles';
import type { DiskFileStamp, LocalDirectoryHandle } from '~/lib/local-project/types';
import { localViewerStore } from '~/lib/persistence/local-owner';
import { projectId as openProjectId } from '~/lib/persistence/useChatHistory';
import { isRestoreInFlight } from '~/lib/stores/restore-flag';
import { workbenchStore } from '~/lib/stores/workbench';
import { WORK_DIR } from '~/utils/constants';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('saved-renders');

/** A finished render whose file should be on the user's side. */
export interface RenderToCheck {
  taskId: string;

  /** Project-relative path of the file. */
  destPath: string;

  /** The size just written, so a half-written file never counts. Absent for a render saved in an earlier visit. */
  byteSize?: number;
}

/**
 * The folder the user keeps projects in: the open folder; `none` when this browser has none, so the project
 * itself is the only place a file can be; `unreachable` when there is one we may not read right now.
 */
export type ProjectsFolderAccess = LocalDirectoryHandle | 'none' | 'unreachable';

export interface SavedRendersDeps {
  fetchImpl?: typeof fetch;
  projectsFolder?: () => Promise<ProjectsFolderAccess>;

  /** The files of the project on screen, asked only when there is no projects folder. Undefined until it has loaded. */
  openProjectHas?: (projectId: string) => ((destPath: string) => boolean) | undefined;
  wait?: (milliseconds: number) => Promise<void>;
}

/** Where a project's files are kept, as one question: is this render there, whole? */
type SavedCheck = (render: RenderToCheck) => Promise<boolean>;

/** Pauses before each look — about a minute in all; the mirror normally needs well under a second. */
const LOOK_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

async function currentProjectsFolder(): Promise<ProjectsFolderAccess> {
  if (!isLocalFolderSupported()) {
    return 'none';
  }

  const owner = ownerKeyFor(localViewerStore.get());

  if (!owner) {
    return 'unreachable';
  }

  const parent = await loadParentHandle(owner);

  if (!parent) {
    return 'none';
  }

  return (await queryFolderPermission(parent)) === 'granted' ? parent : 'unreachable';
}

function currentProjectHas(projectId: string): ((destPath: string) => boolean) | undefined {
  const hasLoaded = !isRestoreInFlight() && Object.keys(workbenchStore.files.get()).length > 0;

  if (openProjectId.get() !== projectId || !hasLoaded) {
    return undefined;
  }

  return (destPath) => workbenchStore.files.get()[`${WORK_DIR}/${destPath}`]?.type === 'file';
}

/** A file of the expected size; a render from an earlier visit only has to be a file with something in it. */
function isWholeFile(file: DiskFileStamp | undefined, render: RenderToCheck): boolean {
  if (!file || file.size === 0) {
    return false;
  }

  return render.byteSize === undefined || file.size === render.byteSize;
}

/** How to check this project's files, or undefined while its folder cannot be read (or does not exist yet). */
async function savedCheckFor(projectId: string, deps: SavedRendersDeps): Promise<SavedCheck | undefined> {
  const parent = await (deps.projectsFolder ?? currentProjectsFolder)();

  if (parent === 'unreachable') {
    return undefined;
  }

  if (parent === 'none') {
    const projectHas = (deps.openProjectHas ?? currentProjectHas)(projectId);

    return projectHas && (async (render) => projectHas(render.destPath));
  }

  const folder = await findProjectFolder(parent, projectId, undefined, { isExcludedDir: () => false });

  return folder && (async (render) => isWholeFile(await folder.stat(render.destPath), render));
}

async function tellServer(projectId: string, taskId: string, deps: SavedRendersDeps): Promise<boolean> {
  const response = await (deps.fetchImpl ?? fetch)(`/api/projects/${projectId}/media/${taskId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'delivered' }),
  });

  return response.ok;
}

/**
 * Looks for each render on the user's side and reports the ones that are there. A render written just now is
 * looked for over about a minute; one from an earlier visit is looked for once, as soon as the folder can be
 * read. Never throws: whatever is not reported now is looked for again on the next visit.
 * @param projectId - The project the renders belong to — not necessarily the one open now.
 * @param renders - Finished renders.
 * @returns The task ids the server has been told about.
 */
export async function reportSavedRenders(
  projectId: string,
  renders: RenderToCheck[],
  deps: SavedRendersDeps = {},
): Promise<string[]> {
  const wait = deps.wait ?? ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const reported: string[] = [];
  let waiting = renders;
  let isSaved: SavedCheck | undefined;

  for (const delay of LOOK_DELAYS_MS) {
    if (waiting.length === 0) {
      break;
    }

    await wait(delay);

    try {
      isSaved ??= await savedCheckFor(projectId, deps);

      if (!isSaved) {
        continue;
      }

      const stillWaiting: RenderToCheck[] = [];

      for (const render of waiting) {
        if (await isSaved(render)) {
          if (await tellServer(projectId, render.taskId, deps)) {
            reported.push(render.taskId);
          }
        } else if (render.byteSize !== undefined) {
          stillWaiting.push(render);
        }
      }

      waiting = stillWaiting;
    } catch (error) {
      waiting = waiting.filter((render) => !reported.includes(render.taskId));
      logger.warn(`Could not check the saved renders of ${projectId}: ${(error as Error)?.message}`);
    }
  }

  return reported;
}
