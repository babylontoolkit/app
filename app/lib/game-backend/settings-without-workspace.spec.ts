/**
 * A game's online services are read and changed from its folder while it is not open (SPEC §4.15): no workspace, no
 * sandbox. The real local-project code runs against an in-memory projects folder.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectFolder } from '~/lib/local-project/fsa-store';
import { MemoryDirectory } from '~/lib/local-project/memory-directory';
import { writeProjectData } from '~/lib/local-project/project-data';
import { PROJECT_DATA_VERSION } from '~/lib/local-project/project-format';
import type { LocalDirectoryHandle } from '~/lib/local-project/types';
import { setLocalViewer } from '~/lib/persistence/local-owner';
import { readProjectBackendSettings, savePanelSettings, saveProjectBackendSettings } from './backend-api';
import { readGameServicesProjects } from './game-services-projects';
import {
  EMPTY_BACKEND_SETTINGS,
  formatProjectBackendSettings,
  PROJECT_BACKEND_SETTINGS_PATH,
} from './project-settings';

const browser = vi.hoisted(() => ({ folder: undefined as unknown, permission: 'granted' as PermissionState }));
const ownership = vi.hoisted(() => ({ notOwned: new Set<string>() }));
const openProject = vi.hoisted(() => ({ id: undefined as string | undefined }));

const workspace = vi.hoisted(() => ({
  files: {} as Record<string, unknown>,
  createFile: vi.fn(async () => true),
  saveFile: vi.fn(async () => undefined),
}));

vi.mock('~/lib/local-project/handles', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isLocalFolderSupported: () => true,
  loadParentHandle: async () => browser.folder,
  queryFolderPermission: async () => browser.permission,
}));
vi.mock('~/lib/local-project/project-ownership', () => ({
  askOwnership: async (id: string) => ({ status: ownership.notOwned.has(id) ? 'not-owned' : 'owned' }),
}));
vi.mock('~/lib/persistence', () => ({ projectId: { get: () => openProject.id } }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    files: { get: () => workspace.files, subscribe: () => () => undefined },
    createFile: workspace.createFile,
    saveFile: workspace.saveFile,
  },
}));

const KART = 'aaaaaaaa-0000-4000-8000-000000000001';
const CHESS = 'aaaaaaaa-0000-4000-8000-000000000002';
const BOARDS = [{ boardId: 'best-lap', name: 'Best lap' }];
const ENABLED = { ...EMPTY_BACKEND_SETTINGS, enabled: true, services: [] };

/** Makes a project folder with this settings file. */
async function makeProject(projectId: string, name: string, settingsText: string) {
  const folder = await createProjectFolder(browser.folder as LocalDirectoryHandle, projectId, name, {
    isExcludedDir: () => false,
  });

  await writeProjectData(folder, {
    version: PROJECT_DATA_VERSION,
    projectId,
    name,
    templateId: 'blank',
    createdAt: '2026-12-01T00:00:00.000Z',
  });
  await folder.writeFile(PROJECT_BACKEND_SETTINGS_PATH, settingsText);

  return folder;
}

beforeEach(() => {
  browser.folder = new MemoryDirectory('My Projects');
  browser.permission = 'granted';
  openProject.id = undefined;
  workspace.files = {};
  workspace.createFile.mockClear();
  ownership.notOwned.clear();
  setLocalViewer({ status: 'user', id: 'owner' });
});

describe('the settings of a project that is not open', () => {
  it('are read from its folder and saved there, keeping the listed boards', async () => {
    const folder = await makeProject(
      KART,
      'Kart',
      formatProjectBackendSettings({ ...ENABLED, defaultLeaderboards: BOARDS }),
    );

    expect((await readProjectBackendSettings(KART)).gameId).toBeNull();
    await saveProjectBackendSettings(KART, { ...ENABLED, gameId: 'kart' });

    const saved = JSON.parse((await folder.readText(PROJECT_BACKEND_SETTINGS_PATH)) ?? '{}');
    expect(saved).toMatchObject({ enabled: true, gameId: 'kart', defaultLeaderboards: BOARDS });
    expect(workspace.createFile).not.toHaveBeenCalled();
  });

  it('are never taken for empty when the folder cannot be reached', async () => {
    await makeProject(KART, 'Kart', formatProjectBackendSettings({ ...ENABLED, gameId: 'kart' }));
    browser.permission = 'prompt';

    await expect(readProjectBackendSettings(KART)).rejects.toThrow('projects folder is not open');
    expect(await savePanelSettings(KART, { ...ENABLED, gameId: 'other' })).toMatchObject({
      reason: 'settings_not_saved',
    });
  });

  it('leave another open project alone', async () => {
    openProject.id = CHESS;

    const folder = await makeProject(KART, 'Kart', formatProjectBackendSettings(ENABLED));
    await saveProjectBackendSettings(KART, { ...ENABLED, gameId: 'kart' });

    expect(await folder.readText(PROJECT_BACKEND_SETTINGS_PATH)).toContain('"kart"');
    expect(workspace.createFile).not.toHaveBeenCalled();
  });

  it('CONTROL: the open project is saved through its workspace', async () => {
    openProject.id = KART;
    await saveProjectBackendSettings(KART, { ...ENABLED, gameId: 'kart' });

    expect(workspace.createFile).toHaveBeenCalledOnce();
  });
});

describe('the list of games', () => {
  it('names the listed projects and adds the ones without a backend', async () => {
    await makeProject(KART, 'Kart', formatProjectBackendSettings({ ...ENABLED, gameId: 'kart' }));
    await makeProject(CHESS, 'Chess', formatProjectBackendSettings(ENABLED));

    expect(await readGameServicesProjects([{ projectId: KART, supabaseRef: 'ref1' }])).toEqual([
      { projectId: KART, name: 'Kart', supabaseRef: 'ref1', isPlayerServicesOnly: false },
      { projectId: CHESS, name: 'Chess', supabaseRef: null, isPlayerServicesOnly: false },
    ]);
  });

  it('leaves out a project whose services are off, and one of another account', async () => {
    await makeProject(KART, 'Kart', formatProjectBackendSettings({ ...ENABLED, enabled: false }));
    await makeProject(CHESS, 'Chess', formatProjectBackendSettings(ENABLED));
    ownership.notOwned.add(CHESS);

    expect(await readGameServicesProjects([])).toEqual([]);
  });

  it('keeps a listed project that is not on this computer, without a name', async () => {
    expect(await readGameServicesProjects([{ projectId: KART, supabaseRef: 'ref1' }])).toEqual([
      { projectId: KART, name: null, supabaseRef: 'ref1', isPlayerServicesOnly: false },
    ]);
  });
});
