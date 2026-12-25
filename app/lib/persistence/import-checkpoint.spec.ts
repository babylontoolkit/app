/**
 * The first undo point of an imported project (SPEC §4.5.4d, §4.12, §4.13a).
 *
 * The folder on the user's disk carries an import across the page load that ends it. This is the version the user can
 * go back to, and a failure that is not shown would leave them believing that they can when they cannot.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const checkpoints = vi.hoisted(() => ({ photographProject: vi.fn(), createCheckpoint: vi.fn() }));
const toasts = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }));
const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() }));

vi.mock('react-toastify', () => ({ toast: toasts }));
vi.mock('~/utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/logger')>()),
  createScopedLogger: () => log,
}));
vi.mock('~/lib/persistence/checkpoints', () => checkpoints);

import { checkpointImportedProject } from './import-checkpoint';

const PHOTO = {
  files: { 'package.json': { hash: 'a', size: 2 }, 'public/logo.png': { hash: 'b', size: 3 } },
  folders: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  checkpoints.photographProject.mockResolvedValue({ kind: 'ok', files: PHOTO, attempts: 1 });
  checkpoints.createCheckpoint.mockResolvedValue({ id: 'cp_1', seq: 3 });
});

it('keeps the whole project, and calls it by what was imported', async () => {
  await expect(checkpointImportedProject({ projectId: 'prj_1', name: 'my-game' })).resolves.toBe(true);

  expect(checkpoints.createCheckpoint).toHaveBeenCalledWith({
    projectId: 'prj_1',
    photo: PHOTO,
    label: 'Imported my-game',
  });
});

describe('every failure is loud', () => {
  /**
   * 🔴 The user is the only party who can act on this: they cannot go back to what they just imported. A
   * `logger.error` on that path is a missing undo with a receipt nobody reads (`spec/fail-loud.md`).
   */
  it('warns the user, naming the cause and the consequence, when the checkpoint cannot be written', async () => {
    checkpoints.createCheckpoint.mockRejectedValue(new Error('the disk is full'));

    await expect(checkpointImportedProject({ projectId: 'prj_1', name: 'my-game' })).resolves.toBe(false);

    expect(toasts.warn).toHaveBeenCalledTimes(1);

    const message = toasts.warn.mock.calls[0][0] as string;

    // The cause, in the failure's own words — never a fixed "something went wrong".
    expect(message).toContain('the disk is full');

    // The consequence, without scaring anyone: the files themselves did arrive.
    expect(message).toContain('Your files are imported');
    expect(message).toMatch(/not be able to go back/i);

    // Asserted alongside, so "made it loud" cannot mean "moved the record into a toast that auto-dismisses".
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('checkpoint'), expect.any(Error));
  });

  it('warns when the project could not be read completely, and writes nothing', async () => {
    checkpoints.photographProject.mockResolvedValue({
      kind: 'failed',
      reason: 'error',
      detail: 'ENOENT: havok.wasm',
      attempts: 3,
    });

    await expect(checkpointImportedProject({ projectId: 'prj_1', name: 'my-game' })).resolves.toBe(false);

    expect(checkpoints.createCheckpoint).not.toHaveBeenCalled();
    expect(toasts.warn).toHaveBeenCalledWith(expect.stringContaining('ENOENT: havok.wasm'));
  });

  /*
   * The CONTROL. A successful import says nothing — otherwise every assertion above is satisfied by a
   * module that warns on every import, which is how a real warning stops being read.
   */
  it('says nothing when the checkpoint succeeds', async () => {
    await checkpointImportedProject({ projectId: 'prj_1', name: 'my-game' });

    expect(toasts.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });
});
