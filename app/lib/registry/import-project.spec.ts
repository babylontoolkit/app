/**
 * The workspace an IMPORT writes into (T3b, `spec/sandbox-codesandbox.md`).
 *
 * Importing a repo or a folder starts from the landing page, where no project exists — and on a
 * project-backed runtime there is nothing to write into until one does. Three properties here, and
 * every one of them fails SILENTLY:
 *
 *   - EVERY import registers, on BOTH runtimes, because registration is where `PROJECT_CREATE_CREDITS`
 *     is taken and both runtimes provision a workspace the platform pays for (owner, 2026-07-31). The
 *     sole exemption is an import started from inside an ALREADY-OPEN project: that workspace has been
 *     paid for already, so a second registration bills twice for one VM and puts a duplicate card on
 *     the dashboard. `SANDBOX_REQUIRES_PROJECT` now decides only whether a failed registration is
 *     fatal — never whether money is taken.
 *   - a 402 is a DECISION, not an outage, so it refuses on every runtime; anything else degrades to a
 *     browser-local import only where the runtime can boot without a project id.
 *   - on a runtime that does need one, the project is registered BEFORE the boot and its id rides out
 *     with the workspace. Without that pointer the reload after an import boots a different sandbox
 *     and the clone is stranded on a VM nothing names.
 *   - a boot failure ROLLS THE ROW BACK and rethrows the boot's own error. An empty card on the
 *     dashboard reads as data loss; and a swallowed error is the indefinite spinner this whole task
 *     exists to remove, so the refusal must be DESCRIBED — the original message, not a cleanup one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const seam = vi.hoisted(() => ({
  requiresProject: true,
  bootedProjectId: vi.fn<() => string | undefined>(),
  bootForProject: vi.fn(),
  requireBootedSandbox: vi.fn(),
}));

/*
 * `SANDBOX_REQUIRES_PROJECT` is a module const derived from `import.meta.env.VITE_SANDBOX_PROVIDER`,
 * so the only way to drive both builds from one file is to mock the seam and expose the flag as a
 * getter — the module reads it per call, which is what makes this legitimate rather than a fiction.
 */
vi.mock('~/lib/sandbox', () => ({
  get SANDBOX_REQUIRES_PROJECT() {
    return seam.requiresProject;
  },
  bootedProjectId: seam.bootedProjectId,
  bootForProject: seam.bootForProject,
  requireBootedSandbox: seam.requireBootedSandbox,
}));

const createProject = vi.hoisted(() => vi.fn());
const deleteProject = vi.hoisted(() => vi.fn());

/*
 * `ApiError` must be a REAL class here, not a stub: the module distinguishes a 402 from an outage with
 * `instanceof`, and a plain object would fail that check silently — turning "the platform declined" into
 * "the server was unreachable", which is the exact mis-degradation these tests exist to prevent.
 */
const errors = vi.hoisted(() => {
  class ApiError extends Error {
    statusCode: number;

    constructor(message: string, statusCode: number) {
      super(message);
      this.name = 'ApiError';
      this.statusCode = statusCode;
    }
  }

  return { ApiError };
});

vi.mock('~/lib/persistence/projects', () => ({ ApiError: errors.ApiError, createProject, deleteProject }));

const folder = vi.hoisted(() => ({
  ProjectsFolderDeclinedError: class ProjectsFolderDeclinedError extends Error {},
  requireProjectsFolderForWorkspace: vi.fn(),
  detachFolder: vi.fn(),
  createFolderForNewProject: vi.fn(),
}));

/** What `createFolderForNewProject` hands back. */
const projectFolder = { update: vi.fn(), write: vi.fn(), markComplete: vi.fn(), discard: vi.fn() };

vi.mock('~/lib/local-project', () => folder);

/** A refusal the module must treat as a decision, not an outage. */
const refusal = (message: string) => new errors.ApiError(message, 402);

import { openImportWorkspace } from './import-project';

const BOOTED = { workdir: '/project/workspace' };
const EAGER = { workdir: '/home/project' };

const REPOSITORY_IMPORT = {
  name: 'my-repo',
  source: { from: 'repository', repository: 'octocat/my-repo' },
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  seam.requiresProject = true;
  seam.bootedProjectId.mockReturnValue(undefined);
  seam.bootForProject.mockResolvedValue(BOOTED);
  seam.requireBootedSandbox.mockResolvedValue(EAGER);
  createProject.mockResolvedValue({ id: 'prj_new', createdAt: '2026-12-12T10:00:00.000Z' });
  folder.requireProjectsFolderForWorkspace.mockResolvedValue('proceed');
  folder.createFolderForNewProject.mockResolvedValue(projectFolder);
  deleteProject.mockResolvedValue(undefined);
});

describe('an import that already has a workspace registers nothing', () => {
  it('uses the sandbox this tab is already bound to, and reports that project', async () => {
    seam.bootedProjectId.mockReturnValue('prj_open');

    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);

    expect(workspace.sandbox).toBe(EAGER);
    expect(workspace.projectId).toBe('prj_open');
    expect(createProject).not.toHaveBeenCalled();
    expect(seam.bootForProject).not.toHaveBeenCalled();
  });

  /*
   * The exemption is `alreadyBooted` and ONLY `alreadyBooted`: that project exists, so registering again
   * would duplicate it. It must hold on the incumbent runtime too, where the tab is bound to a project.
   */
  it('registers nothing on the incumbent runtime either, when a project is already open', async () => {
    seam.requiresProject = false;
    seam.bootedProjectId.mockReturnValue('prj_open');

    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);

    expect(workspace.projectId).toBe('prj_open');
    expect(createProject).not.toHaveBeenCalled();
  });
});

/*
 * Every import registers, on both runtimes: registration is where the server checks the account (signed in,
 * verified, balance above zero). It is never charged (owner, 2026-12-12), and a registration that failed for
 * any reason stops the import, because carrying on locally would import for an account nobody checked.
 */
describe.each([true, false])('an import needs its project registered (runtime needs a project: %s)', (required) => {
  beforeEach(() => {
    seam.requiresProject = required;
  });

  it('registers as an import, which is what makes it free', async () => {
    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);

    expect(createProject).toHaveBeenCalledTimes(1);
    expect(createProject).toHaveBeenCalledWith({
      origin: 'import',
      templateId: 'blank-canvas',
      platform: 'babylonjs',
    });
    expect(workspace.projectId).toBe('prj_new');
  });

  it.each([
    ['an empty account', refusal('You need a positive credit balance.')],
    ['an unreachable server', new Error('network down')],
  ])('stops for %s with the original message', async (_case, error) => {
    createProject.mockRejectedValue(error);

    await expect(openImportWorkspace(REPOSITORY_IMPORT)).rejects.toThrow(error.message);
    expect(seam.bootForProject).not.toHaveBeenCalled();
    expect(seam.requireBootedSandbox).not.toHaveBeenCalled();
  });
});

describe('an import on a project-backed runtime registers the project first', () => {
  it('creates the project, then boots FOR it, and hands the id back', async () => {
    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);

    expect(createProject).toHaveBeenCalledTimes(1);
    expect(seam.bootForProject).toHaveBeenCalledWith('prj_new');

    // The ORDER is the property: there is no filesystem to boot into before the row exists.
    expect(createProject.mock.invocationCallOrder[0]).toBeLessThan(seam.bootForProject.mock.invocationCallOrder[0]);

    expect(workspace.sandbox).toBe(BOOTED);
    expect(workspace.projectId).toBe('prj_new');
  });

  it('never awaits the bare seam on this path', async () => {
    await openImportWorkspace(REPOSITORY_IMPORT);

    /*
     * `requireBootedSandbox` refuses when nothing is booted — awaiting it here would turn every
     * landing-page import into a refusal instead of a project.
     */
    expect(seam.requireBootedSandbox).not.toHaveBeenCalled();
  });
});

describe('the new project’s own folder', () => {
  it('is made right after the registration and before the boot, with the name and where the files come from', async () => {
    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);

    expect(folder.createFolderForNewProject).toHaveBeenCalledWith('prj_new', {
      name: 'my-repo',
      platform: 'babylonjs',
      templateId: 'blank-canvas',
      createdAt: '2026-12-12T10:00:00.000Z',
      unfinishedFiles: REPOSITORY_IMPORT.source,
    });
    expect(workspace.folder).toBe(projectFolder);

    const [made] = folder.createFolderForNewProject.mock.invocationCallOrder;
    expect(createProject.mock.invocationCallOrder[0]).toBeLessThan(made);
    expect(made).toBeLessThan(seam.bootForProject.mock.invocationCallOrder[0]);
  });

  it('stops the import and undoes the registration when it cannot be made', async () => {
    folder.createFolderForNewProject.mockRejectedValue(new Error('the disk is full'));

    await expect(openImportWorkspace(REPOSITORY_IMPORT)).rejects.toThrow('the disk is full');
    expect(deleteProject).toHaveBeenCalledWith('prj_new');
    expect(seam.bootForProject).not.toHaveBeenCalled();
  });

  /* A browser runtime starts without a project, so a folder opened earlier in the tab can still be attached. */
  it('stops writing to the folder of a project opened before it', async () => {
    await openImportWorkspace(REPOSITORY_IMPORT);

    expect(folder.detachFolder).toHaveBeenCalledTimes(1);
  });

  it('registers nothing when the user declines a projects folder', async () => {
    folder.requireProjectsFolderForWorkspace.mockResolvedValue('cancelled');

    await expect(openImportWorkspace(REPOSITORY_IMPORT)).rejects.toBeInstanceOf(folder.ProjectsFolderDeclinedError);
    expect(createProject).not.toHaveBeenCalled();
    expect(folder.detachFolder).not.toHaveBeenCalled();
  });
});

describe('a boot failure is a DESCRIBED refusal with no orphan left behind', () => {
  it('rolls the row back and rethrows the boot’s own error', async () => {
    const failure = new Error('Sandbox provider is not configured.');
    seam.bootForProject.mockRejectedValueOnce(failure);

    await expect(openImportWorkspace(REPOSITORY_IMPORT)).rejects.toBe(failure);

    expect(deleteProject).toHaveBeenCalledWith('prj_new');
  });

  /*
   * 🔴 A cleanup that fails must not replace the message the user needs. The boot failure is the
   * problem; "we could not roll back" is a different one, and reporting it sends them to fix the
   * wrong thing.
   */
  it('still reports the boot failure when the rollback itself fails', async () => {
    seam.bootForProject.mockRejectedValueOnce(new Error('VM quota exceeded'));
    deleteProject.mockRejectedValueOnce(new Error('network down'));

    await expect(openImportWorkspace(REPOSITORY_IMPORT)).rejects.toThrow('VM quota exceeded');
  });

  /*
   * The whole point of T3b: a refusal, promptly, with words. Nothing on this path may resolve to a
   * pending promise — that is the indefinite spinner it replaces.
   */
  it('rejects rather than hanging when the project cannot even be registered', async () => {
    createProject.mockRejectedValueOnce(new Error('Sign in to create a project.'));

    await expect(openImportWorkspace(REPOSITORY_IMPORT)).rejects.toThrow('Sign in to create a project.');

    // Nothing was registered, so there is nothing to roll back.
    expect(deleteProject).not.toHaveBeenCalled();
    expect(seam.bootForProject).not.toHaveBeenCalled();
  });
});

/**
 * 🔴 The boot is NOT the last thing that can fail. A typo'd repo URL, a rejected credential, a file
 * that will not read — all of them happen after `openImportWorkspace` has returned, and without the
 * handed-back `rollback` the failed import leaves a registered empty project on the dashboard AND a
 * forked VM billing by the second. That is the same orphan this task removes from creation, one flow
 * over, and it would have been INTRODUCED by the fix rather than found in it.
 */
describe('the caller can undo a registration when the import itself fails', () => {
  it('hands back a rollback that deletes the project it created', async () => {
    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);

    expect(deleteProject).not.toHaveBeenCalled();

    await workspace.rollback();

    expect(deleteProject).toHaveBeenCalledWith('prj_new');
    expect(projectFolder.discard).toHaveBeenCalledTimes(1);
  });

  /*
   * A no-op when this call registered nothing — otherwise a failed import started from inside an open
   * project would DELETE the project the user is looking at, and a clone's own network retry would
   * delete the project its first attempt legitimately created.
   */
  it('is a no-op when this call registered nothing', async () => {
    seam.bootedProjectId.mockReturnValue('prj_open');

    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);
    await workspace.rollback();

    expect(deleteProject).not.toHaveBeenCalled();
  });

  it('never rejects, so it cannot replace the import failure it is cleaning up after', async () => {
    deleteProject.mockRejectedValueOnce(new Error('network down'));

    const workspace = await openImportWorkspace(REPOSITORY_IMPORT);

    await expect(workspace.rollback()).resolves.toBeUndefined();
  });
});
