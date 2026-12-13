/**
 * The workspace an IMPORT writes into (SPEC §4.4a, §4.5.5; `spec/sandbox-codesandbox.md`).
 *
 * 🔴 **Importing a repo or a folder starts from the landing page, where no project exists yet** — and
 * on a server-backed sandbox there is nothing to write into until one does. That is the whole reason
 * this module exists.
 *
 * Before per-project sandboxes these two flows appeared to work on that provider only because the
 * per-user registry handed back whichever VM the user happened to have — i.e. they wrote the imported
 * repo straight into another project's filesystem (the cross-project adoption defect T2 removed). So
 * the fix is not to restore that behaviour; it is to give an import the same shape a creation now has:
 * **register the project FIRST, give it its folder, boot the sandbox for it, and only then write bytes.**
 *
 * 🔴 **EVERY IMPORT REGISTERS A PROJECT, ON EVERY RUNTIME, AND NONE IS CHARGED (owner, 2026-12-12).**
 *
 * `PROJECT_CREATE_CREDITS` prices only a new project made from a platform template; an import brings an
 * existing project. Registration (`POST /api/projects`) is still where the server checks the account: signed
 * in, verified, with a credit balance above zero. So a failed registration stops the import on every runtime —
 * carrying on locally would import for an account nobody checked.
 *
 * An import INTO a project the user already has open registers nothing: that project exists already.
 */
import { bootForProject, bootedProjectId, requireBootedSandbox } from '~/lib/sandbox';
import type { SandboxProvider } from '~/lib/sandbox';
import {
  createFolderForNewProject,
  detachFolder,
  ProjectsFolderDeclinedError,
  requireProjectsFolderForWorkspace,
  type NewProjectFolder,
} from '~/lib/local-project';
import type { FilesSource } from '~/lib/local-project/project-format';
import { createProject, deleteProject, setProjectPlatform } from '~/lib/persistence/projects';
import { rollbackRegisteredProject } from './creation-rollback';
import { createScopedLogger } from '~/utils/logger';
import type { GamePlatformId } from '~/types/game-registry';
import { detectPlatformFromFiles } from './platforms';
import { IMPORT_ORIGIN, IMPORT_TEMPLATE_ID } from './import-origin';

const logger = createScopedLogger('ImportProject');

/**
 * Detect an imported project's game platform from the framework folder its files sit in.
 *
 * Paths may be repo-relative (`src/three/globals.ts`) or carry the picked folder's own name in front
 * (`MyGame/src/three/globals.ts`, as a folder picker reports them), with either separator. The folder is
 * the fact: there is no content sniffing and no name guessing. The rule itself lives in the platform table
 * (`detectPlatformFromFiles`), so imports and every other caller agree.
 *
 * @param filePaths - The imported files' paths.
 * @returns The platform whose framework folder holds a file, else `babylonjs`.
 */
export function detectImportPlatform(filePaths: readonly string[]): GamePlatformId {
  return detectPlatformFromFiles(filePaths);
}

/**
 * Set an imported project's game platform from the files that actually landed in it — the git doors,
 * which register the project before the clone has fetched anything.
 *
 * Best-effort by contract: the files are already correct on disk, so a failed update is a wrong label,
 * not lost work. It is logged, the project keeps the platform it was registered with (`babylonjs`), and
 * this never rejects — an import must never fail, or roll back, over its platform.
 *
 * @param projectId - The imported project.
 * @param filePaths - The paths the import wrote.
 * @returns The detected platform, whether or not the update reached the server.
 */
export async function recordImportPlatform(projectId: string, filePaths: readonly string[]): Promise<GamePlatformId> {
  const platform = detectImportPlatform(filePaths);

  try {
    await setProjectPlatform(projectId, platform);
  } catch (error) {
    logger.warn(
      `Could not record game platform "${platform}" on imported project ${projectId} — it stays as registered: ${
        (error as Error)?.message
      }`,
    );
  }

  return platform;
}

export interface ImportWorkspace {
  /** The runtime the import may write into. Always usable — a failure throws rather than resolving. */
  sandbox: SandboxProvider;

  /**
   * The project this import belongs to, when one exists.
   *
   * The caller MUST carry it into the imported chat's metadata — the page reloads into
   * `/chat/<id>` and that pointer is the only thing that will boot this same sandbox again.
   */
  projectId?: string;

  /**
   * The new project's folder, marked as unfinished: the caller writes the imported files into it and then calls
   * `markComplete`. Absent when the import went into a project that was already open: that one has its own.
   */
  folder?: NewProjectFolder;

  /**
   * Undo the registration if the import itself then fails — the caller MUST call it from its catch.
   *
   * 🔴 The boot is not the last thing that can go wrong. A typo'd repo URL, a rejected credential, a
   * file that will not read: every one of those happens AFTER this function has returned, and without
   * this the failed import leaves a registered empty project on the dashboard **and** a forked VM
   * billing by the second — the exact orphan `creation-rollback.ts` exists to prevent, one flow over.
   *
   * A no-op when this call did not create anything, so a clone started from inside an open project
   * can never delete the project the user is looking at. Never rejects.
   */
  rollback: () => Promise<void>;
}

/** Nothing was registered, so there is nothing to undo. */
export const NO_ROLLBACK = async (): Promise<void> => {
  /* Deliberately empty — see `ImportWorkspace.rollback`. */
};

/**
 * Get a sandbox an import can write into, registering the project it belongs to.
 *
 * @param options.name - What to call the project — the repo or folder being imported. Kept in its folder only.
 * @param options.filePaths - The paths being imported, when the caller already knows them (a picked
 *   folder does; a clone does not until it has run). They decide the project's game platform; absent or
 *   with no framework folder, the project is recorded as `babylonjs`.
 * @param options.source - Where the files come from, kept in the folder until they are all there.
 * @returns The workspace to write into, its project id, its folder, and its rollback.
 */
export async function openImportWorkspace(options: {
  name: string;
  filePaths?: readonly string[];
  source: FilesSource;
}): Promise<ImportWorkspace> {
  const alreadyBooted = bootedProjectId();

  /*
   * This tab is already bound to a project, so the import writes into the project the user is looking at.
   * Registering again would put a duplicate card on the dashboard. `requireBootedSandbox` refuses with a
   * sentence rather than hanging if the boot is impossible.
   */
  if (alreadyBooted) {
    return { sandbox: await requireBootedSandbox(), projectId: alreadyBooted, rollback: NO_ROLLBACK };
  }

  // No folder, no import: a browser that cannot have one, or a user who declines, registers nothing.
  if ((await requireProjectsFolderForWorkspace('import')) === 'cancelled') {
    throw new ProjectsFolderDeclinedError();
  }

  // A refusal or an outage rejects here, before anything is written, with the server's own sentence.
  const platform = detectImportPlatform(options.filePaths ?? []);
  const project = await createProject({ templateId: IMPORT_TEMPLATE_ID, platform, origin: IMPORT_ORIGIN });

  // The workspace is the new project's from here, so nothing may reach the folder of one opened before it.
  detachFolder();

  let folder: NewProjectFolder | undefined;

  /*
   * 🔴 One rollback, used twice: here if the folder or the boot fails, and by the CALLER if the import that follows
   * fails. A project registered a moment ago that never received files holds nothing, but it lists on
   * the dashboard as an empty card — which reads as data loss — it counts against the per-user create
   * budget on the retry, and on a server runtime it is a VM billing by the second.
   *
   * Never rejects: the import failure is what the user needs to hear, and replacing it with "we could
   * not clean up" would report the wrong problem to the one person who cannot act on it.
   */
  const rollback = async () => {
    await folder?.discard();
    await rollbackRegisteredProject({
      projectId: project.id,
      remove: deleteProject,
      onError: (cleanupError) => logger.error(`Could not roll back the empty project ${project.id}`, cleanupError),
    });
  };

  try {
    folder = await createFolderForNewProject(project.id, {
      name: options.name,
      platform,
      templateId: IMPORT_TEMPLATE_ID,
      createdAt: project.createdAt,
      unfinishedFiles: options.source,
    });

    const sandbox = await bootForProject(project.id);
    logger.info(`Import "${options.name}" registered as project ${project.id}`);

    return { sandbox, projectId: project.id, folder, rollback };
  } catch (error) {
    await rollback();

    throw error;
  }
}
