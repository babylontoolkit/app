/**
 * *Create my copy*: turn somebody's public game into a project of one's own (SPEC §4.8).
 *
 * Open the projects folder → download the repository → register the project → write its folder. The download
 * comes before the registration, so a repository that cannot be copied leaves nothing to undo. Whatever fails
 * later is undone in full: the folder this run made, and the project's record.
 *
 * The copy is not linked to the repository it came from; `remixedFrom` only notes where that was. It never brings
 * the original's Game Backend either: the settings file is emptied of it and the new row gets no `gameBackendRef`
 * (supabase-game-backend D38).
 */
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { toProjectRelativePath } from '~/lib/common/sandbox-paths';
import { backendSettingsTextForCopy, PROJECT_BACKEND_SETTINGS_PATH } from '~/lib/game-backend/project-settings';
import { markProjectComplete, openProjectsFolder, requireProjectsFolderForWorkspace } from '~/lib/local-project';
import { ALREADY_RUNNING, runExclusive } from '~/lib/local-project/action-lock';
import { buildProjectMarker } from '~/lib/local-project/dir-name';
import { ProjectFolder } from '~/lib/local-project/fsa-store';
import { createFreeFolder, registerThen } from '~/lib/local-project/project-actions';
import { writeProjectData } from '~/lib/local-project/project-data';
import { projectFilesFromMap, writeProjectFiles } from '~/lib/local-project/project-files';
import type { LocalProjectData } from '~/lib/local-project/project-format';
import { refreshProjectLibrary } from '~/lib/local-project/project-library';
import type { LocalDirectoryHandle } from '~/lib/local-project/types';
import { IMPORT_TEMPLATE_ID } from '~/lib/registry/import-origin';
import { detectPlatformFromFiles } from '~/lib/registry/platforms';
import { bootProgress } from '~/lib/stores/boot-progress';
import { describeAuthFailure } from '~/lib/stores/auth-gate';
import { isMapExcludedDir } from '~/lib/stores/files';
import { createScopedLogger } from '~/utils/logger';
import type { RemixableGame } from '~/types/published-game';
import { downloadRemixSource, PublishedGameError } from './published-games-client';

const logger = createScopedLogger('remix-game');

export type RemixResult =
  | { status: 'done'; folderName: string }

  /** Nobody is signed in. */
  | { status: 'sign-in' }

  /** Signed in, but the email address is not confirmed yet. */
  | { status: 'verify'; message: string }

  /** The projects folder was not opened. */
  | { status: 'cancelled' }

  /** This copy is already being made, in this tab or another one. */
  | { status: 'busy' }
  | { status: 'failed'; message: string };

/**
 * Make the copy, narrated on `bootProgress`, which the caller clears. USER GESTURE: it may ask for the projects
 * folder. Never throws.
 * @returns The new folder's name, or why there is none. Anything but `done` left nothing behind.
 */
export async function createRemixCopy(game: RemixableGame): Promise<RemixResult> {
  try {
    const result = await runExclusive(`remix ${game.shareId}`, () => makeCopy(game));

    return result === ALREADY_RUNNING ? { status: 'busy' } : result;
  } catch (error) {
    return explainFailure(error);
  }
}

async function makeCopy(game: RemixableGame): Promise<RemixResult> {
  if ((await requireProjectsFolderForWorkspace('remix')) === 'cancelled') {
    return { status: 'cancelled' };
  }

  bootProgress.set({ step: 'remixing' });

  const { files, repositoryUrl } = await downloadRemixSource(game.shareId);
  const projectsFolder = await openProjectsFolder();

  if (!projectsFolder) {
    return { status: 'cancelled' };
  }

  let folderName = '';

  await registerThen(
    {
      name: game.title,
      platform: detectPlatformFromFiles(Object.keys(files)),
      templateId: IMPORT_TEMPLATE_ID,
      remixedFrom: { shareId: game.shareId, title: game.title, repositoryUrl },
    },
    async (data) => {
      folderName = await writeNewFolder(projectsFolder, data, withoutBackendSettings(files));
    },
  );
  await refreshProjectLibrary();

  return { status: 'done', folderName };
}

/**
 * The downloaded files without the original's Game Backend settings (`src/config/game-backend.json`, D38), so the
 * copy has no backend, game ID or addresses of the original. The file itself stays, with only the switch and the
 * listed leaderboards. The map's keys may carry the sandbox's work-dir prefix.
 * @param files - The downloaded file map.
 * @returns A new map with the settings file emptied; the given map is left as it is.
 */
export function withoutBackendSettings(files: SerializedFileMap): SerializedFileMap {
  const keptFiles: SerializedFileMap = {};

  for (const [path, entry] of Object.entries(files)) {
    const isSettingsFile = toProjectRelativePath(path) === PROJECT_BACKEND_SETTINGS_PATH;

    keptFiles[path] =
      isSettingsFile && entry?.type === 'file'
        ? { ...entry, content: backendSettingsTextForCopy(entry.content), isBinary: false }
        : entry;
  }

  return keptFiles;
}

/**
 * Give the copy its own folder, or leave no folder at all. It is a project from the start, marked as unfinished, so
 * a copy cut short by a closed tab is listed with its name and completed when it is opened.
 */
async function writeNewFolder(
  projectsFolder: LocalDirectoryHandle,
  data: LocalProjectData,
  files: SerializedFileMap,
): Promise<string> {
  const folder = new ProjectFolder(await createFreeFolder(projectsFolder, data.name), {
    isExcludedDir: isMapExcludedDir,
  });

  try {
    await writeProjectData(folder, { ...data, unfinishedFiles: { from: 'remix' } });
    await folder.writeMarker(buildProjectMarker(data.projectId, data.name, new Date(data.createdAt)));
    await writeProjectFiles(folder, projectFilesFromMap(files), {
      onProgress: (done, total) => bootProgress.set({ step: 'files', done, total }),
    });
  } catch (error) {
    await projectsFolder.removeEntry(folder.name, { recursive: true }).catch((cleanupError: unknown) => {
      logger.error(`Could not remove the unfinished copy "${folder.name}"`, cleanupError);
    });
    throw error;
  }

  await markProjectComplete(folder);

  return folder.name;
}

function explainFailure(error: unknown): RemixResult {
  if (error instanceof PublishedGameError) {
    const failure = describeAuthFailure(error.statusCode, error.message);

    if (failure.kind === 'signin') {
      return { status: 'sign-in' };
    }

    return { status: failure.kind === 'verify' ? 'verify' : 'failed', message: error.message };
  }

  logger.error('The copy could not be made', error);

  return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
}
