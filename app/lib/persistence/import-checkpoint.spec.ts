/**
 * The first undo point of an imported project (SPEC §4.5.4d, §4.12, §4.13a).
 *
 * The folder on the user's disk is what carries an import across the page load that ends it. This is the
 * version the user can go back to, and it is restored with `protectNothing`: a lax serialize would write a
 * map that DELETES the binaries it could not read, and a swallowed failure would leave the user believing
 * they can go back when they cannot.
 *
 * Collaborators are mocked at the LEAF — the local snapshot store and the serialize policy's input — so the
 * module under test is real and the assertions are about ARGUMENTS and what reaches the user.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const snapshots = vi.hoisted(() => ({ createLocalSnapshot: vi.fn() }));
const workbench = vi.hoisted(() => ({ serializeFiles: vi.fn(), files: { get: vi.fn(() => ({})) } }));
const toasts = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }));
const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() }));
const history = vi.hoisted(() => ({ db: {} as IDBDatabase | undefined }));

vi.mock('react-toastify', () => ({ toast: toasts }));
vi.mock('~/utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/logger')>()),
  createScopedLogger: () => log,
}));
vi.mock('~/lib/persistence/local-snapshots', () => ({ createLocalSnapshot: snapshots.createLocalSnapshot }));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: workbench }));

/*
 * `db` is read as a LIVE BINDING at call time (the hook assigns it once IndexedDB opens), so the getter
 * is what lets a test move it — a plain value would freeze whatever it was at import.
 */
vi.mock('~/lib/persistence/useChatHistory', () => ({
  get db() {
    return history.db;
  },
}));

import { checkpointImportedProject } from './import-checkpoint';
import { CHECKPOINT_RETRY_DELAY_MS, CHECKPOINT_SERIALIZE_ATTEMPTS } from './checkpoint-run';

const FILES = {
  '/home/project/package.json': { type: 'file' as const, content: '{}', isBinary: false },
  '/home/project/public/logo.png': { type: 'file' as const, content: 'AAA=', isBinary: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  history.db = {} as IDBDatabase;
  workbench.serializeFiles.mockResolvedValue(FILES);
  snapshots.createLocalSnapshot.mockResolvedValue({ id: 'snap_1', seq: 3 });
  workbench.files = { get: vi.fn(() => FILES) };
});

describe('the map it checkpoints', () => {
  it('uses the map the caller handed in, without reading the sandbox', async () => {
    await expect(checkpointImportedProject({ projectId: 'prj_1', name: 'octocat/Hello', files: FILES })).resolves.toBe(
      true,
    );

    expect(workbench.serializeFiles).not.toHaveBeenCalled();
    expect(snapshots.createLocalSnapshot.mock.calls[0][1]).toMatchObject({ projectId: 'prj_1', files: FILES });
  });

  /* Names the row in the §4.12 version list — "Imported <what>", never an internal id. */
  it('labels the checkpoint with what was imported', async () => {
    await checkpointImportedProject({ projectId: 'prj_1', name: 'my-game', files: FILES });

    expect(snapshots.createLocalSnapshot.mock.calls[0][1]).toMatchObject({ label: 'Imported my-game' });
  });

  it('serializes the whole store when the caller hands in no map', async () => {
    await expect(checkpointImportedProject({ projectId: 'prj_1', name: 'my-game' })).resolves.toBe(true);

    expect(workbench.serializeFiles).toHaveBeenCalled();
    expect(snapshots.createLocalSnapshot.mock.calls[0][1]).toMatchObject({ files: FILES });
  });

  /*
   * 🔴 STRICT. A lax serialize omits binaries it could not read, and this map is restored as the whole
   * truth under `protectNothing` — so a lax import checkpoint arranges for `havok.wasm` to be deleted
   * on the next reload. That is the very defect a checkpoint exists to prevent, wearing its clothes.
   */
  it('serializes strictly, never leniently', async () => {
    await checkpointImportedProject({ projectId: 'prj_1', name: 'my-game' });

    expect(workbench.serializeFiles).toHaveBeenCalledWith({ strict: true });
  });
});

describe('every failure is loud', () => {
  /**
   * 🔴 The user is the only party who can act on this: they cannot go back to what they just imported. A
   * `logger.error` on that path is a missing undo with a receipt nobody reads (`spec/fail-loud.md`).
   */
  it('warns the user, naming the cause and the consequence, when the snapshot write fails', async () => {
    snapshots.createLocalSnapshot.mockRejectedValue(new Error('IndexedDB is full'));

    await expect(checkpointImportedProject({ projectId: 'prj_1', name: 'my-game', files: FILES })).resolves.toBe(false);

    expect(toasts.warn).toHaveBeenCalledTimes(1);

    const message = toasts.warn.mock.calls[0][0] as string;

    // The cause, in the failure's own words — never a fixed "something went wrong".
    expect(message).toContain('IndexedDB is full');

    // The consequence, without scaring anyone: the files themselves did arrive.
    expect(message).toContain('Your files are imported');
    expect(message).toMatch(/not be able to go back/i);

    // Asserted alongside, so "made it loud" cannot mean "moved the record into a toast that auto-dismisses".
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('checkpoint'), expect.any(Error));
  });

  it('warns when the store could not be serialized, and writes nothing', async () => {
    workbench.serializeFiles.mockRejectedValue(new Error('ENOENT: havok.wasm'));

    /*
     * Fake timers, because the retries are SPACED on purpose (`checkpoint-run.ts`: a burst of RTT reads
     * racing fresh writes needs time, not instant retries) — running them for real would put the real
     * delay into every CI run. Advanced past every retry but well short of the per-attempt timeout, so
     * this exercises the failure path it names rather than the timeout path beside it.
     */
    vi.useFakeTimers();

    try {
      const pending = checkpointImportedProject({ projectId: 'prj_1', name: 'my-game' });

      await vi.advanceTimersByTimeAsync(CHECKPOINT_RETRY_DELAY_MS * (CHECKPOINT_SERIALIZE_ATTEMPTS + 1));
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }

    expect(snapshots.createLocalSnapshot).not.toHaveBeenCalled();
    expect(toasts.warn).toHaveBeenCalledTimes(1);
    expect(workbench.serializeFiles).toHaveBeenCalledTimes(CHECKPOINT_SERIALIZE_ATTEMPTS);
  });

  /* No database is not "nothing to do" — it means this import has no undo point at all. */
  it('warns when the browser has no local database', async () => {
    history.db = undefined;

    await expect(checkpointImportedProject({ projectId: 'prj_1', name: 'my-game', files: FILES })).resolves.toBe(false);

    expect(toasts.warn).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalled();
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
