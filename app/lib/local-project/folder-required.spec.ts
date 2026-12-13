/**
 * A project never opens without its folder (SPEC §4.5.4d).
 *
 * The real `index.ts`, with the browser's folder API replaced. A way past the folder fails silently: the
 * project opens from an old copy, or empty, and what is done in it is kept nowhere.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bootProgress } from '~/lib/stores/boot-progress';
import { setLocalViewer, NO_VIEWER, UNKNOWN_VIEWER, type LocalViewer } from '~/lib/persistence/local-owner';
import { MemoryDirectory } from './memory-directory';
import { createProjectFolder } from './fsa-store';
import type { LocalDirectoryHandle } from './types';
import * as localProject from './index';

const browser = vi.hoisted(() => ({
  isSupported: true,
  folder: undefined as unknown,
  permission: 'granted' as PermissionState,

  /** What the browser answers to the next click. */
  answer: 'granted' as PermissionState,
}));

vi.mock('./handles', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isLocalFolderSupported: () => browser.isSupported,
  loadParentHandle: async () => browser.folder,
  queryFolderPermission: async () => browser.permission,
  requestFolderPermission: async () => {
    browser.permission = browser.answer;
    return browser.answer;
  },
}));

const PROJECT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const OWNER: LocalViewer = { status: 'user', id: 'owner' };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('openFolderForProject', () => {
  beforeEach(async () => {
    const folder = new MemoryDirectory('My Projects') as unknown as LocalDirectoryHandle;

    await createProjectFolder(folder, PROJECT_ID, 'Kart', { isExcludedDir: () => false });
    Object.assign(browser, { isSupported: true, folder, permission: 'granted', answer: 'granted' });
    setLocalViewer(OWNER);
    bootProgress.set({ step: 'idle' });
  });

  it('CONTROL: an open projects folder gives the project its folder', async () => {
    expect((await localProject.openFolderForProject(PROJECT_ID))?.name).toBe('kart');
  });

  it.each<[string, () => void]>([
    ['the account has not answered', () => setLocalViewer(UNKNOWN_VIEWER)],
    ['nobody is signed in', () => setLocalViewer(NO_VIEWER)],
    ['no folder was chosen', () => (browser.folder = undefined)],
    ['this browser cannot open a folder', () => (browser.isSupported = false)],
  ])('refuses when %s', async (_reason, arrange) => {
    arrange();

    await expect(localProject.openFolderForProject(PROJECT_ID)).rejects.toBeInstanceOf(
      localProject.ProjectsFolderDeclinedError,
    );
  });

  it('refuses when the folder cannot be read, instead of reporting that the project has none', async () => {
    browser.folder = {
      name: 'My Projects',
      getDirectoryHandle: async () => Promise.reject(new Error('the drive is gone')),
    };

    await expect(localProject.openFolderForProject(PROJECT_ID)).rejects.toThrow('the drive is gone');
  });

  it('waits for the click: declining keeps it waiting, and only an open folder lets it go on', async () => {
    Object.assign(browser, { permission: 'prompt', answer: 'denied' });

    const settled = vi.fn();
    const opening = localProject.openFolderForProject(PROJECT_ID);
    void opening.then(settled, settled);
    await flush();

    expect(bootProgress.get()).toEqual({ step: 'disk-permission', folderName: 'My Projects' });

    expect(await localProject.grantFolderAccess()).toBe(false);
    await flush();
    expect(settled).not.toHaveBeenCalled();

    browser.answer = 'granted';
    expect(await localProject.grantFolderAccess()).toBe(true);
    expect((await opening)?.name).toBe('kart');
  });

  it('offers no function that goes on without the folder', () => {
    expect(Object.keys(localProject).filter((name) => /skip|notNow|without/i.test(name))).toEqual([]);

    // CONTROL: the list of names is real.
    expect(Object.keys(localProject)).toContain('grantFolderAccess');
  });
});
