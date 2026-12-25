/**
 * Push a project file by file (SPEC §4.13).
 *
 * The whole project used to travel as one JSON body. A game of about 400 MB is longer than a JavaScript
 * string may be, so the push failed in the browser before anything was sent. Now each large or binary file
 * is a request of its own, small text files share one, and a file the repository already has is not sent.
 *
 * Small files share a request because GitHub allows about 80 requests a minute and 500 an hour that create
 * content. When it still asks us to wait, the push waits and goes on where it was.
 */
import { base64ToBytes, type SerializedFileMap } from '~/lib/binary/binary-files';
import {
  blobByteSize,
  describeOversizedBlob,
  findOversizedBlob,
  mapToTreeBlobs,
  type TreeBlob,
} from '~/lib/git/tree-blobs';
import type { LocalGitLink } from '~/lib/local-project/project-format';
import type { GitOutcomeBase, SaveOutcome } from './projects';

/** A text file up to this size shares a request with others. */
const SMALL_FILE_BYTES = 256 * 1024;

/** The size and file count of one shared request. */
const BATCH_BYTES = 1024 * 1024;
const BATCH_FILES = 100;

const PARALLEL_REQUESTS = 4;

/** Waits between attempts of one request that failed for a reason that may pass. */
const RETRY_DELAYS_MS = [2_000, 8_000];

/** GitHub: without a `retry-after`, wait at least a minute. */
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;

/** A longer wait than this is the user's decision, and a push that is refused this often is not going to pass. */
const MAX_RATE_LIMIT_WAIT_MS = 5 * 60_000;
const MAX_RATE_LIMIT_WAITS = 5;

export interface PushProgress {
  /** Files sent so far, of those the repository does not have yet. */
  done: number;
  total: number;
}

export interface StagedPushInput {
  projectId: string;
  files: SerializedFileMap;
  link?: LocalGitLink;
  projectName?: string;
  provider?: 'github' | 'gitlab';
  summary?: string;

  /** Keep this version on a new branch: the answer to two versions of a project. */
  isNewBranch?: boolean;

  /** One request to the project's git route. */
  post: <T extends GitOutcomeBase>(body: Record<string, unknown>) => Promise<T>;
  onProgress?: (progress: PushProgress) => void;

  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** The outcome of the last step, with the link the project moved to. */
export type StagedPushOutcome = SaveOutcome & { link?: LocalGitLink };

interface StartOutcome extends GitOutcomeBase {
  staged?: boolean;
  target?: LocalGitLink;
  baseCommit?: string | null;
  stored?: string[];
  created?: boolean;
}

interface HashedBlob {
  blob: TreeBlob;
  sha: string;
  bytes: number;
}

/**
 * The repository an unfinished first save created, by project. The project is not linked until its files are
 * in it, so without this every retry would create another repository.
 */
const unfinishedTargets = new Map<string, LocalGitLink>();

/** Blobs sent in this tab that no commit uses yet, by repository, so a push that stopped goes on instead of starting again. */
const sentBlobs = new Map<string, Set<string>>();

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Push the files. `undefined` means the provider takes a project in one request only, and nothing was done.
 */
export async function pushInSteps(input: StagedPushInput): Promise<StagedPushOutcome | undefined> {
  const { projectId, link, projectName, provider, summary, isNewBranch, post } = input;
  const blobs = mapToTreeBlobs(input.files);

  if (blobs.length === 0) {
    return { ok: false, message: 'There is nothing to save yet — make a change first.' };
  }

  // Before the start, which may create a repository that would then stay empty. The limit is GitHub's.
  const oversized = (link?.provider ?? provider) === 'gitlab' ? null : findOversizedBlob(blobs);

  if (oversized) {
    return { ok: false, message: describeOversizedBlob(oversized) };
  }

  const startAt = (target?: LocalGitLink) =>
    post<StartOutcome>({
      op: 'push-start',
      provider,
      ...(link ? { link, newBranch: isNewBranch } : { projectName, target }),
    });

  let start = await startAt(unfinishedTargets.get(projectId));

  if (start.ok && start.created && start.target) {
    // Remembered before anything else can fail, so a retry never creates a second repository.
    unfinishedTargets.set(projectId, start.target);
    start = await startAt(start.target);
  }

  if (!start.ok) {
    if (start.kind === 'not-found') {
      unfinishedTargets.delete(projectId);
    }

    return start;
  }

  if (!start.staged || !start.target) {
    return undefined;
  }

  const { target, baseCommit = null, stored = [] } = start;
  const repositoryKey = `${target.provider}:${target.repository}`;
  const sent = sentBlobs.get(repositoryKey) ?? new Set<string>();
  sentBlobs.set(repositoryKey, sent);

  const hashed = await hashBlobs(blobs);
  const failure = await sendMissing({ ...input, target, hashed, known: new Set([...stored, ...sent]), sent });

  if (failure) {
    return failure;
  }

  const outcome = await post<StagedPushOutcome>({
    op: 'push-commit',
    target,
    baseCommit,
    summary,
    files: hashed.map(({ blob, sha }) => ({ path: blob.path, sha })),
  });

  if (outcome.ok) {
    // From here the repository lists these files itself.
    unfinishedTargets.delete(projectId);
    sentBlobs.delete(repositoryKey);

    return { ...outcome, created: !link };
  }

  if (!outcome.divergence && !outcome.retryable) {
    // GitHub may have dropped a blob no commit used, so the next attempt sends everything again.
    sentBlobs.delete(repositoryKey);
  }

  return outcome;
}

/** Git's own name for a file's content, so it can be compared with what the repository lists. */
async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
  const object = new Uint8Array(header.byteLength + bytes.byteLength);
  object.set(header);
  object.set(bytes, header.byteLength);

  const digest = await crypto.subtle.digest('SHA-1', object);

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** One at a time, so only one file's bytes are decoded at once. */
async function hashBlobs(blobs: TreeBlob[]): Promise<HashedBlob[]> {
  const hashed: HashedBlob[] = [];

  for (const blob of blobs) {
    const bytes = blob.encoding === 'base64' ? base64ToBytes(blob.content) : new TextEncoder().encode(blob.content);
    hashed.push({ blob, sha: await gitBlobSha(bytes), bytes: bytes.byteLength });
  }

  return hashed;
}

/** Split the files into requests: a large, binary or empty file alone, small text files together. */
export function planRequests<T extends { blob: TreeBlob }>(files: T[]): T[][] {
  const requests: T[][] = [];
  let batch: T[] = [];
  let batchBytes = 0;

  for (const file of files) {
    const bytes = blobByteSize(file.blob);

    // GitHub reads an empty inline content as a missing one.
    if (file.blob.encoding === 'base64' || bytes === 0 || bytes > SMALL_FILE_BYTES) {
      requests.push([file]);
      continue;
    }

    if (batch.length === BATCH_FILES || (batch.length > 0 && batchBytes + bytes > BATCH_BYTES)) {
      requests.push(batch);
      batch = [];
      batchBytes = 0;
    }

    batch.push(file);
    batchBytes += bytes;
  }

  return batch.length > 0 ? [...requests, batch] : requests;
}

interface SendInput extends StagedPushInput {
  target: LocalGitLink;
  hashed: HashedBlob[];
  known: ReadonlySet<string>;
  sent: Set<string>;
}

/** Send every file the repository does not have. Answers with the first failure, or nothing. */
async function sendMissing(input: SendInput): Promise<StagedPushOutcome | undefined> {
  const { target, hashed, known, sent, post, onProgress, sleep = defaultSleep } = input;

  // Two files with the same bytes are one blob.
  const missing = [...new Map(hashed.filter(({ sha }) => !known.has(sha)).map((file) => [file.sha, file])).values()];
  const requests = planRequests(missing);
  const total = missing.length;
  let done = 0;
  let next = 0;
  let rateLimitWaits = 0;
  let pause: Promise<void> | undefined;
  let failure: StagedPushOutcome | undefined;

  /** Every worker waits together: more requests during a rate limit only make it longer. */
  const waitForRateLimit = (ms: number): Promise<void> => {
    pause ??= sleep(ms).finally(() => {
      pause = undefined;
    });

    return pause;
  };

  const send = async (files: HashedBlob[]): Promise<StagedPushOutcome | undefined> => {
    for (let attempt = 0; ; ) {
      await pause;

      const outcome = await post<GitOutcomeBase & { sha?: string }>({
        op: 'push-files',
        target,
        files: files.map(({ blob }) => blob),
      });

      if (outcome.ok) {
        // The provider names what it stored. Another name means the bytes changed on the way.
        return outcome.sha && outcome.sha !== files[0].sha
          ? { ok: false, message: `${files[0].blob.path} was changed on its way to the repository. Try again.` }
          : undefined;
      }

      if (outcome.kind === 'rate-limit') {
        const wait = outcome.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS;

        if (!pause) {
          rateLimitWaits++;
        }

        if (wait > MAX_RATE_LIMIT_WAIT_MS || rateLimitWaits > MAX_RATE_LIMIT_WAITS) {
          return { ok: false, message: describeRateLimit(wait, done, total) };
        }

        await waitForRateLimit(wait);
        continue;
      }

      if (!outcome.retryable || attempt === RETRY_DELAYS_MS.length) {
        return { ...outcome, message: describeRefusal(files, outcome.message) };
      }

      await sleep(RETRY_DELAYS_MS[attempt++]);
    }
  };

  const work = async () => {
    while (!failure && next < requests.length) {
      const files = requests[next++];
      const failed = await send(files);

      if (failed) {
        failure ??= failed;
        return;
      }

      files.forEach(({ sha }) => sent.add(sha));
      done += files.length;
      onProgress?.({ done, total });
    }
  };

  onProgress?.({ done, total });
  await Promise.all(Array.from({ length: Math.min(PARALLEL_REQUESTS, requests.length) }, work));

  return failure;
}

function describeRateLimit(waitMs: number, done: number, total: number): string {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));

  return (
    `GitHub asked us to wait ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} before sending more files. ` +
    `${done} of ${total} are already there. Keep this tab open and try again then.`
  );
}

/** A refusal of one file names it, or the user cannot tell which of hundreds to look at. */
function describeRefusal(files: HashedBlob[], message = 'It could not be sent.'): string {
  if (files.length > 1) {
    return message;
  }

  const [{ blob, bytes }] = files;

  return `${blob.path} (${(bytes / 1048576).toFixed(1)} MB) could not be saved: ${message}`;
}
