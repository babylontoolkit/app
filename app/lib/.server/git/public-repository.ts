/**
 * The public repository behind a published game's Remix button (SPEC §4.8).
 *
 * One door for both moments it matters: when a creator enters the address, and when somebody remixes the
 * game. Every refusal is a reason plus one sentence for the person who pasted the address.
 */
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { BlockedUrlError, assertPublicUrl } from '~/lib/.server/net/ssrf';
import { createScopedLogger } from '~/utils/logger';
import {
  findLfsPointers,
  maxCloneBytes,
  parseCloneTarget,
  stripSecrets,
  UnsupportedGitHostError,
  type CloneTarget,
} from './clone';
import { findLfsAttributePaths } from './lfs-attributes';
import { getOAuthConfig } from './oauth';
import { GitProviderError } from './provider';
import { apiOriginFor, downloadPublicRepository, isRepositoryCoordinate, type PublicDownload } from './public-download';
import { RepositoryTooLargeError, UnsafeArchiveError } from './repository-archive';

const logger = createScopedLogger('git.public-repository');

/** Why a repository cannot be used for remixing. */
export type PublicRepositoryRefusal =
  | 'bad-address'
  | 'not-public'
  | 'no-package-json'
  | 'uses-lfs'
  | 'too-large'
  | 'busy';

/**
 * A repository anyone can open and build, or why this one is not.
 *
 * `repositoryUrl` is the repository's own page at its current name, whatever was pasted. `files` are keyed
 * by path from the repository root, with the `.env` family left out.
 */
export type PublicRepositoryResult =
  | { usable: true; repositoryUrl: string; commit: string; files: SerializedFileMap }
  | { usable: false; reason: PublicRepositoryRefusal; message: string };

const PACKAGE_FILE = 'package.json';

/** The same sentence for a private repository and a missing one: a difference would reveal the private one. */
const NOT_PUBLIC_MESSAGE =
  'We could not find a public repository at that address. Check the address, and that anyone can open it without signing in.';

const BAD_ADDRESS_MESSAGE =
  'That is not the address of a GitHub or GitLab repository. It should look like https://github.com/owner/repository.';

const BUSY_MESSAGE = 'We could not reach that repository just now. Please try again in a few minutes.';

/**
 * Reads a repository anyone can open, or says why it cannot be used for remixing.
 *
 * Always the repository's current default branch, even when the address names another one. It downloads
 * the whole repository, so callers need an account check and a rate limit in front of it. Never throws for
 * anything about the repository or its provider.
 *
 * @param url - What the user pasted.
 * @param context - The request context that carries the environment.
 */
export async function readPublicRepository(url: string, context?: unknown): Promise<PublicRepositoryResult> {
  const gitlabHost = getOAuthConfig(context, 'gitlab')?.host;
  const target = parseRepositoryAddress(url, gitlabHost);

  if (!target) {
    return refuse('bad-address', BAD_ADDRESS_MESSAGE);
  }

  const maxBytes = maxCloneBytes(context);

  try {
    const origin = apiOriginFor(target.provider, gitlabHost);
    await assertPublicUrl(origin);

    const { provider, owner, repo } = target;
    const download = await downloadPublicRepository({ provider, owner, repo, gitlabHost, maxBytes, context });

    return judgeDownload(download, provider === 'github' ? 'https://github.com' : origin);
  } catch (error) {
    return explainFailure(error, maxBytes);
  }
}

/** The coordinate an address names, or `null` when it does not name a repository we can read. */
function parseRepositoryAddress(url: string, gitlabHost: string | undefined): CloneTarget | null {
  try {
    const target = parseCloneTarget(url, { gitlabHost });

    return isRepositoryCoordinate(target) ? target : null;
  } catch (error) {
    if (error instanceof UnsupportedGitHostError) {
      return null;
    }

    throw error;
  }
}

/** Decide whether what arrived can be remixed. */
function judgeDownload(download: PublicDownload, siteOrigin: string): PublicRepositoryResult {
  if (download.kind === 'not-public' || download.kind === 'incomplete') {
    return refuse('not-public', NOT_PUBLIC_MESSAGE);
  }

  const { files } = stripSecrets(download.kind === 'files' ? download.files : {});

  if (download.kind === 'empty' || files[PACKAGE_FILE]?.type !== 'file') {
    return refuse(
      'no-package-json',
      'That repository has no package.json at its top level, so it cannot be opened as a project here.',
    );
  }

  const lfsPaths = [...findLfsPointers(files), ...findLfsAttributePaths(files)];

  if (lfsPaths.length > 0) {
    return refuse(
      'uses-lfs',
      `That repository keeps files in Git LFS (${lfsPaths[0]}), which is not supported. Store them in the repository itself and try again.`,
    );
  }

  return { usable: true, repositoryUrl: `${siteOrigin}/${download.fullName}`, commit: download.commit, files };
}

/** Turn a failed download into a refusal. Anything unexpected is rethrown. */
function explainFailure(error: unknown, maxBytes: number): PublicRepositoryResult {
  if (error instanceof RepositoryTooLargeError) {
    const limitMb = Math.round(maxBytes / (1024 * 1024));

    return refuse(
      'too-large',
      error.measure === 'bytes'
        ? `That repository is larger than the ${limitMb} MB limit.`
        : 'That repository has too many files to open here.',
    );
  }

  if (error instanceof UnsafeArchiveError) {
    return refuse('bad-address', error.message);
  }

  if (error instanceof BlockedUrlError) {
    return refuse('bad-address', BAD_ADDRESS_MESSAGE);
  }

  if (error instanceof GitProviderError) {
    logger.warn(`A public repository could not be read: ${error.kind} (${error.status ?? 'no status'}).`);

    return refuse('busy', BUSY_MESSAGE);
  }

  throw error;
}

function refuse(reason: PublicRepositoryRefusal, message: string): PublicRepositoryResult {
  return { usable: false, reason, message };
}
