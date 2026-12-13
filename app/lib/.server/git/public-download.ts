/**
 * Downloading a repository ANYONE can open, with no account behind the request (SPEC §4.13, §4.8).
 *
 * ## The one rule this file exists to keep
 *
 * `GITHUB_API_KEY` raises GitHub's limit from 60 calls an hour for our whole server to 5000, and it can
 * also read our PRIVATE starter repositories. So it may ask GitHub questions, and it may never fetch
 * contents:
 *
 *   1. A repository is used only after GitHub's own answer says `private: false` AND `visibility: public`.
 *      The answer judged is the one for the repository finally reached, after any rename.
 *   2. The zip is fetched from GitHub's download host with NO credential. Were the first check ever
 *      wrong, GitHub itself would refuse to hand a private repository over.
 *   3. Redirects are followed by hand and only within the same origin, so the key cannot be carried off.
 *   4. A private repository is answered exactly like a missing one: one `not-public`, nothing logged.
 *
 * GitHub takes three requests however many files there are, one more for a renamed repository, and one
 * more when every file must be accounted for (`requireEveryFile`). GitLab is read anonymously, file by file.
 */
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { withGitHubApiVersion } from '~/lib/.server/github-api-version';
import { getTemplateGitHubToken } from '~/lib/.server/templates/config';
import { createScopedLogger } from '~/utils/logger';
import { classifyFetchedBytes } from './fetch-decode';
import { toGitHubError } from './github';
import { GITLAB_DEFAULT_HOST, GitLabProvider } from './gitlab';
import { GitProviderError, repoFullName, type GitProviderId } from './provider';
import { PLAIN_ZIP_MAX_ENTRIES, readBodyWithinLimit, readRepositoryArchive } from './repository-archive';

const logger = createScopedLogger('git.public-download');

const GITHUB_API_ORIGIN = 'https://api.github.com';
const GITHUB_DOWNLOAD_ORIGIN = 'https://codeload.github.com';

/** How long GitHub may take to answer a question. */
const QUESTION_TIMEOUT_MS = 20_000;

/** How long one whole archive may take to arrive. */
const DOWNLOAD_TIMEOUT_MS = 180_000;

/** Which repository to download, and the limits on doing so. */
export interface PublicDownloadRequest {
  provider: GitProviderId;
  owner: string;
  repo: string;

  /** The branch to read. The repository's current default branch when absent. */
  branch?: string;

  /** The operator's GitLab host. gitlab.com when absent. */
  gitlabHost?: string;

  /** The ceiling on the download, and again on the unpacked files. */
  maxBytes: number;

  /**
   * Refuse a copy that is not the branch file for file.
   *
   * GitHub builds the zip through the repository's `.gitattributes`: `export-ignore` leaves files out and
   * other rules rewrite them. That is fine for a fresh copy. It is not for a project that will be SAVED
   * back to the same repository, where a file missing here would be deleted there.
   */
  requireEveryFile?: boolean;
  context?: unknown;
}

/** What came of it. Trouble on the way (a rate limit, an outage) is thrown instead, as a `GitProviderError`. */
export type PublicDownload =
  | { kind: 'files'; fullName: string; branch: string; commit: string; files: SerializedFileMap }

  /** Private, missing or switched off. Deliberately not told apart. */
  | { kind: 'not-public' }

  /** The repository is public, but this branch holds no commits. */
  | { kind: 'empty'; fullName: string; branch: string }

  /** `requireEveryFile` was asked for, and the provider's archive differs from the branch. */
  | { kind: 'incomplete' };

/** The origin an adapter will actually talk to: what `assertPublicUrl` is applied to. */
export function apiOriginFor(provider: GitProviderId, host: string | undefined): string {
  return provider === 'github' ? GITHUB_API_ORIGIN : (host ?? GITLAB_DEFAULT_HOST).replace(/\/+$/, '');
}

/** Letters, digits, `.`, `_` and `-`, but never `.` or `..`, which would walk to another API address. */
const PATH_SEGMENT = /^(?!\.{1,2}$)[\w.-]+$/;

/** Whether a coordinate is one that can exist there. GitHub has exactly one owner; GitLab groups nest. */
export function isRepositoryCoordinate(target: Pick<PublicDownloadRequest, 'provider' | 'owner' | 'repo'>): boolean {
  const segments = [...target.owner.split('/'), target.repo];

  return (target.provider === 'gitlab' || segments.length === 2) && segments.every((part) => PATH_SEGMENT.test(part));
}

/**
 * Download a public repository's files, with no account.
 *
 * @param request - The repository, and the limits. Check the origin with `assertPublicUrl` first.
 * @throws GitProviderError for a rate limit or an outage; its `retryable` is true for both.
 * @throws RepositoryTooLargeError when the download or the unpacked files pass `maxBytes`.
 * @throws UnsafeArchiveError when the archive points outside its own folder.
 */
export async function downloadPublicRepository(request: PublicDownloadRequest): Promise<PublicDownload> {
  if (!isRepositoryCoordinate(request)) {
    return { kind: 'not-public' };
  }

  return request.provider === 'github' ? downloadFromGitHub(request) : downloadFromGitLab(request);
}

/** The platform key for one download. Dropped for good the moment GitHub refuses it. */
interface GitHubSession {
  apiKey: string | undefined;
}

interface GitHubRepositoryDetails {
  full_name: string;
  private: boolean;
  visibility: string;
  default_branch: string;
}

async function downloadFromGitHub(request: PublicDownloadRequest): Promise<PublicDownload> {
  const session: GitHubSession = { apiKey: getTemplateGitHubToken(request.context) };
  const details = await readGitHubDetails(session, repoFullName(request));

  if (!details) {
    return { kind: 'not-public' };
  }

  const fullName = details.full_name;
  const branch = request.branch ?? details.default_branch;
  const commit = await readGitHubCommit(session, fullName, branch);

  if (!commit) {
    return { kind: 'empty', fullName, branch };
  }

  const expectedSizes = request.requireEveryFile ? await readGitHubFileSizes(session, fullName, commit) : undefined;

  if (expectedSizes === null) {
    return { kind: 'incomplete' };
  }

  const archive = await downloadGitHubArchive(fullName, commit, request.maxBytes);

  if (!archive) {
    return { kind: 'not-public' };
  }

  const files = await unpackFiles(archive, request.maxBytes);

  if (expectedSizes && !holdsEveryFile(files, expectedSizes)) {
    return { kind: 'incomplete' };
  }

  logger.info(`Downloaded ${Object.keys(files).length} files from ${fullName}@${branch} in one archive.`);

  return { kind: 'files', fullName, branch, commit, files };
}

/** The repository's details when GitHub says it is public, `null` in every other case it answered. */
async function readGitHubDetails(session: GitHubSession, fullName: string): Promise<GitHubRepositoryDetails | null> {
  let response = await askGitHub(session, `${GITHUB_API_ORIGIN}/repos/${fullName}`);

  /* A renamed or transferred repository answers with the address it has now. */
  if (isRedirect(response)) {
    const movedTo = new URL(response.headers.get('location') ?? '', GITHUB_API_ORIGIN);

    if (movedTo.origin !== GITHUB_API_ORIGIN) {
      throw new GitProviderError({ kind: 'unavailable', message: 'GitHub answered with an unexpected address.' });
    }

    response = await askGitHub(session, movedTo.href);
  }

  if (!response.ok) {
    await throwIfBusy(response);

    return null;
  }

  const details = (await readJson(response)) as Partial<GitHubRepositoryDetails>;
  const isPublic = details.private === false && details.visibility === 'public';
  const [owner = '', repo = '', ...rest] = (details.full_name ?? '').split('/');

  if (!isPublic || rest.length > 0 || !isRepositoryCoordinate({ provider: 'github', owner, repo })) {
    return null;
  }

  return details as GitHubRepositoryDetails;
}

/** The commit a branch points at, or `null` when the branch is absent or the repository is empty. */
async function readGitHubCommit(session: GitHubSession, fullName: string, branch: string): Promise<string | null> {
  const ref = encodeURIComponent(`heads/${branch}`);
  const response = await askGitHub(session, `${GITHUB_API_ORIGIN}/repos/${fullName}/commits/${ref}`, {
    accept: 'application/vnd.github.sha',
  });

  if (!response.ok) {
    await throwIfBusy(response);

    return null;
  }

  const commit = (await readText(response)).trim();

  if (!/^[0-9a-f]{40,64}$/.test(commit)) {
    throw new GitProviderError({ kind: 'unavailable', message: 'GitHub did not name a commit.' });
  }

  return commit;
}

/** Every file of a commit with its size, or `null` when GitHub cut the list short. */
async function readGitHubFileSizes(
  session: GitHubSession,
  fullName: string,
  commit: string,
): Promise<Map<string, number> | null> {
  const response = await askGitHub(session, `${GITHUB_API_ORIGIN}/repos/${fullName}/git/trees/${commit}?recursive=1`);

  if (!response.ok) {
    await throwIfBusy(response);

    return null;
  }

  const { truncated, tree } = (await readJson(response)) as {
    truncated: boolean;
    tree: Array<{ path: string; type: string; size?: number }>;
  };

  if (truncated) {
    return null;
  }

  return new Map(tree.filter((entry) => entry.type === 'blob').map((entry) => [entry.path, entry.size ?? 0]));
}

/** Whether an unpacked archive is the branch, file for file and byte count for byte count. */
function holdsEveryFile(files: SerializedFileMap, expectedSizes: Map<string, number>): boolean {
  return [...expectedSizes].every(([path, size]) => {
    const dirent = files[path];

    return dirent?.type === 'file' && dirent.size === size;
  });
}

/** Fetch the zip of one commit WITHOUT the platform key. `null` when GitHub does not serve it to everyone. */
async function downloadGitHubArchive(fullName: string, commit: string, maxBytes: number): Promise<Uint8Array | null> {
  const response = await fetchFromGitHub(
    `${GITHUB_DOWNLOAD_ORIGIN}/${fullName}/zip/${commit}`,
    { 'User-Agent': USER_AGENT },
    DOWNLOAD_TIMEOUT_MS,
  );

  if (!response.ok) {
    await throwIfBusy(response);

    return null;
  }

  return readBodyWithinLimit(response, maxBytes);
}

/** Unpack a repository zip into the platform's file map, typed as any other fetched file is. */
async function unpackFiles(archive: Uint8Array, maxBytes: number): Promise<SerializedFileMap> {
  const files: SerializedFileMap = {};

  for await (const file of readRepositoryArchive(archive, { maxBytes, maxEntries: PLAIN_ZIP_MAX_ENTRIES })) {
    files[file.path] = classifyFetchedBytes(file.path, file.bytes);
  }

  return files;
}

const USER_AGENT = 'codewrx-app';

/**
 * Ask GitHub's API one question, with the platform key while it is still good.
 *
 * A key GitHub refuses must not make public repositories unreachable: it may have expired, and some
 * organisations refuse every token of a kind even for what anyone can read. The question is then asked
 * again as nobody, and the key is not offered again.
 */
async function askGitHub(session: GitHubSession, url: string, options: { accept?: string } = {}): Promise<Response> {
  const headers = withGitHubApiVersion({
    Accept: options.accept ?? 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
  });

  if (session.apiKey) {
    const keyedHeaders = { ...headers, Authorization: `Bearer ${session.apiKey}` };
    const response = await fetchFromGitHub(url, keyedHeaders, QUESTION_TIMEOUT_MS);

    if (response.status !== 401 && response.status !== 403) {
      return response;
    }

    await throwIfBusy(response);
    logger.warn(`GitHub refused the platform key (${response.status}); asking without it.`);
    session.apiKey = undefined;
  }

  return fetchFromGitHub(url, headers, QUESTION_TIMEOUT_MS);
}

async function fetchFromGitHub(url: string, headers: Record<string, string>, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (cause) {
    throw new GitProviderError({ kind: 'unavailable', message: 'GitHub is unreachable.', cause });
  }
}

function isRedirect(response: Response): boolean {
  return response.status >= 300 && response.status < 400;
}

/** Throw when a refusal means "ask again later". One that is about the repository itself returns normally. */
async function throwIfBusy(response: Response): Promise<void> {
  const error = toGitHubError({
    status: response.status,
    message: await response.text().catch(() => ''),
    response: { headers: Object.fromEntries(response.headers) },
  });

  if (error.retryable) {
    throw error;
  }
}

async function readText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch (cause) {
    throw new GitProviderError({ kind: 'unavailable', message: 'The answer was interrupted.', cause });
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await readText(response);

  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new GitProviderError({ kind: 'unavailable', message: 'The answer could not be read.', cause });
  }
}

/**
 * Read a GitLab project as nobody. No key is involved: what GitLab shows an anonymous reader is public,
 * and its own `visibility` is checked as well.
 */
async function downloadFromGitLab(request: PublicDownloadRequest): Promise<PublicDownload> {
  const provider = new GitLabProvider('', { host: request.gitlabHost, maxSourceBytes: request.maxBytes });
  const details = await unlessHidden(() => provider.getProjectDetails(request));

  if (!details || details.visibility !== 'public') {
    return { kind: 'not-public' };
  }

  const fullName = details.path_with_namespace;
  const branch = request.branch ?? details.default_branch;

  if (!branch) {
    return { kind: 'empty', fullName, branch: 'main' };
  }

  const tree = await unlessHidden(() => provider.fetchTree({ owner: request.owner, repo: request.repo, branch }));

  if (tree === undefined) {
    return { kind: 'not-public' };
  }

  return tree
    ? { kind: 'files', fullName, branch, commit: tree.head, files: tree.files }
    : { kind: 'empty', fullName, branch };
}

/**
 * Run a GitLab read, answering `undefined` when GitLab says an anonymous reader may not see it.
 *
 * A 403 on a project GitLab just called public is its answer to an address it has blocked for a while,
 * so that one is an outage of ours and not a fact about the repository.
 */
async function unlessHidden<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GitProviderError)) {
      throw error;
    }

    if (error.kind === 'not-found' || error.kind === 'auth') {
      return undefined;
    }

    if (error.kind === 'forbidden') {
      throw new GitProviderError({ kind: 'unavailable', message: 'GitLab is refusing requests.', cause: error });
    }

    throw error;
  }
}
