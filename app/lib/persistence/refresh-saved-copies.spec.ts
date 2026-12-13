/**
 * Adding late files to this browser's undo history (SPEC §4.12, §4.16).
 *
 * The files themselves are already in the project folder. What these tests protect is the undo point: it
 * is restored as the WHOLE truth, so an undo point that never learned about a late render deletes it when
 * the user goes back (*"they were created and showing, but a refresh LOSES them"*).
 *
 * ## Every rule below fails silently
 *
 * A lax serialize OMITS binaries it could not read, so a lax top-up arranges for `havok.wasm` to be deleted
 * on the next undo. Serializing mid-stream is what froze the tab. Appending every editor save pushes the
 * generation checkpoints out of the twenty-slot history. And a restore that is still writing must never be
 * photographed as the user's own work.
 *
 * The real `runCheckpointSerialize` runs here: only `workbenchStore.serializeFiles` is stubbed, so a
 * serialize that really throws is what reaches the failure branch, and the strict flag is really passed. The
 * fake clock absorbs its retries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The file the report is about: it lands ~25s AFTER the generation checkpointed. */
const LATE_ASSET = '/home/project/public/assets/generated/hero.jpg';
const HOME = '/home/project/src/pages/Home.tsx';

/** What a strict serialize hands back — the code AND the late asset it references. */
function serializedProject() {
  return {
    [HOME]: { type: 'file' as const, content: `<img src="/assets/generated/hero.jpg">`, isBinary: false, size: 38 },
    [LATE_ASSET]: { type: 'file' as const, content: 'AAECAw==', isBinary: true, size: 4 },
  };
}

const createLocalSnapshot = vi.fn(async (_db: unknown, _input: any) => ({ id: 'snp_new', seq: 13 }) as any);
const amendLocalSnapshot = vi.fn(async (_db: unknown, _input: any) => true as boolean);
const listLocalSnapshots = vi.fn(async () => [] as any[]);
const getCurrentLocalSnapshotId = vi.fn(async () => undefined as string | undefined);
const serializeFiles = vi.fn(async (_opts?: { strict?: boolean }) => serializedProject() as any);
const unsavedWorkSet = vi.fn((_value: boolean) => undefined);
const projectIdGet = vi.fn(() => 'prj_1' as string | undefined);

let streaming = false;
let restoreInFlight = false;

vi.mock('~/lib/stores/streaming', () => ({ streamingState: { get: () => streaming } }));
vi.mock('~/lib/stores/restore-flag', () => ({ isRestoreInFlight: () => restoreInFlight }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    serializeFiles: (...args: unknown[]) => serializeFiles(...(args as [{ strict?: boolean }?])),
  },
}));
vi.mock('~/lib/persistence/useChatHistory', () => ({
  projectId: { get: () => projectIdGet() },
  db: {} as IDBDatabase,
  unsavedWork: { set: (value: boolean) => unsavedWorkSet(value) },
}));
vi.mock('~/lib/persistence/local-snapshots', () => ({
  createLocalSnapshot: (...args: unknown[]) => createLocalSnapshot(...(args as [unknown, any])),
  amendLocalSnapshot: (...args: unknown[]) => amendLocalSnapshot(...(args as [unknown, any])),
  listLocalSnapshots: (...args: unknown[]) => listLocalSnapshots(...(args as [])),
  getCurrentLocalSnapshotId: (...args: unknown[]) => getCurrentLocalSnapshotId(...(args as [])),
}));

let refreshSavedCopiesSoon: (reason: string) => void;
const COALESCE_MS = 4_000;

/** The ordinary state: one generation checkpoint exists, and it is both the newest row and the pointer. */
function withExistingCheckpoint() {
  listLocalSnapshots.mockResolvedValue([{ id: 's1', seq: 12, messageId: 'msg_7', kind: undefined }]);
  getCurrentLocalSnapshotId.mockResolvedValue('s1');
}

/**
 * A generation checkpoint that has ALREADY been topped up once — the state a second editor save finds.
 *
 * The top-up row is newest and is the pointer, so `planTopUp` asks for an amend. This is the fixture the
 * whole 20-slot history bound rests on, and until it existed the amend branch of this module had never
 * been executed by anything.
 */
function withPreviousTopUp() {
  listLocalSnapshots.mockResolvedValue([
    { id: 's1', seq: 12, messageId: 'msg_7', kind: undefined },
    { id: 's2', seq: 13, messageId: 'msg_7', kind: 'top-up' },
  ]);
  getCurrentLocalSnapshotId.mockResolvedValue('s2');
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();

  /*
   * Implementations, not just call counts. `clearAllMocks` clears `mock.calls` and leaves
   * implementations in place, so a per-test override below otherwise leaks into every test after it.
   */
  projectIdGet.mockReturnValue('prj_1');
  createLocalSnapshot.mockResolvedValue({ id: 'snp_new', seq: 13, messageId: 'msg_7' });
  amendLocalSnapshot.mockResolvedValue(true);
  listLocalSnapshots.mockResolvedValue([]);
  getCurrentLocalSnapshotId.mockResolvedValue(undefined);
  serializeFiles.mockResolvedValue(serializedProject());
  streaming = false;
  restoreInFlight = false;
  ({ refreshSavedCopiesSoon } = await import('./refresh-saved-copies'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

/** Run the debounce out and let the async push settle. */
async function settle() {
  await vi.runAllTimersAsync();
}

describe('the second top-up amends the first rather than growing the history', () => {
  /*
   * An editor save schedules a top-up every four seconds. Appending each one would push twenty
   * auto-saves through the twenty-slot history in about a minute and evict every generation checkpoint
   * §4.12's undo reaches for — so the second save must rewrite the first top-up, not add a row.
   */
  it('amends the previous top-up and adds no new row', async () => {
    withPreviousTopUp();

    refreshSavedCopiesSoon('editor save');
    await settle();

    expect(amendLocalSnapshot).toHaveBeenCalledTimes(1);
    expect(amendLocalSnapshot.mock.calls[0][1]).toMatchObject({ snapshotId: 's2', files: serializedProject() });

    expect(createLocalSnapshot).not.toHaveBeenCalled();
  });

  /*
   * A refusal is not a failure. Between the read that chose `amend` and the write, a generation can land
   * or the user can hit undo — so the row stops being amendable and the store says so. Appending is
   * always safe, and falling back to it is what stops a lost race from silently dropping the save.
   */
  it('falls back to appending when the store refuses the amend', async () => {
    withPreviousTopUp();
    amendLocalSnapshot.mockResolvedValue(false);
    createLocalSnapshot.mockResolvedValue({ id: 'snp_new', seq: 14, messageId: 'msg_7' });

    refreshSavedCopiesSoon('editor save');
    await settle();

    expect(amendLocalSnapshot).toHaveBeenCalledTimes(1);
    expect(createLocalSnapshot).toHaveBeenCalledTimes(1);
    expect(createLocalSnapshot.mock.calls[0][1]).toMatchObject({ kind: 'top-up', messageId: 'msg_7' });
  });

  /*
   * CONTROL. Amending must be a property of the ROW, not of this module — an implementation that
   * amended unconditionally would pass both tests above while quietly rewriting generation checkpoints,
   * which is the append-only rule broken in the one direction that destroys history.
   */
  it('CONTROL — appends, and never amends, when the current row is a generation checkpoint', async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('editor save');
    await settle();

    expect(amendLocalSnapshot).not.toHaveBeenCalled();
    expect(createLocalSnapshot).toHaveBeenCalledTimes(1);
  });
});

describe('a late file reaches the undo history', () => {
  it('writes a new undo point that holds the late file', async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(createLocalSnapshot).toHaveBeenCalledTimes(1);
    expect(Object.keys(createLocalSnapshot.mock.calls[0][1].files).sort()).toEqual([HOME, LATE_ASSET].sort());
  });

  /*
   * A checkpoint that cannot name the turn it contains makes `checkUnappliedTurn` re-offer the §4.5.4c
   * apply dialog on every mount, forever. The top-up completes the previous turn — it carries its id.
   */
  it("carries the previous checkpoint's messageId forward", async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(createLocalSnapshot.mock.calls[0][1]).toMatchObject({
      projectId: 'prj_1',
      messageId: 'msg_7',
      kind: 'top-up',
    });

    /* The §4.12 version list is user-facing copy, never the caller's log string ("media med_abc123"). */
    expect(createLocalSnapshot.mock.calls[0][1].label).toBe('Unsaved changes');
    expect(createLocalSnapshot.mock.calls[0][1].label).not.toContain('media');
  });

  /*
   * 🔴 STRICT. A lax `serializeFiles` omits binaries it could not read, and this map is restored under
   * `protectNothing` as the whole truth — so a lax top-up arranges for `havok.wasm` to be DELETED on the
   * next reload. That is the defect this module exists to fix, wearing the fix's clothes.
   */
  it('serializes strictly', async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(serializeFiles).toHaveBeenCalledWith({ strict: true });
  });

  /* A render can land before the first generation has checkpointed. */
  it('creates the first checkpoint when there is none', async () => {
    listLocalSnapshots.mockResolvedValue([]);
    getCurrentLocalSnapshotId.mockResolvedValue(undefined);
    createLocalSnapshot.mockResolvedValue({ id: 'snp_first', seq: 0, messageId: undefined });

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(createLocalSnapshot).toHaveBeenCalledTimes(1);
    expect(createLocalSnapshot.mock.calls[0][1].messageId).toBeUndefined();
  });

  /* The seq moved past `syncedSeq`, so the chip must say so in THIS session too, not only after a reload. */
  it('reports unsaved work once the local checkpoint lands', async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(unsavedWorkSet).toHaveBeenCalledWith(true);
  });

  it('does nothing without a project', async () => {
    projectIdGet.mockReturnValue(undefined);

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(createLocalSnapshot).not.toHaveBeenCalled();
  });

  /*
   * A restore's whole job is to write and delete files; a top-up's whole job is to notice files being
   * written and deleted. Composed, they photograph the restore as the user's own work — so a §4.12 undo
   * is immediately followed by a checkpoint of the state it undid. Terminal, not deferred.
   */
  it('skips entirely while a restore is writing over the project', async () => {
    withExistingCheckpoint();
    restoreInFlight = true;

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(serializeFiles).not.toHaveBeenCalled();
    expect(createLocalSnapshot).not.toHaveBeenCalled();
  });

  /*
   * 🔴 AND THE SERIALIZE IS THE LONG PART, so checking only before it is checking at the wrong end.
   *
   * A strict serialize reads the whole project — seconds on a real one, with retries — and a restore
   * that STARTS inside that window hands back a photograph of a tree mid-rewrite: half the old project,
   * half the new. Written as a checkpoint, that torn map is what a later `protectNothing` restore adopts
   * as the whole truth, which is the defect this module exists to fix arriving through its own front
   * door. Discarding costs one debounce; writing it costs the project.
   */
  it('discards a top-up when a restore begins DURING the serialize', async () => {
    withExistingCheckpoint();
    serializeFiles.mockImplementation(async () => {
      restoreInFlight = true;
      return serializedProject();
    });

    refreshSavedCopiesSoon('editor save');
    await settle();

    // It got as far as serializing — this is the post-serialize gate, not the pre-serialize one.
    expect(serializeFiles).toHaveBeenCalled();
    expect(createLocalSnapshot).not.toHaveBeenCalled();
  });

  /* Control for the case above: the same fixture writes when no restore intervenes. */
  it('CONTROL — writes the undo point when no restore intervenes', async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('editor save');
    await settle();

    expect(createLocalSnapshot).toHaveBeenCalledTimes(1);
  });
});

describe('a failed serialize leaves the existing checkpoint exactly as it was', () => {
  /*
   * 🔴 Writing a lax map instead is the deletion described in the header. Writing NOTHING costs one
   * debounce — the next delivery or edit schedules another attempt, and the next generation's checkpoint
   * writes the whole project anyway. There is no delete-one API, so "untouched" IS "not written".
   */
  it('writes no local snapshot when the strict serialize never succeeds', async () => {
    withExistingCheckpoint();
    serializeFiles.mockRejectedValue(new Error('Failed to read 22 binary file(s)'));

    refreshSavedCopiesSoon('media 1');
    await settle();

    expect(createLocalSnapshot).not.toHaveBeenCalled();
    expect(unsavedWorkSet).not.toHaveBeenCalled();
  });

  /* A full browser is a NORMAL outcome on a 5–10MB map. The file is on disk, so nothing is raised at the user. */
  it('does not throw when the browser is full, and claims no unsaved work', async () => {
    withExistingCheckpoint();
    createLocalSnapshot.mockRejectedValue(new DOMException('quota', 'QuotaExceededError'));

    refreshSavedCopiesSoon('media 1');
    await expect(settle()).resolves.not.toThrow();

    expect(unsavedWorkSet).not.toHaveBeenCalled();
  });
});

describe('it never serializes mid-generation (§4.16 — the freeze)', () => {
  /*
   * 🔴 The refresh fired 4s after the first media render landed — squarely mid-stream, while more
   * renders were still arriving — and serializing the project there is what pinned the main thread.
   * While the stream is live it must reschedule, never serialize.
   */
  it('defers while streaming, then writes once the stream ends', async () => {
    withExistingCheckpoint();
    streaming = true;
    refreshSavedCopiesSoon('media 1');

    // The window elapses; push runs, sees the live stream, and reschedules WITHOUT serializing.
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(serializeFiles).not.toHaveBeenCalled();
    expect(createLocalSnapshot).not.toHaveBeenCalled();

    // Stream ends; the rescheduled window fires and the undo point is written — exactly once.
    streaming = false;
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(createLocalSnapshot).toHaveBeenCalledTimes(1);
  });
});

describe('coalescing', () => {
  /*
   * A creation commissions up to four images that land seconds apart, and every write is the WHOLE
   * project. One per image is four rows out of the twenty-slot history that §4.12 undo depends on.
   */
  it('collapses a burst of deliveries into a single write', async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('media 1');
    refreshSavedCopiesSoon('media 2');
    refreshSavedCopiesSoon('media 3');
    refreshSavedCopiesSoon('media 4');
    await settle();

    expect(createLocalSnapshot).toHaveBeenCalledTimes(1);
  });

  /* Control: the coalescing must not be swallowing writes that are genuinely separate. */
  it('still writes again for a delivery after the window closes', async () => {
    withExistingCheckpoint();

    refreshSavedCopiesSoon('media 1');
    await settle();

    refreshSavedCopiesSoon('media 2');
    await settle();

    expect(createLocalSnapshot).toHaveBeenCalledTimes(2);
  });
});
