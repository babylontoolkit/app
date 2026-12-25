/**
 * The write-through MIRROR: every change in the sandbox lands in the project's folder on disk
 * (SPEC §4.5.4d). The disk is the copy the user can open in VS Code, so it must always equal what is
 * on screen — not "at the next checkpoint", but as each file lands.
 *
 * ## Where the changes come from
 *
 * The same stream that fills `FilesStore`: `sandbox.watchPaths`. It is VFS-level on Nodepod, so it sees
 * an agent's `<boltAction type="file">`, an editor save, a `restoreFiles` (undo, pull, import), a
 * media render landing, a folder import — every writer, with no writer needing to know the mirror
 * exists. That is the property that makes this a mirror rather than a sixth "when do we save" rule.
 *
 * ## Coalesced, and RESTORE-AWARE
 *
 * Writes are kept per path and drained on a short trailing window (`CoalescedTask`), never while a
 * restore is in flight. A restore is the one writer whose bytes may ALREADY be on disk — a mount FROM
 * the disk folder replays the whole project through the watcher — and rewriting 30 MB of media on every
 * open is the kind of cost that does not throw. So an event that arrives during a restore is marked, and the
 * drain COMPARES bytes before writing those. The same compare runs whenever the disk's stamp differs
 * from the one the mirror last recorded, which is how an external edit (VS Code) that the poll has
 * just copied INTO the sandbox does not bounce straight back out.
 *
 * ## A change is OUTSTANDING until it is on the disk
 *
 * The folder is the only copy of the project, so a change that could not be written is never given up
 * (`spec/fail-loud.md`). Its path stays here with its error, is tried again after a growing delay for as long
 * as the project is open, and keeps the *Not saved* bar on screen, whatever else was written meanwhile. Nothing
 * reads an outstanding path from the disk into the sandbox (`external-changes.ts`): the disk is behind there.
 * One path that fails never holds up another. Only a newer change to the same path replaces it.
 *
 * ## The version it replaces is kept
 *
 * Every write to and removal from the project's own files happens here, so this is where the undo history keeps the
 * bytes that are about to go (`UndoHistory.replacing`).
 */
import { CoalescedTask } from '~/lib/persistence/coalesce';
import { toProjectRelativePath } from '~/lib/common/sandbox-paths';
import type { SandboxProvider, SandboxWatchEvent } from '~/lib/sandbox/types';
import type { ProjectFolder } from './fsa-store';
import { sameBytes } from './scan';
import type { DiskIndex } from './types';
import type { UndoHistory } from './undo-history';

type ChangeOp = 'write' | 'delete' | 'mkdir';

/** One change that is not on the disk yet. */
interface OutstandingChange {
  op: ChangeOp;

  /** It happened while a restore was in flight → compare with the disk before writing. */
  compare: boolean;

  /**
   * It replaces a removal of the same path that never reached the disk, so what the disk still has there from
   * before must go first: the old files of a folder made again, or a file where a folder is now (and the reverse).
   */
  followsRemoval: boolean;

  /** `waiting`: it failed and is tried again later, so it does not hold up the rest. */
  state: 'ready' | 'writing' | 'waiting';

  /** Why this path is not saved, as the user reads it. Stays until the path is written, also while it is retried. */
  error?: string;
}

export interface MirrorStatus {
  /** Changes not on the disk yet, the failed ones included. */
  pending: number;

  /** How many of them could not be written. */
  failed: number;
  lastWriteAt?: number;

  /** The first of those failures: the path and the disk's own words. */
  error?: string;
}

export interface MirrorDeps {
  sandbox: Pick<SandboxProvider, 'fs' | 'watchPaths' | 'workdir'>;
  folder: ProjectFolder;
  excludeGlobs: readonly string[];
  isRestoreInFlight: () => boolean;

  /** Keeps what a checkpoint needs before it is replaced. */
  history?: Pick<UndoHistory, 'replacing'>;
  onStatus: (status: MirrorStatus) => void;
  delayMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const DEFAULT_DELAY_MS = 300;

/** The wait before each new round of tries; the last one repeats. The same steps as for conversations. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

export class LocalMirror {
  /** `rel → stamp` of what the mirror last saw on disk. Shared with the external-change poll. */
  readonly index: DiskIndex;

  /** In the order things happened: what is under a removed folder comes after its removal. */
  #outstanding = new Map<string, OutstandingChange>();

  /** Paths whose next event is the ECHO of a write the poll just made into the sandbox — compare, once. */
  #compareNext = new Set<string>();
  #task: CoalescedTask;
  #deps: MirrorDeps;
  #lastWriteAt?: number;
  #draining?: Promise<void>;
  #retryTimer: unknown;
  #failedRounds = 0;
  #unsubscribe?: () => void;
  #stopped = false;

  constructor(deps: MirrorDeps, initialIndex: DiskIndex = {}) {
    this.#deps = deps;
    this.index = { ...initialIndex };
    this.#task = new CoalescedTask({
      delayMs: deps.delayMs ?? DEFAULT_DELAY_MS,
      isBusy: deps.isRestoreInFlight,
      run: () => this.drain(),
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
    });
  }

  /** Changes not on the disk yet, the failed ones included. */
  get pending(): number {
    return this.#outstanding.size;
  }

  /** Are there changes to write now? Failed ones that wait for their next try do not count. */
  get hasWritesDue(): boolean {
    return [...this.#outstanding.values()].some(({ state }) => state !== 'waiting');
  }

  get status(): MirrorStatus {
    const errors = [...this.#outstanding.values()].flatMap(({ error }) => error ?? []);

    return {
      pending: this.#outstanding.size,
      failed: errors.length,
      lastWriteAt: this.#lastWriteAt,
      error: errors[0],
    };
  }

  /** Is the disk behind at this path? Then its file there must not be taken as the user's. */
  isOutstanding(rel: string): boolean {
    return (
      this.#outstanding.has(rel) || ancestorsOf(rel).some((folder) => this.#outstanding.get(folder)?.op === 'delete')
    );
  }

  /** Subscribe to the sandbox. Returns the stop function; `stop()` is the same thing. */
  start(): () => void {
    const { sandbox, excludeGlobs } = this.#deps;

    this.#unsubscribe = sandbox.watchPaths(
      { include: [`${sandbox.workdir}/**`], exclude: [...excludeGlobs], includeContent: false },
      (events) => this.#onEvents(events),
    );

    return () => this.stop();
  }

  /** For good: what is outstanding belongs to this project and goes with it, and no status is reported any more. */
  stop(): void {
    this.#stopped = true;
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#task.cancel();
    this.#cancelRetry();
    this.#outstanding.clear();
  }

  /**
   * The external-change poll is about to write `rel` INTO the sandbox from the disk. The watcher will
   * report that write back here; without this the mirror would write the same bytes out again with a
   * new mtime, which the next poll would read as another external change — a loop that never throws.
   */
  expectEcho(rel: string): void {
    this.#compareNext.add(rel);
  }

  /** Feed events directly — the watcher's callback, exposed for tests. */
  accept(events: SandboxWatchEvent[]): void {
    this.#onEvents(events);
  }

  /**
   * Write EVERY file the store knows to disk — a newly created project, or a project mounted from
   * somewhere other than the disk into a folder that did not exist yet. Compare-before-write, so a
   * folder that already holds the bytes costs a read per file rather than a write.
   */
  async syncAll(relPaths: readonly string[]): Promise<void> {
    for (const rel of relPaths) {
      if (!this.#deps.folder.isIgnored(rel)) {
        this.#add(rel, 'write', true);
      }
    }

    await this.drain();
  }

  /** Try every failed change again now. Resolves when each was tried; one that fails again stays outstanding. */
  async retryNow(): Promise<void> {
    this.#cancelRetry();
    this.#failedRounds = 0;
    this.#wakeWaiting();
    await this.drain();
  }

  /** Write what is due now. Never rejects: a failure is in the status. */
  async drain(): Promise<void> {
    // One at a time, or a folder's removal could pass a file that was written into it afterwards.
    while (this.#draining) {
      await this.#draining;
    }

    this.#draining = this.#writeAllDue();

    try {
      await this.#draining;
    } finally {
      this.#draining = undefined;
    }
  }

  async #writeAllDue(): Promise<void> {
    for (let next = this.#nextDue(); next && !this.#stopped; next = this.#nextDue()) {
      const [rel, change] = next;
      const removal = ancestorsOf(rel)
        .map((folder) => this.#outstanding.get(folder))
        .find((above) => above?.op === 'delete' && above.state === 'waiting');

      if (removal) {
        // Written now, it would be deleted with the old folder later. They are tried again together, in order.
        change.state = 'waiting';
        change.error = removal.error;
      } else {
        await this.#try(rel, change);
      }

      this.#publish();
    }

    this.#scheduleRetry();
  }

  #nextDue(): [string, OutstandingChange] | undefined {
    for (const entry of this.#outstanding) {
      if (entry[1].state === 'ready') {
        return entry;
      }
    }

    return undefined;
  }

  async #try(rel: string, change: OutstandingChange): Promise<void> {
    change.state = 'writing';

    try {
      await this.#apply(rel, change);

      if (change.error) {
        // The disk takes writes again, so the rest need not wait long.
        this.#failedRounds = 0;
      }

      // A newer change to the same path may have arrived meanwhile. It is still to be written.
      if (this.#outstanding.get(rel) === change) {
        this.#outstanding.delete(rel);
      }
    } catch (error) {
      change.state = 'waiting';
      change.error = `${rel}: ${error instanceof Error ? error.message : String(error)}`;

      const newest = this.#outstanding.get(rel);

      if (newest) {
        newest.error = change.error;
      }
    }
  }

  #scheduleRetry(): void {
    if (this.#stopped || this.#retryTimer !== undefined) {
      return;
    }

    if (![...this.#outstanding.values()].some(({ state }) => state === 'waiting')) {
      this.#failedRounds = 0;
      return;
    }

    const { setTimer = (run: () => void, ms: number): unknown => setTimeout(run, ms) } = this.#deps;
    const delayMs = RETRY_DELAYS_MS[Math.min(this.#failedRounds, RETRY_DELAYS_MS.length - 1)];

    this.#failedRounds++;
    this.#retryTimer = setTimer(() => {
      this.#retryTimer = undefined;
      this.#wakeWaiting();
      this.#task.request();
    }, delayMs);
  }

  #cancelRetry(): void {
    const { clearTimer = (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) } = this.#deps;

    if (this.#retryTimer !== undefined) {
      clearTimer(this.#retryTimer);
      this.#retryTimer = undefined;
    }
  }

  #wakeWaiting(): void {
    for (const change of this.#outstanding.values()) {
      if (change.state === 'waiting') {
        change.state = 'ready';
      }
    }
  }

  #onEvents(events: SandboxWatchEvent[]): void {
    if (this.#stopped) {
      return;
    }

    const compare = this.#deps.isRestoreInFlight();

    for (const event of events) {
      const rel = toProjectRelativePath(event.path);

      if (rel.length === 0 || this.#deps.folder.isIgnored(rel)) {
        continue;
      }

      switch (event.type) {
        case 'add_file':
        case 'change':
          this.#add(rel, 'write', compare);
          break;
        case 'remove_file':
        case 'remove_dir':
          this.#add(rel, 'delete', compare);
          break;
        case 'add_dir':
          this.#add(rel, 'mkdir', compare);
          break;
        default:
          break;
      }
    }

    this.#publish();
    this.#task.request();
  }

  /** Note a change. It replaces what is outstanding for the same path, and is due at once. */
  #add(rel: string, op: ChangeOp, compare: boolean): void {
    const previous = this.#outstanding.get(rel);

    /*
     * A delete of a directory supersedes every outstanding change beneath it — writing `src/a.ts` after
     * `rm -r src` would resurrect a file the user just removed.
     */
    if (op === 'delete') {
      for (const key of [...this.#outstanding.keys()]) {
        if (key.startsWith(`${rel}/`)) {
          this.#outstanding.delete(key);
        }
      }
    }

    // Re-inserting moves the path to the END of the map, so the order stays the order things happened.
    this.#outstanding.delete(rel);
    this.#outstanding.set(rel, {
      op,
      compare,
      followsRemoval: op !== 'delete' && (previous?.op === 'delete' || previous?.followsRemoval === true),
      state: 'ready',
      error: previous?.error,
    });
  }

  async #apply(rel: string, change: OutstandingChange): Promise<void> {
    switch (change.op) {
      case 'delete':
        await this.#remove(rel);
        this.#forget(rel);
        break;
      case 'mkdir':
        if (change.followsRemoval) {
          await this.#removeFileAt(rel);
          await this.#removeLeftovers(rel);
        }

        await this.#deps.folder.mkdir(rel);
        break;
      case 'write':
        if (change.followsRemoval && (await this.#deps.folder.hasFolder(rel))) {
          await this.#remove(rel);
          this.#forget(rel);
        }

        await this.#write(rel, change.compare);
        break;
    }
  }

  /** The disk no longer has this path, nor anything under it. */
  #forget(rel: string): void {
    for (const key of this.#knownPathsIn(rel)) {
      delete this.index[key];
    }

    delete this.index[rel];
  }

  #knownPathsIn(folder: string): string[] {
    return Object.keys(this.index).filter((key) => key.startsWith(`${folder}/`));
  }

  /** Make room for a folder where the disk still has a file. */
  async #removeFileAt(rel: string): Promise<void> {
    if (await this.#deps.folder.stat(rel)) {
      await this.#remove(rel);
      delete this.index[rel];
    }
  }

  /** Remove the files of `folder` that only the disk still has. */
  async #removeLeftovers(folder: string): Promise<void> {
    for (const rel of this.#knownPathsIn(folder)) {
      if (!(await this.#readSandbox(rel)) && !this.#stopped) {
        await this.#remove(rel);
        delete this.index[rel];
      }
    }
  }

  #remove(rel: string): Promise<void> {
    return this.#replace(rel, () => this.#deps.folder.remove(rel));
  }

  #replace<Result>(rel: string, write: () => Promise<Result>): Promise<Result> {
    const { history } = this.#deps;

    return history ? history.replacing(rel, write) : write();
  }

  /** A COPY of the sandbox's bytes: the provider's are on loan (spec/sandbox-seam.md). `undefined` = not there. */
  async #readSandbox(rel: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await this.#deps.sandbox.fs.readFile(rel));
    } catch {
      return undefined;
    }
  }

  async #write(rel: string, isFromRestore: boolean): Promise<void> {
    const { folder } = this.#deps;
    const bytes = await this.#readSandbox(rel);

    /*
     * Gone between the event and now: the removal that follows will speak for it. Stopped: the sandbox may
     * already hold ANOTHER project's file of this name, which must not reach this folder.
     */
    if (!bytes || this.#stopped) {
      return;
    }

    /*
     * Compare before writing when (a) the event came from a restore, or (b) the disk moved since we
     * last recorded it — i.e. someone else wrote this file (an external edit the poll has just copied
     * in). Either way the bytes may already be identical, and an identical write is pure cost — plus,
     * on (b), the write would bounce the external edit straight back out with a new stamp.
     */
    const known = this.index[rel];
    let shouldCompare = isFromRestore || this.#compareNext.delete(rel);

    if (!shouldCompare) {
      const stamp = await folder.stat(rel);
      shouldCompare = stamp !== undefined && (known === undefined || stamp.lastModified !== known.lastModified);
    }

    if (shouldCompare) {
      const onDisk = await folder.readStamped(rel);

      if (onDisk && sameBytes(onDisk.bytes, bytes)) {
        this.index[rel] = onDisk.stamp;
        return;
      }
    }

    this.index[rel] = await this.#replace(rel, () => folder.writeFile(rel, bytes));
    this.#lastWriteAt = (this.#deps.now ?? Date.now)();
  }

  #publish(): void {
    if (!this.#stopped) {
      this.#deps.onStatus(this.status);
    }
  }
}

/** The folders a path is in: `src/a/b.ts` → `src`, `src/a`. */
function ancestorsOf(rel: string): string[] {
  const segments = rel.split('/');

  return segments.slice(1).map((_, index) => segments.slice(0, index + 1).join('/'));
}
