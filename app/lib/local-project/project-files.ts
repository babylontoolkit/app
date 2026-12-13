/**
 * Writing a whole project into its folder: a starter, a clone, an imported folder, a copy of a game (SPEC §4.5.4d).
 *
 * One writer for the first time and for finishing what a closed tab interrupted, so both follow one rule: a file
 * that is already on the disk with something in it is the user's, and it stays.
 */
import { base64ToBytes, type SerializedFileMap } from '~/lib/binary/binary-files';
import { toProjectRelativePath } from '~/lib/common/sandbox-paths';
import type { TemplateFile } from '~/types/template';
import type { ProjectFolder } from './fsa-store';
import { sameBytes } from './scan';

/** A file to write, by its path inside the project. Text, or the bytes of a binary. */
export interface ProjectFile {
  path: string;
  content: string | Uint8Array;
}

export interface ProjectFiles {
  files: ProjectFile[];

  /** Folders to make even when no file is in them. */
  directories: string[];
}

export interface WriteProjectFilesOptions {
  onProgress?: (done: number, total: number) => void;

  /**
   * The moment `files` describe (epoch milliseconds), when they are a later state of the project than its source.
   * A file on the disk that is older than this is replaced; a newer one was changed afterwards and stays.
   */
  takenAt?: number;
}

/** A project is missing files that cannot be had from here, and trying again will not change that. */
export class UnfinishableProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnfinishableProjectError';
  }
}

/** Without it an unfinished project is not offered as one, so it is written last. */
const PACKAGE_FILE = 'package.json';

/** Files written at the same time. */
const WRITE_BATCH_SIZE = 8;

/** Files as a starter or an archive holds them. */
export function projectFilesFromTemplate(files: readonly TemplateFile[]): ProjectFiles {
  return {
    files: files.map(({ path, content, isBinary }) => ({ path, content: isBinary ? base64ToBytes(content) : content })),
    directories: [],
  };
}

/** Files as a clone, a checkpoint or a published game's repository holds them. */
export function projectFilesFromMap(map: SerializedFileMap): ProjectFiles {
  const files: ProjectFile[] = [];
  const directories: string[] = [];

  for (const [path, entry] of Object.entries(map)) {
    const relativePath = toProjectRelativePath(path);

    if (entry?.type === 'folder') {
      directories.push(relativePath);
    } else if (entry) {
      files.push({ path: relativePath, content: entry.isBinary ? base64ToBytes(entry.content) : entry.content });
    }
  }

  return { files, directories };
}

/**
 * Write every file the folder does not have yet. A file of zero bytes counts as missing: that is what the browser
 * leaves when a tab closes between making a file and filling it.
 * @throws When a file cannot be written. What was written stays, so a second run goes on from there.
 */
export async function writeProjectFiles(
  folder: ProjectFolder,
  { files, directories }: ProjectFiles,
  options: WriteProjectFilesOptions = {},
): Promise<void> {
  // A repository may hold its maker's own `.btk/` and marker. They describe another project, not this one.
  const wanted = files.filter(({ path }) => path && !folder.isIgnored(path));
  wanted.sort((first, second) => Number(first.path === PACKAGE_FILE) - Number(second.path === PACKAGE_FILE));

  for (const directory of directories) {
    if (directory && !folder.isIgnored(directory)) {
      await folder.mkdir(directory);
    }
  }

  for (let done = 0; done < wanted.length; done += WRITE_BATCH_SIZE) {
    options.onProgress?.(done, wanted.length);

    const batch = wanted.slice(done, done + WRITE_BATCH_SIZE);

    // All of them, even after one failed: a folder with a file still being written cannot be removed.
    const results = await Promise.allSettled(batch.map((file) => writeIfNeeded(folder, file, options.takenAt)));
    const failure = results.find((result) => result.status === 'rejected');

    if (failure) {
      throw failure.reason;
    }
  }
}

async function writeIfNeeded(folder: ProjectFolder, file: ProjectFile, takenAt: number | undefined): Promise<void> {
  const onDisk = await folder.stat(file.path);

  if (onDisk?.size && !(takenAt !== undefined && (await isOutdated(folder, file, onDisk.lastModified, takenAt)))) {
    return;
  }

  await folder.writeFile(file.path, file.content);
}

async function isOutdated(
  folder: ProjectFolder,
  { path, content }: ProjectFile,
  lastModified: number,
  takenAt: number,
): Promise<boolean> {
  if (lastModified >= takenAt) {
    return false;
  }

  const current = await folder.readFile(path);
  const wanted = typeof content === 'string' ? new TextEncoder().encode(content) : content;

  return !current || !sameBytes(current, wanted);
}
