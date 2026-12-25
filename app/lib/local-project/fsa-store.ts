/**
 * A project folder over a `LocalDirectoryHandle` (SPEC §4.5.4d).
 *
 * The one place that walks, reads and writes the user's disk. Everything is project-relative and
 * validated: the mirror hands in paths the SANDBOX reported, and a sandbox path that somehow escaped
 * the project (`../`, an absolute path) must never be able to write outside the folder the user chose.
 * That is a wall, not tidiness — this module has write access to a real directory on a real machine.
 */
import {
  PROJECT_MARKER_FILE,
  type DiskFileStamp,
  type DiskIndex,
  type LocalDirectoryHandle,
  type LocalFileHandle,
  type ProjectMarker,
} from './types';
import { buildProjectMarker, candidateDirNames, parseProjectMarker, pickOwnFolder, slugForFolder } from './dir-name';
import { DATA_GITIGNORE_CONTENT, DATA_GITIGNORE_FILE, isProjectDataPath, PROJECT_DATA_DIR } from './project-format';

export class LocalPathError extends Error {
  constructor(rel: string, reason: string) {
    super(`Refusing to touch "${rel}" on disk: ${reason}`);
    this.name = 'LocalPathError';
  }
}

export class FolderTooLargeError extends Error {
  readonly count: number;
  readonly limit: number;

  constructor(count: number, limit: number) {
    super(`This folder holds more than ${limit.toLocaleString()} files (${count.toLocaleString()} counted).`);
    this.name = 'FolderTooLargeError';
    this.count = count;
    this.limit = limit;
  }
}

/**
 * Split a project-relative path into segments, refusing anything that could leave the folder or reach the
 * project's own chats and facts in `.btk/` (those have their own door, `ProjectFolder.openDataFolder`).
 */
export function splitRelativePath(rel: string): string[] {
  if (rel.length === 0 || rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:/.test(rel)) {
    throw new LocalPathError(rel, 'not a project-relative path');
  }

  const segments = rel.split('/');

  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.includes('\\')) {
      throw new LocalPathError(rel, 'contains an empty, "." or ".." segment');
    }
  }

  if (isProjectDataPath(rel)) {
    throw new LocalPathError(rel, "holds the project's chats and details, not a project file");
  }

  return segments;
}

export interface ProjectFolderOptions {
  /** Directory NAMES never read or written, at any depth — `MAP_EXCLUDED_DIRS` at the call site. */
  isExcludedDir: (name: string) => boolean;

  /** Refuse to read a folder holding more files than this. */
  maxFiles?: number;
}

export interface DiskTree {
  /** Project-relative path → bytes, files only. */
  files: Record<string, Uint8Array>;

  /** Project-relative paths of every directory seen, so empty folders survive the round trip. */
  directories: string[];
  index: DiskIndex;
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError');
}

/** A file's bytes and the stamp they were read under — one moment, never a mix of two versions. */
export interface StampedFile {
  bytes: Uint8Array;
  stamp: DiskFileStamp;
}

/** How often a read starts over when the file is replaced while it is being read. */
const MAX_READ_ATTEMPTS = 3;

/** The browser refuses to read a `File` whose file changed after it was opened. */
function isChangedWhileReading(error: unknown): boolean {
  return error instanceof Error && error.name === 'NotReadableError';
}

/** The file of this name, when there is one. */
async function findFile(dir: LocalDirectoryHandle, name: string): Promise<LocalFileHandle | undefined> {
  try {
    return await dir.getFileHandle(name);
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }

    throw error;
  }
}

/** The browser writes beside the file and swaps on `close`, so a failure leaves the old bytes in place. */
async function replaceBytes(handle: LocalFileHandle, data: Uint8Array | string): Promise<void> {
  const writable = await handle.createWritable();

  try {
    /*
     * A `Uint8Array` that is a VIEW into a larger buffer (a slice of the sandbox's storage) must be
     * written as its own bytes — `write()` takes the view's bytes, not the whole buffer, but the
     * caller may hand us borrowed memory (spec/sandbox-seam.md: bytes are ON LOAN), so copy first.
     */
    await writable.write(typeof data === 'string' ? data : new Uint8Array(data));
    await writable.close();
  } catch (error) {
    // A writer that has failed is often closed already, and then there is nothing left to give up.
    await writable.abort?.().catch(() => undefined);
    throw error;
  }
}

/**
 * Take away the file that was made for a first write that then failed: empty, it would be read as a file the user
 * emptied. One with something in it was filled by someone else meanwhile, and stays.
 */
async function removeEmptyFile(dir: LocalDirectoryHandle, handle: LocalFileHandle): Promise<void> {
  try {
    if ((await handle.getFile()).size === 0) {
      await dir.removeEntry(handle.name);
    }
  } catch {
    // The caller hears about the failed write, which comes first. An empty file left here is filled by the next try.
  }
}

export class ProjectFolder {
  readonly root: LocalDirectoryHandle;
  private readonly _options: ProjectFolderOptions;

  constructor(root: LocalDirectoryHandle, options: ProjectFolderOptions) {
    this.root = root;
    this._options = options;
  }

  get name(): string {
    return this.root.name;
  }

  /**
   * Is this path one the mirror should ignore entirely: an excluded dir at any depth, the marker, or
   * `.btk`? The last covers the folder ITSELF as well as what is in it — "the folder `.btk` was removed"
   * must never become a recursive delete of the user's chats.
   */
  isIgnored(rel: string): boolean {
    if (isProjectDataPath(rel)) {
      return true;
    }

    const segments = rel.split('/');

    if (segments.length === 1 && segments[0] === PROJECT_MARKER_FILE) {
      return true;
    }

    return segments.slice(0, -1).some((segment) => this._options.isExcludedDir(segment));
  }

  private async _dir(segments: string[], create: boolean): Promise<LocalDirectoryHandle | undefined> {
    let current = this.root;

    for (const segment of segments) {
      try {
        current = await current.getDirectoryHandle(segment, { create });
      } catch (error) {
        if (!create && isNotFound(error)) {
          return undefined;
        }

        throw error;
      }
    }

    return current;
  }

  async readFile(rel: string): Promise<Uint8Array | undefined> {
    return (await this.readStamped(rel))?.bytes;
  }

  /** The file as UTF-8 text; `undefined` when it is not there. */
  async readText(rel: string): Promise<string | undefined> {
    const bytes = await this.readFile(rel);

    return bytes && new TextDecoder().decode(bytes);
  }

  /** The file's bytes with the stamp of exactly those bytes; `undefined` when it is not there. */
  async readStamped(rel: string): Promise<StampedFile | undefined> {
    const segments = splitRelativePath(rel);
    const dir = await this._dir(segments.slice(0, -1), false);

    if (!dir) {
      return undefined;
    }

    for (let attempt = 1; ; attempt++) {
      try {
        const handle = await dir.getFileHandle(segments[segments.length - 1]);
        const file = await handle.getFile();

        return {
          bytes: new Uint8Array(await file.arrayBuffer()),
          stamp: { size: file.size, lastModified: file.lastModified },
        };
      } catch (error) {
        if (isNotFound(error)) {
          return undefined;
        }

        if (!isChangedWhileReading(error) || attempt === MAX_READ_ATTEMPTS) {
          throw error;
        }
      }
    }
  }

  async stat(rel: string): Promise<DiskFileStamp | undefined> {
    const segments = splitRelativePath(rel);
    const dir = await this._dir(segments.slice(0, -1), false);

    if (!dir) {
      return undefined;
    }

    try {
      const file = await (await dir.getFileHandle(segments[segments.length - 1])).getFile();
      return { size: file.size, lastModified: file.lastModified };
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }

      throw error;
    }
  }

  /**
   * Write bytes, creating parent directories. Returns the stamp the file carries afterwards.
   * @throws When they cannot be written. The file is then as it was before: its old bytes, or not there at all.
   */
  async writeFile(rel: string, data: Uint8Array | string): Promise<DiskFileStamp> {
    const segments = splitRelativePath(rel);
    const name = segments[segments.length - 1];
    const dir = (await this._dir(segments.slice(0, -1), true))!;
    const existing = await findFile(dir, name);
    const handle = existing ?? (await dir.getFileHandle(name, { create: true }));

    try {
      await replaceBytes(handle, data);
    } catch (error) {
      if (!existing) {
        await removeEmptyFile(dir, handle);
      }

      throw error;
    }

    const file = await handle.getFile();

    return { size: file.size, lastModified: file.lastModified };
  }

  async mkdir(rel: string): Promise<void> {
    await this._dir(splitRelativePath(rel), true);
  }

  /** Remove a file or directory (recursively). A path that is already gone is not an error. */
  async remove(rel: string): Promise<void> {
    const segments = splitRelativePath(rel);
    const dir = await this._dir(segments.slice(0, -1), false);

    if (!dir) {
      return;
    }

    try {
      await dir.removeEntry(segments[segments.length - 1], { recursive: true });
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }

  /** Is there a folder at this path? A file of that name is not one. */
  async hasFolder(rel: string): Promise<boolean> {
    return (await this._dir(splitRelativePath(rel), false)) !== undefined;
  }

  /** Stamps of the files directly inside one directory, keyed by path; empty when it does not exist. */
  async listFiles(relDir: string): Promise<DiskIndex> {
    const index: DiskIndex = {};
    const dir = await this._dir(splitRelativePath(relDir), false);

    if (!dir) {
      return index;
    }

    for await (const [name, entry] of dir.entries()) {
      if (entry.kind === 'file') {
        const rel = `${relDir}/${name}`;
        const stamp = await this.stat(rel);

        // Deleted since the directory was listed.
        if (stamp) {
          index[rel] = stamp;
        }
      }
    }

    return index;
  }

  /**
   * The project's `.btk/` as a folder of its own — the ONLY door into it, for `project-data.ts`,
   * `project-chats.ts` and `undo-history.ts`. Every other method here refuses a path that reaches it.
   *
   * `create: true` makes it when missing, with the `.gitignore` that keeps it out of Git before anything
   * else is in it. `create: false` writes nothing and answers `undefined` when it is not there.
   */
  async openDataFolder(options: { create: true }): Promise<ProjectFolder>;
  async openDataFolder(options: { create: false }): Promise<ProjectFolder | undefined>;
  async openDataFolder(options: { create: boolean }): Promise<ProjectFolder | undefined> {
    const dir = await this._dir([PROJECT_DATA_DIR], options.create);

    if (!dir) {
      return undefined;
    }

    const dataFolder = new ProjectFolder(dir, { isExcludedDir: () => false });

    // An empty one is a file that was created and never written, so it ignores nothing yet.
    if (options.create && !(await dataFolder.stat(DATA_GITIGNORE_FILE))?.size) {
      await dataFolder.writeFile(DATA_GITIGNORE_FILE, DATA_GITIGNORE_CONTENT);
    }

    return dataFolder;
  }

  /**
   * Walk the folder. `withBytes: false` reads only stamps (the change poll); `true` reads every file
   * (a mount). Excluded directory names are skipped at any depth; the marker and `.btk` are never
   * included, whatever the caller excludes, so they can never enter the file map or be seen as an edit.
   */
  async readTree(options: { withBytes: boolean }): Promise<DiskTree> {
    const files: Record<string, Uint8Array> = {};
    const directories: string[] = [];
    const index: DiskIndex = {};
    const limit = this._options.maxFiles ?? Number.POSITIVE_INFINITY;
    let count = 0;

    const walk = async (dir: LocalDirectoryHandle, prefix: string): Promise<void> => {
      for await (const [name, entry] of dir.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;

        if (entry.kind === 'directory') {
          if (this._options.isExcludedDir(name) || isProjectDataPath(name)) {
            continue;
          }

          directories.push(rel);
          await walk(entry, rel);
          continue;
        }

        if (!prefix && name === PROJECT_MARKER_FILE) {
          continue;
        }

        count++;

        if (count > limit) {
          throw new FolderTooLargeError(count, limit);
        }

        const file = await entry.getFile();
        index[rel] = { size: file.size, lastModified: file.lastModified };

        if (options.withBytes) {
          files[rel] = new Uint8Array(await file.arrayBuffer());
        }
      }
    };

    await walk(this.root, '');

    return { files, directories, index };
  }

  async readMarker(): Promise<ProjectMarker | undefined> {
    const bytes = await this.readFile(PROJECT_MARKER_FILE);
    return bytes ? parseProjectMarker(new TextDecoder().decode(bytes)) : undefined;
  }

  async writeMarker(marker: ProjectMarker): Promise<void> {
    await this.writeFile(PROJECT_MARKER_FILE, JSON.stringify(marker, null, 2) + '\n');
  }
}

/* ----------------------------------------------------------------- locating a project's folder */

async function markerOf(dir: LocalDirectoryHandle, options: ProjectFolderOptions): Promise<ProjectMarker | undefined> {
  try {
    return await new ProjectFolder(dir, options).readMarker();
  } catch {
    return undefined;
  }
}

/**
 * The folders directly inside the projects folder, hidden ones left out. It is the user's own folder, so
 * anything can be among them: only a marker makes one a project.
 */
export async function listVisibleFolders(projectsFolder: LocalDirectoryHandle): Promise<LocalDirectoryHandle[]> {
  const folders: LocalDirectoryHandle[] = [];

  for await (const [name, entry] of projectsFolder.entries()) {
    if (entry.kind === 'directory' && !name.startsWith('.')) {
      folders.push(entry);
    }
  }

  return folders;
}

/**
 * Find THIS project's folder directly inside the projects folder, by MARKER — never by name. Creates
 * nothing. Tries the slug first (the common case, one read), then every subfolder's marker (a rename, or a
 * project created before the slug rule changed). When a folder was copied by hand and two carry this
 * project's marker, `pickOwnFolder` decides, so the dashboard and this lookup always mean the same one.
 * @param projectsFolder - The folder the user picked.
 * @returns `undefined` when no folder on this disk belongs to the project.
 */
export async function findProjectFolder(
  projectsFolder: LocalDirectoryHandle,
  projectId: string,
  name: string | undefined,
  options: ProjectFolderOptions,
): Promise<ProjectFolder | undefined> {
  const slug = slugForFolder(name);

  try {
    const dir = await projectsFolder.getDirectoryHandle(slug);
    const marker = await markerOf(dir, options);

    // Only the folder named after its own marker is certain to win `pickOwnFolder`; otherwise look at all.
    if (marker?.projectId === projectId && slugForFolder(marker.name) === slug) {
      return new ProjectFolder(dir, options);
    }
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }

  const candidates: Array<{ folderName: string; marker: ProjectMarker; dir: LocalDirectoryHandle }> = [];

  for (const dir of await listVisibleFolders(projectsFolder)) {
    const marker = await markerOf(dir, options);

    if (marker?.projectId === projectId) {
      candidates.push({ folderName: dir.name, marker, dir });
    }
  }

  const own = pickOwnFolder(candidates);

  return own && new ProjectFolder(own.dir, options);
}

/**
 * The folder name a new project gets: its slug, or `slug-2`, `slug-3`… when that is in use by a folder or a file.
 * Creates nothing. Names are compared without case, because macOS and Windows treat both spellings as one.
 * @returns `undefined` when every name this platform tries is in use.
 */
export async function findFreeFolderName(
  projectsFolder: LocalDirectoryHandle,
  projectName: string | undefined,
): Promise<string | undefined> {
  const taken = new Set<string>();

  for await (const [name] of projectsFolder.entries()) {
    taken.add(name.toLowerCase());
  }

  return candidateDirNames(slugForFolder(projectName)).find((candidate) => !taken.has(candidate));
}

/**
 * Create the project's folder directly inside the projects folder: the slug, or `slug-2`, `slug-3`… when
 * that name is already in use there by something that is NOT this project (a marker naming another project,
 * no marker at all, or a file — what we did not make is never adopted, for the same reason Save never
 * adopts a repo).
 *
 * @param projectsFolder - The folder the user picked.
 * @param describe - Writes what the project knows about itself into a NEW folder, before the marker makes it a
 *   project: a tab closed in between never leaves one without its name. When it fails, the folder is removed.
 */
export async function createProjectFolder(
  projectsFolder: LocalDirectoryHandle,
  projectId: string,
  name: string | undefined,
  options: ProjectFolderOptions,
  describe?: (folder: ProjectFolder) => Promise<void>,
): Promise<ProjectFolder> {
  const existing = await findProjectFolder(projectsFolder, projectId, name, options);

  if (existing) {
    return existing;
  }

  const dirName = await findFreeFolderName(projectsFolder, name);

  if (!dirName) {
    throw new Error(`Could not find a free folder name for "${name}" in ${projectsFolder.name}.`);
  }

  const folder = new ProjectFolder(await projectsFolder.getDirectoryHandle(dirName, { create: true }), options);

  try {
    await describe?.(folder);
    await folder.writeMarker(buildProjectMarker(projectId, name ?? ''));
  } catch (error) {
    // Made a moment ago and holding nothing of the user's. What went wrong is what matters to the caller.
    await projectsFolder.removeEntry(dirName, { recursive: true }).catch(() => undefined);
    throw error;
  }

  return folder;
}

/**
 * Delete a project's folder with everything in it. The marker is read again right before: the projects folder
 * is the user's own, and the name may belong to something else by now.
 * @throws When the folder is gone, is not this project's any more, or cannot be deleted.
 */
export async function removeProjectFolder(
  projectsFolder: LocalDirectoryHandle,
  folderName: string,
  projectId: string,
): Promise<void> {
  const folder = new ProjectFolder(await projectsFolder.getDirectoryHandle(folderName), { isExcludedDir: () => false });

  if ((await folder.readMarker())?.projectId !== projectId) {
    throw new Error('the folder holds a different project now');
  }

  await projectsFolder.removeEntry(folderName, { recursive: true });
}
