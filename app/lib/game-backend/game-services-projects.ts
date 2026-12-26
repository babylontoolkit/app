/**
 * The developer's games for Settings → Game Services: every project a Game Services panel can be opened for without
 * opening the project.
 *
 * Two sources are joined. The server knows the projects that already use a backend or CODEWRX sign-in; this
 * computer's projects folder knows their names and the projects not set up yet. Only each project's marker, facts and
 * settings file are read, never its other files. A project whose settings file does not say `"enabled": true` is left
 * out (game-services-gate D3), and so is a folder that belongs to another account.
 */
import { openProjectsFolder } from '~/lib/local-project';
import { ProjectFolder } from '~/lib/local-project/fsa-store';
import { listProjectEntries } from '~/lib/local-project/project-list';
import { askOwnership } from '~/lib/local-project/project-ownership';
import type { LocalDirectoryHandle } from '~/lib/local-project/types';
import {
  isGameServicesEnabled,
  parseProjectBackendSettings,
  PROJECT_BACKEND_SETTINGS_PATH,
  type BackendProjectEntry,
} from './project-settings';

/** One game of the list. */
export interface GameServicesProject {
  projectId: string;

  /** Its name, or `null` when its folder is not on this computer. */
  name: string | null;

  /** The Supabase project of its Game Backend, or `null` without one. */
  supabaseRef: string | null;

  /** Whether it uses CODEWRX sign-in and simple boards without a Game Backend. */
  isPlayerServicesOnly: boolean;
}

/** What this computer's folder says about one project. */
interface LocalGame {
  projectId: string;
  name: string;
  isEnabled: boolean;
  supabaseRef: string | null;
}

/**
 * Reads one project's name and gate. A settings file that cannot be read counts as off: nothing is known to be on.
 * @param projectsFolder - The projects folder.
 * @param entry - The project's folder name, id and name.
 * @returns The game.
 */
async function readLocalGame(
  projectsFolder: LocalDirectoryHandle,
  entry: { folderName: string; projectId: string; name: string },
): Promise<LocalGame> {
  const { folderName, projectId, name } = entry;
  const settingsText = await projectsFolder
    .getDirectoryHandle(folderName)
    .then((handle) => new ProjectFolder(handle, { isExcludedDir: () => false }).readText(PROJECT_BACKEND_SETTINGS_PATH))
    .catch(() => undefined);
  const settings = parseProjectBackendSettings(settingsText);

  return { projectId, name, isEnabled: isGameServicesEnabled(settings), supabaseRef: settings.supabaseRef };
}

/**
 * Reads the games in this computer's projects folder. Never asks for permission.
 * @returns The games, newest first; empty when the folder is not open.
 */
async function readLocalGames(): Promise<LocalGame[]> {
  const projectsFolder = await openProjectsFolder();

  if (!projectsFolder) {
    return [];
  }

  const entries = await listProjectEntries(projectsFolder);

  return Promise.all(
    entries.flatMap((entry) =>
      entry.kind === 'project'
        ? [
            readLocalGame(projectsFolder, {
              folderName: entry.folderName,
              projectId: entry.data.projectId,
              name: entry.data.name,
            }),
          ]
        : [],
    ),
  );
}

/**
 * Joins the server's list with the projects on this computer.
 * @param serverProjects - The projects the server lists (`GET /api/game-backend/projects`).
 * @returns The server's projects first, then the ones on this computer that have no online services yet.
 */
export async function readGameServicesProjects(
  serverProjects: readonly BackendProjectEntry[],
): Promise<GameServicesProject[]> {
  const localGames = await readLocalGames();
  const localById = new Map(localGames.map((game) => [game.projectId, game]));
  const listedIds = new Set(serverProjects.map((project) => project.projectId));

  const listed = serverProjects
    .filter((project) => localById.get(project.projectId)?.isEnabled !== false)
    .map((project) => ({
      projectId: project.projectId,
      name: localById.get(project.projectId)?.name ?? null,
      supabaseRef: project.supabaseRef || null,
      isPlayerServicesOnly: project.playerServicesOnly === true,
    }));

  const unlisted = await Promise.all(
    localGames
      .filter((game) => game.isEnabled && !listedIds.has(game.projectId))
      .map(async (game) => ({ game, ownership: await askOwnership(game.projectId) })),
  );

  return [
    ...listed,
    ...unlisted
      .filter(({ ownership }) => ownership.status !== 'not-owned')
      .map(({ game }) => ({
        projectId: game.projectId,
        name: game.name,
        supabaseRef: game.supabaseRef,
        isPlayerServicesOnly: false,
      })),
  ];
}
