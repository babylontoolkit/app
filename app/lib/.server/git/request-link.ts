/**
 * Which repository a Git request is about (SPEC §4.5.4d, §4.13).
 *
 * The link is kept in the project's folder on the user's computer and sent with every Git request. Our
 * servers store none, so this is the one place it enters: a value from a browser, checked whole.
 *
 * 🔴 **All or none.** Provider, repository and branch are one fact. Part of a link is refused and never
 * completed with a default: a GitLab project read as GitHub would push to the wrong account.
 *
 * Only an address comes in here. The sign-in that reaches it is resolved on the server from the signed-in
 * user (`resolve.ts`), so a link to somebody else's repository opens nothing its sender could not open.
 */
import type { LocalGitLink } from '~/lib/local-project/project-format';
import { validateBranchName } from './branch-name';

/** Longer than any path GitHub or GitLab accepts. */
const MAX_REPOSITORY_LENGTH = 512;

/** GitHub is `owner/name`. GitLab allows groups inside groups, up to 20 deep, above the project. */
const MAX_SEGMENTS: Record<LocalGitLink['provider'], number> = { github: 2, gitlab: 21 };

const REPOSITORY_SEGMENT = /^[A-Za-z0-9._-]+$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

const REQUIRED_FIELDS = ['provider', 'repository', 'branch'] as const;

/** `link` is absent for a project that has none, which is not an error. */
export type RequestLinkResult = { ok: true; link?: LocalGitLink } | { ok: false; message: string };

const refuse = (message: string): RequestLinkResult => ({ ok: false, message });

function isRepositoryPath(repository: string, provider: LocalGitLink['provider']): boolean {
  const segments = repository.split('/');

  return (
    repository.length <= MAX_REPOSITORY_LENGTH &&
    segments.length >= 2 &&
    segments.length <= MAX_SEGMENTS[provider] &&
    segments.every((segment) => REPOSITORY_SEGMENT.test(segment) && segment !== '.' && segment !== '..')
  );
}

/**
 * Check the link a request carries.
 * @param value - `body.link`, or the same fields from a query string. Untrusted.
 */
export function readRequestLink(value: unknown): RequestLinkResult {
  if (value === undefined || value === null) {
    return { ok: true };
  }

  if (typeof value !== 'object' || Array.isArray(value)) {
    return refuse('The repository link of this request is not valid.');
  }

  const fields = value as Record<string, unknown>;
  const missing = REQUIRED_FIELDS.filter((field) => typeof fields[field] !== 'string' || fields[field] === '');

  if (missing.length === REQUIRED_FIELDS.length && fields.lastSyncedCommit === undefined) {
    return { ok: true };
  }

  if (missing.length > 0) {
    return refuse(`The repository link of this project is incomplete: it has no ${missing.join(' and no ')}.`);
  }

  const { provider, repository, branch, lastSyncedCommit } = fields as Record<string, string>;

  if (provider !== 'github' && provider !== 'gitlab') {
    return refuse('A project can be linked to GitHub or GitLab only.');
  }

  if (!isRepositoryPath(repository, provider)) {
    return refuse(`"${repository}" is not a repository. Use owner/name.`);
  }

  const branchCheck = validateBranchName(branch);

  if (!branchCheck.ok) {
    return refuse(branchCheck.reason);
  }

  /*
   * Refused, not dropped. It decides whether a push is a safe fast-forward and whether the next open reports
   * two versions, so a wrong one would make every later open ask the user to choose between them.
   */
  if (lastSyncedCommit !== undefined && !(typeof lastSyncedCommit === 'string' && COMMIT_SHA.test(lastSyncedCommit))) {
    return refuse('That is not a commit sha.');
  }

  return { ok: true, link: { provider, repository, branch, ...(lastSyncedCommit ? { lastSyncedCommit } : {}) } };
}

/** The same check for a request without a body: `?provider=&repository=&branch=&lastSyncedCommit=`. */
export function readQueryLink(url: string): RequestLinkResult {
  const query = new URL(url).searchParams;

  return readRequestLink({
    provider: query.get('provider') ?? undefined,
    repository: query.get('repository') ?? undefined,
    branch: query.get('branch') ?? undefined,
    lastSyncedCommit: query.get('lastSyncedCommit') ?? undefined,
  });
}
