/**
 * The three steps of a push that never carries the whole project in one request (SPEC §4.13).
 *
 *   start   where the push goes, the commit it builds on, and the blobs the repository already has
 *   files   the bytes of one large file, or of several small text files
 *   commit  the list of files, which becomes one commit
 *
 * The server keeps nothing between the steps, so the browser sends back what `start` answered. That is safe:
 * every step runs with the user's own token, and `commit` checks the branch again before it moves it.
 */
import type { LocalGitLink } from '~/lib/local-project/project-format';
import { isSecretPath, toRepoRelativePath } from '~/lib/git/paths';
import { GitProviderError, parseRepo, type GitProvider, type StagedPush, type StoredFile } from './provider';
import { deriveRepoName } from './repo-name';
import { createRepoWithFreeName } from './save';
import {
  describeOversizedBlob,
  detectPushDivergence,
  divergenceBranchName,
  findOversizedBlob,
  type TreeBlob,
} from './sync-logic';

export type StartPushResult =
  | { kind: 'whole' }
  | { kind: 'diverged'; remoteHead: string }

  /**
   * A new repository, and nothing else: the browser starts again with it as the target. Read in the same step, a
   * failed read would lose its name, and the next attempt would create another one.
   */
  | { kind: 'created'; target: LocalGitLink }
  | { kind: 'staged'; target: LocalGitLink; baseCommit: string | null; stored: string[] };

export interface StartPushInput {
  provider: GitProvider;

  /** The project's repository. Absent on a first save, which creates one. */
  link?: LocalGitLink;

  /** The repository an earlier, unfinished first save created, so a retry does not create another. */
  target?: LocalGitLink;
  projectName: string;

  /** Keep this version on a branch of its own: the answer to two versions of a project. */
  isNewBranch: boolean;
}

export async function startPush(input: StartPushInput): Promise<StartPushResult> {
  const { provider, link, projectName, isNewBranch } = input;
  const { stagedPush } = provider;

  // Asked before a repository is created: this provider takes the whole project in one request instead.
  if (!stagedPush) {
    return { kind: 'whole' };
  }

  if (!link) {
    return input.target
      ? staged({ provider, stagedPush, target: input.target })
      : { kind: 'created', target: await createTarget(provider, projectName) };
  }

  if (isNewBranch) {
    const target = { ...link, branch: divergenceBranchName(new Date().toISOString()) };

    return staged({ provider, stagedPush, target, alsoStoredOn: link });
  }

  const result = await staged({ provider, stagedPush, target: link });
  const divergence = detectPushDivergence(result.baseCommit, link.lastSyncedCommit);

  return divergence.kind === 'diverged' ? divergence : result;
}

async function createTarget(provider: GitProvider, projectName: string): Promise<LocalGitLink> {
  const repository = await createRepoWithFreeName(provider, deriveRepoName(projectName), projectName);

  return { provider: provider.id, repository: repository.fullName, branch: repository.defaultBranch };
}

async function staged(input: {
  provider: GitProvider;
  stagedPush: StagedPush;
  target: LocalGitLink;
  alsoStoredOn?: LocalGitLink;
}): Promise<Extract<StartPushResult, { kind: 'staged' }>> {
  const { provider, stagedPush, target, alsoStoredOn } = input;
  const ref = parseRepo(target.repository, target.branch);
  const baseCommit = await provider.getBranchHead(ref);

  // A new branch has no commit yet, but the branch it leaves already holds most of the files.
  const listedCommit =
    baseCommit ??
    (alsoStoredOn && (await provider.getBranchHead(parseRepo(alsoStoredOn.repository, alsoStoredOn.branch))));
  const files = listedCommit ? await stagedPush.listStoredFiles(ref, listedCommit) : [];

  return { kind: 'staged', target, baseCommit, stored: [...new Set(files.map((file) => file.sha))] };
}

/** Store the files of one request. Refuses what a push may never carry. */
export async function storePushedFiles(provider: GitProvider, target: LocalGitLink, value: unknown) {
  const files = readFiles(value);
  const oversized = findOversizedBlob(files);

  if (oversized) {
    throw invalid(describeOversizedBlob(oversized));
  }

  return stagedPushOf(provider).storeFiles(parseRepo(target.repository, target.branch), files);
}

export type CommitPushResult = { kind: 'diverged'; remoteHead: string } | { kind: 'committed'; commitSha: string };

/** Commit the stored files, unless the branch moved after `start` read it. */
export async function commitPush(input: {
  provider: GitProvider;
  target: LocalGitLink;
  baseCommit: unknown;
  files: unknown;
  summary?: string;
}): Promise<CommitPushResult> {
  const { provider, target, baseCommit, summary } = input;
  const files = readStoredFiles(input.files);
  const ref = parseRepo(target.repository, target.branch);
  const head = await provider.getBranchHead(ref);

  if (head && head !== baseCommit) {
    return { kind: 'diverged', remoteHead: head };
  }

  const { commitSha } = await stagedPushOf(provider).commitStoredFiles({ ref, files, parent: head, summary });

  return { kind: 'committed', commitSha };
}

const BLOB_SHA = /^[0-9a-f]{40}$/;

const invalid = (message: string) => new GitProviderError({ kind: 'invalid', message });

function stagedPushOf(provider: GitProvider): StagedPush {
  if (!provider.stagedPush) {
    throw invalid('This provider takes a project in one request only.');
  }

  return provider.stagedPush;
}

/** A path as the browser must send it: inside the project, already repository-relative, and never a secret. */
function readPath(value: unknown): string {
  const isPlain =
    typeof value === 'string' &&
    value !== '' &&
    toRepoRelativePath(value) === value &&
    value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');

  if (!isPlain) {
    throw invalid('A file of this push has a path that is not valid.');
  }

  if (isSecretPath(value)) {
    throw invalid(`${value} holds secrets, so it is never sent to a repository.`);
  }

  return value;
}

function readList(value: unknown): Record<string, unknown>[] {
  const isList = Array.isArray(value) && value.length > 0 && value.every((item) => item && typeof item === 'object');

  if (!isList) {
    throw invalid('There is nothing to save yet — make a change first.');
  }

  return value;
}

function readFiles(value: unknown): TreeBlob[] {
  const files = readList(value).map((item): TreeBlob => {
    const path = readPath(item.path);

    if (typeof item.content !== 'string' || (item.encoding !== 'utf-8' && item.encoding !== 'base64')) {
      throw invalid(`${path} arrived without its content.`);
    }

    return { path, content: item.content, encoding: item.encoding };
  });

  if (files.length > 1 && files.some((file) => file.encoding === 'base64')) {
    throw invalid('A binary file is sent on its own.');
  }

  return files;
}

function readStoredFiles(value: unknown): StoredFile[] {
  return readList(value).map((item) => {
    const path = readPath(item.path);

    if (typeof item.sha !== 'string' || !BLOB_SHA.test(item.sha)) {
      throw invalid(`${path} was not stored.`);
    }

    return { path, sha: item.sha };
  });
}
