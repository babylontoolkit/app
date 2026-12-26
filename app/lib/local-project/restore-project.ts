/**
 * Registers a project again when a local App Builder lost its record (SPEC §4.5.4d).
 *
 * The local records are files in the App Builder's data folder. When that folder is deleted or replaced, every project
 * in the projects folder would read as another account's, and its game's sign-in would stop. A local App Builder has
 * one user, so the project is theirs: its folder says what it was, and it keeps its id and its game key.
 *
 * With accounts nothing is sent: there, an unknown project may be somebody else's.
 */
import { parseProjectBackendSettings, PROJECT_BACKEND_SETTINGS_PATH } from '~/lib/game-backend/project-settings';
import { ApiError, restoreProject } from '~/lib/persistence/projects';
import { sessionStore } from '~/lib/stores/session';
import { createScopedLogger } from '~/utils/logger';
import { openLocalFolderByName } from './index';
import type { LocalProjectEntry } from './project-format';
import { askOwnership, rememberOwnership, type ProjectOwnership } from './project-ownership';

const logger = createScopedLogger('restore-project');

const NOT_FOUND = 404;

type ListedProject = Pick<Extract<LocalProjectEntry, { kind: 'project' }>, 'folderName' | 'data'>;

/** Whether the server signed this browser in as its one local user; false until the session has loaded. */
function isLocalUser(): boolean {
  return sessionStore.get().user?.isLocal === true;
}

/**
 * Ask whose project a listed folder is, registering it again first when this local App Builder lost it.
 * @returns `not-owned` only when the server refused to restore it. A restore that failed is `unknown`: the project is
 *   the user's, so they are never offered a copy of it. Never throws.
 */
export async function askOrRestoreOwnership({ folderName, data }: ListedProject): Promise<ProjectOwnership> {
  const ownership = await askOwnership(data.projectId);

  if (ownership.status !== 'not-owned' || !isLocalUser()) {
    return ownership;
  }

  const restored = await restore(folderName, data);

  rememberOwnership(data.projectId, restored);

  return restored;
}

async function restore(folderName: string, data: ListedProject['data']): Promise<ProjectOwnership> {
  try {
    const folder = await openLocalFolderByName(folderName);
    const settings = parseProjectBackendSettings(await folder?.readText(PROJECT_BACKEND_SETTINGS_PATH));

    await restoreProject(data.projectId, {
      templateId: data.templateId,
      platform: data.platform,
      createdAt: data.createdAt,
      supabaseRef: settings.supabaseRef,
      playerServices: settings.playerServices,
      gameServicesEnabled: settings.enabled,
    });

    logger.info(`"${folderName}" was missing on this App Builder and is registered again`);

    return { status: 'owned' };
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === NOT_FOUND) {
      return { status: 'not-owned' };
    }

    logger.warn(`"${folderName}" could not be registered again`, error);

    return { status: 'unknown' };
  }
}
