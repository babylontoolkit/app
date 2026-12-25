/**
 * The undo history of a project, in its own folder (SPEC §4.5.4d, §4.12).
 *
 * ```
 * .btk/history/index.json        the checkpoints, and which one the project stands on
 * .btk/history/<id>.json         one checkpoint: every file of the project and the hash of its bytes
 * .btk/history/files/<hash>      the bytes of a file version the project itself no longer has
 * ```
 *
 * ## Only what changed is stored
 *
 * A checkpoint is a list, not a copy. While a file is unchanged the project's own file IS the stored version. Its bytes
 * are copied into `files/` once, at the last moment they exist: right before the mirror replaces or removes them
 * (`replacing`), or before an edit made in another program is read in (`keepVersion`). So for every file a checkpoint
 * names, its bytes are either in `files/` or still in the project.
 *
 * The one gap: a file changed by another program while the project was CLOSED. Nobody saw the old bytes, so a
 * checkpoint that names them cannot bring that file back. `readVersion` answers `undefined` then, and the caller must
 * leave the file as it is and say so, never delete it.
 *
 * ## Order
 *
 * Checkpoints are ordered by `seq`, never by a clock: clocks tie and go backwards, and the order decides what undo
 * restores and what is dropped.
 *
 * ## Two tabs on one project
 *
 * The index is read again whenever another tab has written it, so both see the same history. Copying a version and
 * replacing the file happen under a lock that is per TAB, like `write-queue.ts`.
 */
import { saving } from '~/config/saving';
import { createScopedLogger } from '~/utils/logger';
import type { ProjectFolder } from './fsa-store';
import type { DiskFileStamp } from './types';
import { queueProjectWrite } from './write-queue';

const logger = createScopedLogger('undo-history');

const HISTORY_DIR = 'history';
const VERSIONS_DIR = `${HISTORY_DIR}/files`;
const INDEX_FILE = `${HISTORY_DIR}/index.json`;

/** Something nothing refers to is removed only when it is older than this: another tab may just be writing it. */
const LEFTOVER_AGE_MS = 60_000;

/** What a checkpoint is, without its files. */
export interface Checkpoint {
  id: string;

  /** Its place in the history. Only `seq` orders checkpoints. */
  seq: number;

  /** The assistant message it was taken after: what "undo this change" looks for. */
  messageId?: string;
  label?: string;

  /**
   * `'top-up'`: taken for files that landed after the turn's own checkpoint (a late render, an editor save). It has
   * the same `messageId`, and is the only kind that may be rewritten (`amend`).
   */
  kind?: 'top-up';
  createdAt: string;
  fileCount: number;
  totalBytes: number;
}

/** Which bytes a file held. */
export interface FileVersion {
  hash: string;
  size: number;
}

/** The project at one moment: which files it had, and which bytes each of them held. */
export interface ProjectPhoto {
  files: Record<string, FileVersion>;

  /** Every folder, so an empty one comes back too. */
  folders: string[];
}

/** Where a photo is taken: the open project, or a copy of it that was kept elsewhere. */
export interface ProjectSource {
  files: readonly string[];
  folders: readonly string[];

  /** The file's bytes. They may be on loan (`spec/sandbox-seam.md`), so they are copied before they are used. */
  read(rel: string): Promise<Uint8Array>;

  /** What each file holds, when that is known already. Only the versions the project lost are read then. */
  versions?: Record<string, FileVersion>;
}

export type CheckpointDetails = Pick<Checkpoint, 'messageId' | 'label' | 'kind'>;

interface HistoryIndex {
  version: 1;

  /** The next `seq` to hand out. */
  nextSeq: number;

  /** The checkpoint the project stands on: the newest, or an older one after an undo. */
  currentId?: string;

  /** The `seq` of the checkpoint that was current at the last save to the repository. */
  syncedSeq?: number;
  checkpoints: Checkpoint[];
}

const EMPTY_INDEX: HistoryIndex = { version: 1, nextSeq: 0, checkpoints: [] };

export class UndoHistory {
  readonly #folder: ProjectFolder;
  #index: HistoryIndex = EMPTY_INDEX;
  #indexStamp?: DiskFileStamp;
  #photos = new Map<string, ProjectPhoto>();

  /** Photos that are not in the index yet. What they name must not be cleaned up. */
  #unsaved = new Set<ProjectPhoto>();

  /** Versions some checkpoint needs, per file. It may name more than that, never less. */
  #wanted = new Map<string, Set<string>>();

  /** Hashes in `files/`. */
  #stored = new Set<string>();

  /** What the project's own file is known to hold, so it is not read again for every photo. */
  #onDisk = new Map<string, string>();
  #lockEnd: Promise<unknown> = Promise.resolve();

  private constructor(folder: ProjectFolder) {
    this.#folder = folder;
  }

  static async open(folder: ProjectFolder): Promise<UndoHistory> {
    const history = new UndoHistory(folder);

    await history.#refresh();

    return history;
  }

  /* ------------------------------------------------------------------------------- questions */

  /** Every checkpoint, OLDEST FIRST. */
  async list(): Promise<Checkpoint[]> {
    await this.#refresh();

    return [...this.#index.checkpoints];
  }

  /** The checkpoint the project stands on, and whether nothing was taken after it. */
  async current(): Promise<(Checkpoint & { isNewest: boolean }) | undefined> {
    await this.#refresh();

    const { checkpoints, currentId } = this.#index;
    const checkpoint = checkpoints.find(({ id }) => id === currentId);

    return checkpoint && { ...checkpoint, isNewest: checkpoint.seq === checkpoints[checkpoints.length - 1].seq };
  }

  /** How far the project has moved, and how far it was saved to the repository. */
  async syncState(): Promise<{ localSeq?: number; syncedSeq?: number; messageId?: string }> {
    const current = await this.current();

    return { localSeq: current?.seq, syncedSeq: this.#index.syncedSeq, messageId: current?.messageId };
  }

  /** @returns `undefined` when the checkpoint is gone, or its list cannot be read. */
  async read(id: string): Promise<ProjectPhoto | undefined> {
    await this.#refresh();

    return this.#photos.get(id);
  }

  /**
   * The bytes a checkpoint has for one file.
   * @returns `undefined` when they no longer exist anywhere: the file was changed outside while the project was closed.
   */
  async readVersion(rel: string, { hash }: FileVersion): Promise<Uint8Array | undefined> {
    const data = await this.#folder.openDataFolder({ create: false });

    for (const read of [() => data?.readFile(`${VERSIONS_DIR}/${hash}`), () => this.#folder.readFile(rel)]) {
      const bytes = await read();

      if (bytes && (await hashOf(bytes)) === hash) {
        return bytes;
      }
    }

    return undefined;
  }

  /* ----------------------------------------------------------------------------- checkpoints */

  /**
   * Take a photo of the project, and make sure every version in it can be read back.
   * @throws When a file cannot be read. A photo with a file missing would delete that file on undo.
   */
  async photograph(source: ProjectSource): Promise<ProjectPhoto> {
    const photo: ProjectPhoto = { files: {}, folders: [...source.folders] };

    this.#unsaved.add(photo);

    try {
      for (const rel of source.files) {
        let bytes: Uint8Array | undefined;
        const read = async () => (bytes ??= new Uint8Array(await source.read(rel)));
        const version = source.versions?.[rel] ?? (await versionOf(await read()));

        photo.files[rel] = version;
        await this.#locked(() => this.#makeReadable(rel, version.hash, read));
      }
    } catch (error) {
      this.#unsaved.delete(photo);
      throw error;
    }

    return photo;
  }

  /** Forget a photo that will not become a checkpoint. */
  discard(photo: ProjectPhoto): void {
    this.#unsaved.delete(photo);
  }

  /**
   * Add a checkpoint and stand the project on it.
   * @param options.unlessUnchanged Add nothing when the project is exactly the checkpoint it already stands on.
   * @param options.keep A checkpoint that must survive, however old it is: the one about to be restored.
   */
  add(
    photo: ProjectPhoto,
    details: CheckpointDetails,
    options: { unlessUnchanged?: boolean; keep?: string } = {},
  ): Promise<Checkpoint> {
    return this.#change(async () => {
      const current = this.#index.checkpoints.find(({ id }) => id === this.#index.currentId);
      const currentPhoto = current && this.#photos.get(current.id);

      if (options.unlessUnchanged && current && currentPhoto && isSameProject(currentPhoto, photo)) {
        return current;
      }

      const checkpoint: Checkpoint = {
        id: newCheckpointId(),
        seq: this.#index.nextSeq,
        ...details,
        createdAt: new Date().toISOString(),
        ...measure(photo),
      };

      await this.#write(checkpoint, photo, { currentId: checkpoint.id, nextSeq: checkpoint.seq + 1 }, options.keep);

      return checkpoint;
    }).finally(() => this.discard(photo));
  }

  /**
   * Rewrite a top-up in place, so that saving a file every few seconds does not push the real checkpoints out.
   * @returns `false`, with nothing written, unless it is a top-up, the newest, and the one the project stands on. After
   *   an undo the project stands on an older one, and rewriting that would destroy what the user went back to.
   */
  amend(id: string, photo: ProjectPhoto): Promise<boolean> {
    return this.#change(async () => {
      const { checkpoints, currentId } = this.#index;
      const newest = checkpoints[checkpoints.length - 1];

      if (newest?.id !== id || currentId !== id || newest.kind !== 'top-up') {
        return false;
      }

      await this.#write({ ...newest, createdAt: new Date().toISOString(), ...measure(photo) }, photo, {});

      return true;
    }).finally(() => this.discard(photo));
  }

  /** Put a checkpoint from elsewhere in its own place in the history. The project keeps standing where it does. */
  insert(checkpoint: Checkpoint, photo: ProjectPhoto): Promise<void> {
    return this.#change(async () => {
      if (!this.#index.checkpoints.some(({ id }) => id === checkpoint.id)) {
        await this.#write({ ...checkpoint, ...measure(photo) }, photo, {
          nextSeq: Math.max(this.#index.nextSeq, checkpoint.seq + 1),
        });
      }
    }).finally(() => this.discard(photo));
  }

  /**
   * Continue an older history: its checkpoints can then be put in front of the ones here, with their own numbers. The
   * ones here move up when they are in the way, as they are when another browser used the project first.
   */
  continueFrom(start: { nextSeq: number; syncedSeq?: number }): Promise<void> {
    return this.#change(async () => {
      const { checkpoints, nextSeq, syncedSeq } = this.#index;

      if (checkpoints.length === 0) {
        if (nextSeq < start.nextSeq) {
          await this.#writeIndex({ ...this.#index, ...start });
        }

        return;
      }

      const up = start.nextSeq - checkpoints[0].seq;

      if (up > 0) {
        await this.#writeIndex({
          ...this.#index,
          nextSeq: nextSeq + up,
          syncedSeq: syncedSeq === undefined ? undefined : syncedSeq + up,
          checkpoints: checkpoints.map((checkpoint) => ({ ...checkpoint, seq: checkpoint.seq + up })),
        });
      }
    });
  }

  /** Stand the project on another checkpoint, after its files were restored. The later ones stay. */
  standOn(id: string): Promise<void> {
    return this.#change(() => this.#writeIndex({ ...this.#index, currentId: id }));
  }

  /** The repository now has the checkpoint the project stands on. Call it only after a save has landed. */
  markSynced(): Promise<void> {
    return this.#change(async () => {
      const current = this.#index.checkpoints.find(({ id }) => id === this.#index.currentId);

      if (current) {
        await this.#writeIndex({ ...this.#index, syncedSeq: current.seq });
      }
    });
  }

  /* --------------------------------------------------------------------- keeping old versions */

  /**
   * Replace or remove a file or folder of the project, keeping the versions a checkpoint needs first. Every write to
   * the project's own files goes through here.
   *
   * A version that cannot be kept does not stop the write: the user's current work comes before their undo history.
   */
  replacing<Result>(rel: string, write: () => Promise<Result>): Promise<Result> {
    return this.#locked(async () => {
      try {
        await this.#refresh();

        for (const path of this.#wantedIn(rel)) {
          const bytes = await this.#folder.readFile(path);

          if (bytes) {
            await this.#store(path, await hashOf(bytes), bytes);
          }
        }
      } catch (error) {
        logger.error(`Could not keep the earlier version of ${rel} for undo`, error);
      }

      for (const path of [...this.#onDisk.keys()]) {
        if (path === rel || path.startsWith(`${rel}/`)) {
          this.#onDisk.delete(path);
        }
      }

      return write();
    });
  }

  /** Keep a version whose file another program has already replaced. Never rejects. */
  async keepVersion(rel: string, bytes: Uint8Array): Promise<void> {
    try {
      await this.#locked(async () => {
        this.#onDisk.delete(rel);

        if (this.#wanted.has(rel)) {
          const copy = new Uint8Array(bytes);

          await this.#store(rel, await hashOf(copy), copy);
        }
      });
    } catch (error) {
      logger.error(`Could not keep the earlier version of ${rel} for undo`, error);
    }
  }

  /** Note that a checkpoint needs this version, and store it unless the project's own file still holds it. */
  async #makeReadable(rel: string, hash: string, read: () => Promise<Uint8Array>): Promise<void> {
    this.#want(rel, hash);

    if (this.#stored.has(hash) || this.#onDisk.get(rel) === hash) {
      return;
    }

    const own = await this.#folder.readFile(rel);

    if (own && (await hashOf(own)) === hash) {
      this.#onDisk.set(rel, hash);
    } else {
      await this.#store(rel, hash, await read());
    }
  }

  async #store(rel: string, hash: string, bytes: Uint8Array): Promise<void> {
    if (this.#stored.has(hash) || !this.#wanted.get(rel)?.has(hash)) {
      return;
    }

    const data = await this.#folder.openDataFolder({ create: true });

    await data.writeFile(`${VERSIONS_DIR}/${hash}`, bytes);
    this.#stored.add(hash);
  }

  #want(rel: string, hash: string): void {
    const versions = this.#wanted.get(rel);

    if (versions) {
      versions.add(hash);
    } else {
      this.#wanted.set(rel, new Set([hash]));
    }
  }

  /** The files at or under this path that some checkpoint needs. */
  #wantedIn(rel: string): string[] {
    return [...this.#wanted.keys()].filter((path) => path === rel || path.startsWith(`${rel}/`));
  }

  /** One at a time: a version must not slip away between being looked at and being replaced. */
  #locked<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.#lockEnd.then(work);

    this.#lockEnd = result.catch(() => undefined);

    return result;
  }

  /* -------------------------------------------------------------------------------- the disk */

  #change<Result>(work: () => Promise<Result>): Promise<Result> {
    return queueProjectWrite(this.#folder, async () => {
      await this.#refresh();

      return work();
    });
  }

  /** The checkpoint's list first, then the index that names it: a tab closed in between leaves a leftover, no hole. */
  async #write(
    checkpoint: Checkpoint,
    photo: ProjectPhoto,
    change: Partial<HistoryIndex>,
    keep?: string,
  ): Promise<void> {
    const data = await this.#folder.openDataFolder({ create: true });

    await data.writeFile(photoPath(checkpoint.id), JSON.stringify(photo));
    this.#photos.set(checkpoint.id, photo);

    const checkpoints = [...this.#index.checkpoints.filter(({ id }) => id !== checkpoint.id), checkpoint].sort(
      (left, right) => left.seq - right.seq,
    );
    const next = { ...this.#index, ...change, checkpoints };

    await this.#writeIndex({ ...next, checkpoints: this.#withinLimits(next, keep) });
    await this.#removeLeftovers(data);
  }

  async #writeIndex(index: HistoryIndex): Promise<void> {
    const data = await this.#folder.openDataFolder({ create: true });

    this.#indexStamp = await data.writeFile(INDEX_FILE, JSON.stringify(index, null, 2) + '\n');
    this.#index = index;
  }

  /** Drop the oldest checkpoints until the history fits, never the one the project stands on. */
  #withinLimits({ checkpoints, currentId }: HistoryIndex, keep: string | undefined): Checkpoint[] {
    let kept = checkpoints;

    while (kept.length > saving.undoHistoryVersions || this.#storedBytesFor(kept) > saving.undoHistoryMaxBytes) {
      const oldest = kept.find(({ id }) => id !== currentId && id !== keep);

      if (!oldest) {
        break;
      }

      kept = kept.filter((checkpoint) => checkpoint !== oldest);
    }

    return kept;
  }

  #storedBytesFor(checkpoints: Checkpoint[]): number {
    const sizes = new Map<string, number>();

    for (const { id } of checkpoints) {
      for (const { hash, size } of Object.values(this.#photos.get(id)?.files ?? {})) {
        if (this.#stored.has(hash)) {
          sizes.set(hash, size);
        }
      }
    }

    return [...sizes.values()].reduce((total, size) => total + size, 0);
  }

  /** Remove the lists and versions that no checkpoint needs. What cannot be removed only takes space. */
  async #removeLeftovers(data: ProjectFolder): Promise<void> {
    const ids = new Set(this.#index.checkpoints.map(({ id }) => id));

    for (const id of [...this.#photos.keys()]) {
      if (!ids.has(id)) {
        this.#photos.delete(id);
      }
    }

    const needed = new Set(
      [...this.#photos.values(), ...this.#unsaved].flatMap((photo) =>
        Object.values(photo.files).map(({ hash }) => hash),
      ),
    );
    const isOld = ({ lastModified }: DiskFileStamp) => lastModified < Date.now() - LEFTOVER_AGE_MS;

    try {
      for (const [path, stamp] of Object.entries(await data.listFiles(HISTORY_DIR))) {
        if (path !== INDEX_FILE && !ids.has(idOfPhotoPath(path)) && isOld(stamp)) {
          await data.remove(path);
        }
      }

      for (const [path, stamp] of Object.entries(await data.listFiles(VERSIONS_DIR))) {
        const hash = path.slice(VERSIONS_DIR.length + 1);

        if (!needed.has(hash) && isOld(stamp)) {
          // Under the lock, and gone from the list first: a photo taken meanwhile then stores it again.
          await this.#locked(async () => {
            if (![...this.#unsaved].some((photo) => Object.values(photo.files).some((file) => file.hash === hash))) {
              this.#stored.delete(hash);
              await data.remove(path);
            }
          });
        }
      }
    } catch (error) {
      logger.warn(`Could not clean up the undo history of ${this.#folder.name}: ${(error as Error)?.message}`);
    }
  }

  /** Read the history when it is not known yet, or another tab has changed it. */
  async #refresh(): Promise<void> {
    const data = await this.#folder.openDataFolder({ create: false });
    const stamp = await data?.stat(INDEX_FILE);

    // Nothing there, or written by us.
    if (
      !data ||
      !stamp ||
      (stamp.lastModified === this.#indexStamp?.lastModified && stamp.size === this.#indexStamp.size)
    ) {
      return;
    }

    const index = parseIndex(await data.readText(INDEX_FILE));

    this.#stored = new Set(
      Object.keys(await data.listFiles(VERSIONS_DIR)).map((path) => path.slice(VERSIONS_DIR.length + 1)),
    );

    const readable: Checkpoint[] = [];

    for (const checkpoint of index.checkpoints) {
      const photo = this.#photos.get(checkpoint.id);
      const isKnown = photo && checkpoint.kind !== 'top-up';
      const current = isKnown ? photo : parsePhoto(await data.readText(photoPath(checkpoint.id)));

      if (!current) {
        logger.error(`The undo history of ${this.#folder.name} lost the files of checkpoint ${checkpoint.id}`);
        continue;
      }

      readable.push(checkpoint);
      this.#photos.set(checkpoint.id, current);

      for (const [rel, { hash }] of Object.entries(current.files)) {
        this.#want(rel, hash);
      }
    }

    this.#index = { ...index, checkpoints: readable };
    this.#indexStamp = stamp;
  }
}

/* ------------------------------------------------------------------------------------ helpers */

function newCheckpointId(): string {
  return `cp_${crypto.randomUUID()}`;
}

function photoPath(id: string): string {
  return `${HISTORY_DIR}/${id}.json`;
}

function idOfPhotoPath(path: string): string {
  return path.slice(HISTORY_DIR.length + 1).replace(/\.json$/, '');
}

export async function versionOf(bytes: Uint8Array): Promise<FileVersion> {
  return { hash: await hashOf(bytes), size: bytes.byteLength };
}

async function hashOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function measure(photo: ProjectPhoto): Pick<Checkpoint, 'fileCount' | 'totalBytes'> {
  const files = Object.values(photo.files);

  return { fileCount: files.length, totalBytes: files.reduce((total, { size }) => total + size, 0) };
}

/** The same files with the same bytes. Folders do not count: an empty one is not a change worth an undo step. */
export function isSameProject(left: ProjectPhoto, right: ProjectPhoto): boolean {
  const paths = Object.keys(left.files);

  return (
    paths.length === Object.keys(right.files).length &&
    paths.every((rel) => left.files[rel].hash === right.files[rel]?.hash)
  );
}

/** A damaged index starts a new history. The project itself is not touched by that. */
function parseIndex(text: string | undefined): HistoryIndex {
  const value = parseJson(text) as HistoryIndex | undefined;

  if (!value || typeof value.nextSeq !== 'number' || !Array.isArray(value.checkpoints)) {
    logger.error('The undo history could not be read, so a new one is started');

    return EMPTY_INDEX;
  }

  return value;
}

function parsePhoto(text: string | undefined): ProjectPhoto | undefined {
  const value = parseJson(text) as ProjectPhoto | undefined;

  return value && typeof value.files === 'object' && Array.isArray(value.folders) ? value : undefined;
}

function parseJson(text: string | undefined): unknown {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}
