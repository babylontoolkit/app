/**
 * Reading a repository that arrived as ONE zip — shared by the starter templates (SPEC §4.4) and the
 * download of a public repository (`public-download.ts`).
 *
 * A zip is untrusted input: its names can point outside the folder it is unpacked into, its symlinks
 * can too, and a small file can unpack into an enormous one. All three are refused HERE, so no caller
 * can forget to. Contents are yielded as bytes; what is text and what is binary is each caller's own rule.
 */
import JSZip from 'jszip';
import { GitProviderError } from './provider';

/** One file of an unpacked repository. */
export interface ArchiveFile {
  /** Relative to the repository root, without the provider's `<owner>-<repo>-<sha>/` folder. */
  path: string;
  bytes: Uint8Array;
}

/** The ceilings an archive is held to while it unpacks. An absent one is not enforced. */
export interface ArchiveLimits {
  /** Total unpacked bytes. */
  maxBytes?: number;

  /** Files and folders together, checked before the zip's index is loaded into memory. */
  maxEntries?: number;
}

/**
 * The most entries a plain zip can count. A larger archive switches to zip64 and writes this value
 * instead, so it doubles as "more than we can read from the plain record".
 */
export const PLAIN_ZIP_MAX_ENTRIES = 0xffff;

/** A repository that passed a ceiling. Reading stopped there, so `bytesRead` is a minimum, not a total. */
export class RepositoryTooLargeError extends Error {
  readonly name = 'RepositoryTooLargeError';

  constructor(
    readonly measure: 'bytes' | 'files',
    readonly bytesRead: number,
  ) {
    super(measure === 'bytes' ? 'The repository is over the size limit.' : 'The repository has too many files.');
  }
}

/** An archive holding a name or a symlink that points outside its own folder. Refused whole, never in part. */
export class UnsafeArchiveError extends Error {
  readonly statusCode = 422;
  readonly name = 'UnsafeArchiveError';
  readonly isRetryable = false;

  constructor(path: string) {
    super(`That repository holds a file that points outside its own folder (${path}), so it cannot be used.`);
  }
}

/**
 * Read a response body, and stop reading the moment it passes the limit.
 *
 * @param response - A response whose body has not been read yet.
 * @param maxBytes - The most bytes to accept.
 * @returns The whole body.
 * @throws RepositoryTooLargeError when the body is over the limit.
 * @throws GitProviderError (`unavailable`) when the connection drops part way.
 */
export async function readBodyWithinLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredBytes = Number(response.headers.get('content-length') ?? 0);

  if (declaredBytes > maxBytes) {
    await response.body?.cancel();
    throw new RepositoryTooLargeError('bytes', declaredBytes);
  }

  const reader = response.body?.getReader();

  if (!reader) {
    return new Uint8Array();
  }

  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  for (;;) {
    const { done, value } = await reader.read().catch((cause: unknown) => {
      throw new GitProviderError({ kind: 'unavailable', message: 'The download was interrupted.', cause });
    });

    if (done) {
      return Buffer.concat(chunks, bytesRead);
    }

    bytesRead += value.byteLength;

    if (bytesRead > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new RepositoryTooLargeError('bytes', bytesRead);
    }

    chunks.push(value);
  }
}

/**
 * Unpack a repository zip file by file, stripping its single top-level folder.
 *
 * Files are yielded one at a time so a caller can convert each and let its bytes go, instead of holding
 * the whole repository twice. Every NAME is checked before the first file is yielded.
 *
 * @param archive - The zip's bytes.
 * @param limits - The ceilings to hold it to.
 * @throws UnsafeArchiveError when a name or a symlink leaves the folder.
 * @throws RepositoryTooLargeError when a ceiling is passed.
 * @throws GitProviderError (`unavailable`) when the bytes are not a readable zip.
 */
export async function* readRepositoryArchive(
  archive: Uint8Array,
  limits: ArchiveLimits = {},
): AsyncGenerator<ArchiveFile> {
  if (limits.maxEntries !== undefined && countArchiveEntries(archive) >= limits.maxEntries) {
    throw new RepositoryTooLargeError('files', 0);
  }

  const zip = await JSZip.loadAsync(archive).catch((cause: unknown) => {
    throw new GitProviderError({ kind: 'unavailable', message: 'The download could not be unpacked.', cause });
  });

  const rootFolder = topFolderOf(Object.keys(zip.files));
  const entries = Object.entries(zip.files).filter(([, entry]) => !entry.dir);

  for (const [name, entry] of entries) {
    /* JSZip quietly rewrites `../x` to `x`; the name the archive really carried is what must be judged. */
    const originalName = entry.unsafeOriginalName ?? name;

    if (leavesFolder(originalName) || leavesFolder(withoutTopFolder(originalName, rootFolder))) {
      throw new UnsafeArchiveError(originalName);
    }
  }

  let unpackedBytes = 0;

  for (const [name, entry] of entries) {
    const path = withoutTopFolder(name, rootFolder);
    const bytes = await unpackEntry(entry, (limits.maxBytes ?? Infinity) - unpackedBytes, unpackedBytes);

    if (isSymlink(entry) && symlinkLeavesFolder(path, new TextDecoder().decode(bytes))) {
      throw new UnsafeArchiveError(path);
    }

    unpackedBytes += bytes.byteLength;
    yield { path, bytes };
  }
}

/** Inflate one entry, stopping as soon as it passes the bytes that are left. */
function unpackEntry(entry: JSZip.JSZipObject, bytesLeft: number, bytesBefore: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer');
    const chunks: Buffer[] = [];
    let entryBytes = 0;

    stream.on('data', (chunk: Buffer) => {
      entryBytes += chunk.byteLength;

      if (entryBytes > bytesLeft) {
        chunks.length = 0;

        // Pausing is what stops the inflater; a stream left flowing would unpack the rest for nobody.
        stream.pause();
        reject(new RepositoryTooLargeError('bytes', bytesBefore + entryBytes));

        return;
      }

      chunks.push(chunk);
    });

    stream.on('error', (cause: unknown) =>
      reject(new GitProviderError({ kind: 'unavailable', message: 'The download could not be unpacked.', cause })),
    );
    stream.on('end', () => resolve(Buffer.concat(chunks, entryBytes)));
  });
}

const END_RECORD_SIGNATURE = 0x06054b50;
const END_RECORD_BYTES = 22;
const END_RECORD_ENTRY_COUNT_OFFSET = 10;

/** A zip may end with a comment of up to this many bytes, after its end record. */
const ZIP_COMMENT_MAX_BYTES = 0xffff;

/**
 * How many entries a zip says it holds, read from its end record alone.
 *
 * JSZip builds an object per entry before it can be asked, so a zip of a million empty files has already
 * done its damage by then. 0 when there is no end record: JSZip then refuses the bytes itself.
 */
function countArchiveEntries(archive: Uint8Array): number {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const last = archive.byteLength - END_RECORD_BYTES;
  const first = Math.max(0, last - ZIP_COMMENT_MAX_BYTES);

  for (let offset = last; offset >= first; offset--) {
    if (view.getUint32(offset, true) === END_RECORD_SIGNATURE) {
      return view.getUint16(offset + END_RECORD_ENTRY_COUNT_OFFSET, true);
    }
  }

  return 0;
}

/** The folder GitHub wraps every archive in, or `''` when the archive has none. */
function topFolderOf(names: string[]): string {
  return names.find((name) => name.includes('/'))?.split('/')[0] ?? '';
}

function withoutTopFolder(name: string, topFolder: string): string {
  return topFolder && name.startsWith(`${topFolder}/`) ? name.slice(topFolder.length + 1) : name;
}

/** An absolute path, a drive letter or a `..` step, under either platform's separator. */
function leavesFolder(path: string): boolean {
  return /^(?:[\\/]|[a-z]:)/i.test(path) || path.split(/[\\/]/).includes('..');
}

const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_SYMLINK_TYPE = 0o120000;

function isSymlink(entry: JSZip.JSZipObject): boolean {
  return (Number(entry.unixPermissions ?? 0) & UNIX_FILE_TYPE_MASK) === UNIX_SYMLINK_TYPE;
}

/** Whether a symlink at `linkPath` resolves to somewhere above the repository root. */
function symlinkLeavesFolder(linkPath: string, target: string): boolean {
  if (/^(?:[\\/]|[a-z]:)/i.test(target)) {
    return true;
  }

  let depth = linkPath.split('/').length - 1;

  for (const segment of target.split(/[\\/]/)) {
    if (segment === '..') {
      depth--;
    } else if (segment !== '' && segment !== '.') {
      depth++;
    }

    if (depth < 0) {
      return true;
    }
  }

  return false;
}
