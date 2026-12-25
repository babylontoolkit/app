/**
 * What a push contains: a project's file map as Git blobs (SPEC §4.13).
 *
 * Client-safe, because both sides need the same answer. The browser decides which files go up and sends
 * them one by one; the server builds the whole push itself for a provider that takes only one request.
 */
import { isSecretPath, toRepoRelativePath } from '~/lib/git/paths';
import type { SerializedFileMap } from '~/lib/binary/binary-files';

export interface TreeBlob {
  path: string;

  /** Git blob content. Binary files are base64 (uploaded as `encoding: 'base64'`); text is utf-8. */
  content: string;
  encoding: 'utf-8' | 'base64';
}

/**
 * Turn a snapshot's byte-faithful file map into Git tree blobs.
 *
 * Binary bytes survive because they were base64 in the `SerializedFileMap` and go up as a base64 blob
 * — the same byte-faithfulness rule as snapshots and share builds (spec/binary-files.md). Paths are
 * normalised to repo-relative (the WebContainer workdir prefix stripped), because a repo has no
 * `/home/project`.
 *
 * The `.env` family is EXCLUDED — it is gitignored in the project and must never be pushed (§4.14
 * secrets, §5). This is the push-side counterpart to the publish secret scan.
 */
export function mapToTreeBlobs(files: SerializedFileMap, onDropped?: (path: string) => void): TreeBlob[] {
  const blobs: TreeBlob[] = [];

  for (const [rawPath, dirent] of Object.entries(files)) {
    if (dirent?.type !== 'file') {
      continue;
    }

    const path = toRepoRelativePath(rawPath);

    if (!path || isSecretPath(path)) {
      continue;
    }

    blobs.push({
      path,
      content: dirent.content,
      encoding: dirent.isBinary ? 'base64' : 'utf-8',
    });
  }

  return dropDirectoryBlobs(blobs, onDropped).sort((a, b) => a.path.localeCompare(b.path));
}

/** GitHub refuses any single file over 100 MB. Checked BEFORE the first blob upload, so a push is all-or-nothing. */
export const GITHUB_MAX_FILE_BYTES = 100 * 1024 * 1024;

export function blobByteSize(blob: TreeBlob): number {
  return blob.encoding === 'base64'
    ? Math.floor((blob.content.length * 3) / 4)
    : new TextEncoder().encode(blob.content).length;
}

/** The first blob over the limit, or null. */
export function findOversizedBlob(
  blobs: TreeBlob[],
  limit = GITHUB_MAX_FILE_BYTES,
): { path: string; bytes: number } | null {
  for (const blob of blobs) {
    const bytes = blobByteSize(blob);

    if (bytes > limit) {
      return { path: blob.path, bytes };
    }
  }

  return null;
}

/** Why a file over the limit stops the whole push, naming the file. */
export function describeOversizedBlob({ path, bytes }: { path: string; bytes: number }): string {
  return `${path} is ${Math.round(bytes / 1048576)} MB — GitHub refuses files over 100 MB, so nothing was pushed. Remove it or keep it out of the repository.`;
}

/**
 * Drop any blob whose path is also a DIRECTORY in the same push — the one tree git cannot represent.
 *
 * 🔴 **This is the wall that stands between a poisoned file map and a save that silently does
 * nothing** (live 2026-07-30). The CodeSandbox adapter classified newly-created directories as files
 * (`readFileErrorEnvelope` records why), so the map held a "file" at `public/assets` *and* real files
 * at `public/assets/generated/…`. A git tree entry is a blob or a tree, never both, and GitHub refuses
 * the WHOLE request:
 *
 *     422 GitRPC::BadObjectState
 *
 * — which is what the user saw, after the repo had been created and every blob uploaded. Nothing
 * partial lands, so the symptom is the worst possible shape: a repository that exists, is empty, and
 * is now LINKED to the project.
 *
 * The adapter bug is fixed at its source; this exists because the map is not ours alone. It arrives
 * from a browser body, it can be restored from a checkpoint or a project folder written days ago by a
 * different provider, and a repo written from a broken map keeps its damage on every later round trip
 * (the reasoning behind `normalizeRepoFileMap`). One malformed entry must not be able to make Save do
 * nothing forever.
 *
 * **Dropping is provably lossless, which is why it is not a refusal.** A path with children is a
 * directory — that is not a judgement call, and the "file" at that path cannot be a real file the user
 * wrote. Refusing the push instead would trade a corrupt entry for a project that can never be saved
 * at all, and §4.5.4b makes the repo the only permanent copy. The drop is REPORTED (`onDropped`) because
 * a best-effort correction that cannot fail the request must still say what it did.
 */
function dropDirectoryBlobs(blobs: TreeBlob[], onDropped?: (path: string) => void): TreeBlob[] {
  const directories = new Set<string>();

  for (const { path } of blobs) {
    const segments = path.split('/');

    // Every ancestor of a blob is a directory, by definition of the path having children.
    for (let i = 1; i < segments.length; i++) {
      directories.add(segments.slice(0, i).join('/'));
    }
  }

  if (directories.size === 0) {
    return blobs;
  }

  return blobs.filter((blob) => {
    if (!directories.has(blob.path)) {
      return true;
    }

    onDropped?.(blob.path);

    return false;
  });
}
