/**
 * The client's door to the server (SPEC §4.5, §4.5.4b, §4.5.4d).
 *
 * The server holds a project's RECORD: who owns it, its platform, its template and its billing. Everything
 * else is in the project's folder on the user's computer — files, conversations, name, first request, Git
 * link — so nothing here sends a file, a message or a name to be kept. The two things that look like an
 * exception are not stored: a save relays the files to the user's own repository, and its first time also
 * carries the project's name, which names that repository.
 *
 * 🔴 **Every Git request carries the link, and every answer that moves it is written back to the folder**
 * (`postLinkedGitOp`). That is one rule in one place: an operation that skipped it would compare the next push
 * with a commit the project has already left.
 *
 * **Never send a `projectId` we did not get from the server.** It is checked on every route
 * (`requireOwnedProject`), and a project that is not yours reports 404 — not 403 — because a 403 would confirm
 * the id exists and turn the route into an enumeration oracle (§4.5.3).
 *
 * File payloads are `SerializedFileMap`: binary bytes travel as base64, which is a WIRE format and never live
 * store state.
 */
import { toast } from 'react-toastify';
import { GIT_SYNC_ENABLED } from '~/lib/git/git-sync';
import { normalizeRepoFileMap } from '~/lib/git/paths';
import { readProjectFacts, saveProjectFacts } from '~/lib/local-project';
import type { LocalGitLink, LocalProjectData } from '~/lib/local-project/project-format';
import { applySettlement } from '~/lib/stores/session';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import type { CreationPlan } from '~/lib/agent/creation-plan';
import type { Project } from '~/types/project';
import type { GamePlatformId } from '~/types/game-registry';
import type { ProjectOrigin } from '~/lib/registry/import-origin';
import { createScopedLogger } from '~/utils/logger';
import { pushInSteps, type PushProgress } from './staged-push';

const logger = createScopedLogger('projects-client');

/** The uniform error envelope every server route returns (`app/lib/.server/http.ts`). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly isRetryable: boolean,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,

    /*
     * The session is an httpOnly cookie. Without this, every one of these calls is anonymous — which
     * in local mode silently "works" (there is no 401) and in production silently 401s. Both failure
     * modes are confusing enough to be worth the explicit flag.
     */
    credentials: 'same-origin',
    headers: init?.body ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let isRetryable = response.status >= 500;

    try {
      const body = (await response.json()) as { message?: string; isRetryable?: boolean };
      message = body.message ?? message;
      isRetryable = body.isRetryable ?? isRetryable;
    } catch {
      // A non-JSON error body is not worth failing differently over.
    }

    logger.error(`${init?.method ?? 'GET'} ${path} -> ${response.status}: ${message}`);

    throw new ApiError(message, response.status, isRetryable);
  }

  return response.json() as Promise<T>;
}

/* ---------------------------------------------------------------- projects */

/**
 * Register a new project on the server — the call that also takes the flat creation charge (§4.4a) when the
 * project is made from a platform template. An import is free and returns no balance. The project's name is not
 * sent: the caller writes it to the project's folder (`ensureFolderForProject`).
 *
 * @param input.templateId - The `game_registry` entry it is seeded from.
 * @param input.platform - The game platform it is built on. Omitted, the server records `babylonjs`;
 *   an unknown value is refused with a 400.
 * @param input.origin - `import` when the project brings its own files (a folder or repo import): the server's
 *   Desktop Client Bridge creation gate covers only new projects built from a starter, and skips (and records)
 *   an import only when it also registers with the import template (`IMPORT_TEMPLATE_ID`).
 * @returns The created project as the server stored it.
 * @throws {ApiError} When the server refuses the create (402 for credits, 401 or 403 for an
 *   account that is signed out or unverified, 400 for an unknown platform, 409
 *   `BRIDGE_REQUIRED` for a new BabylonJS / Unity / Unreal project the bridge cannot build yet).
 */
export async function createProject(input: {
  templateId: string;
  platform?: GamePlatformId;
  origin?: ProjectOrigin;
}): Promise<Project> {
  const { project, balance } = await api<{ project: Project; balance?: number }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });

  // Show the charge straight away. Absent when nothing was charged, which must not move the number.
  applySettlement(balance ?? null);

  logger.info(`Created project ${project.id}`);

  return project;
}

export async function getProject(projectId: string): Promise<Project> {
  const { project } = await api<{ project: Project }>(`/api/projects/${projectId}`);
  return project;
}

/** What a project's folder says about it, sent when a local App Builder lost the project's record. */
export interface ProjectRestoreFacts {
  templateId: string;
  platform?: GamePlatformId;
  createdAt: string;
  supabaseRef: string | null;
  playerServices: { gameKey: string; url: string } | null;
  gameServicesEnabled: boolean;
}

/**
 * Register a project again under the id its folder has. Only a local App Builder does it.
 * @throws {ApiError} 404 when the server uses accounts or never made this id.
 */
export async function restoreProject(projectId: string, facts: ProjectRestoreFacts): Promise<Project> {
  const { project } = await api<{ project: Project }>(`/api/projects/${projectId}`, {
    method: 'PUT',
    body: JSON.stringify(facts),
  });

  return project;
}

/** The longest name a project may have. */
export const MAX_PROJECT_NAME_LENGTH = 120;

/**
 * Change the project's name. The name is kept in its folder only, so no request is made.
 * @throws When the folder cannot be reached or written.
 */
export async function renameProject(projectId: string, name: string): Promise<LocalProjectData> {
  return saveProjectFacts(projectId, { name: name.trim().slice(0, MAX_PROJECT_NAME_LENGTH) });
}

/**
 * Record the game platform of a project whose platform was only known after it was created — an
 * imported repo, which is registered before its clone has fetched a file.
 *
 * @param projectId - A project the caller owns.
 * @param platform - The platform its files show.
 * @returns The updated project.
 * @throws {ApiError} When the server refuses (400 for an unknown platform, 404 for a project not owned).
 */
export async function setProjectPlatform(projectId: string, platform: GamePlatformId): Promise<Project> {
  const { project } = await api<{ project: Project }>(`/api/projects/${projectId}`, {
    method: 'PATCH',
    body: JSON.stringify({ platform }),
  });

  return project;
}

/**
 * Store (or clear, with `null`) what the first build still owes: the plan's steps and how far it got, or that a
 * blank canvas was asked for. The request itself is in the project's folder (`buildBrief`) and is never sent.
 *
 * On the PROJECT, not in this browser, because the server moves it on when a build ends with no tab open.
 */
export async function saveCreationHandoff(
  projectId: string,
  handoff: { blankCanvas?: true; plan?: CreationPlan } | null,
): Promise<void> {
  await api<{ project: Project }>(`/api/projects/${projectId}`, {
    method: 'PATCH',
    body: JSON.stringify({ creationHandoff: handoff }),
  });
}

export async function deleteProject(projectId: string): Promise<void> {
  await api<{ ok: true }>(`/api/projects/${projectId}`, { method: 'DELETE' });
}

/* --------------------------------------------------------------- git requests */

/*
 * Every helper below returns an OUTCOME and never throws, unlike `api()`. These operations replace the user's
 * whole working tree or write to their own account, so a failure has to be LOUD at the call site, and a thrown
 * error at a caller that forgot a `catch` is a spinner that stops and a user who believes they are saved. The
 * caller must read `ok`.
 *
 * ⚠️ **None of them accepts or forwards a credential.** The server resolves it from the session
 * (`no-client-token.spec.ts`).
 */

/** What every Git helper returns. */
export interface GitOutcomeBase {
  ok: boolean;

  /** The provider connection lapsed; send the user back through OAuth. */
  reconnect?: boolean;

  /** Worth trying again (rate limit, transport). A refused branch name is not. */
  retryable?: boolean;

  /** What kind of provider failure this was (`GitErrorKind`), and how long a rate limit asked us to wait. */
  kind?: string;
  retryAfterMs?: number;
  message?: string;
}

/** The link an operation moved to, written to the project's folder before the caller sees the outcome. */
interface MovedLink {
  link?: LocalGitLink;
}

const TOO_LARGE_FOR_ONE_REQUEST_MESSAGE =
  'This project is too large to send in one piece, which is how it is saved to GitLab. Save it to GitHub, or move large source files out of the project folder.';

/**
 * One POST to the project git route, parsed into an outcome.
 *
 * ⚠️ Written ONCE: a copy per operation is a chance each for one of them to turn an HTML 500 page into an
 * unhandled `SyntaxError` at the call site.
 */
async function postGitOp<T extends GitOutcomeBase>(
  projectId: string,
  body: Record<string, unknown>,
  transportMessage: string,
): Promise<T> {
  let response: Response;
  let requestBody: string;

  try {
    requestBody = JSON.stringify(body);
  } catch (error) {
    // Not a connection problem: the files are longer together than a string can be.
    logger.error(`Git op ${String(body.op)} is too large to send for ${projectId}`, error);

    return { ok: false, retryable: false, message: TOO_LARGE_FOR_ONE_REQUEST_MESSAGE } as T;
  }

  try {
    response = await fetch(`/api/projects/${projectId}/github`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody,
    });
  } catch {
    return { ok: false, retryable: true, message: transportMessage } as T;
  }

  const payload = (await response.json().catch(() => null)) as (T & { error?: boolean; isRetryable?: boolean }) | null;

  if (!payload) {
    // A non-JSON body (an HTML 500 page) must not become a silent success or an unhandled throw.
    return {
      ok: false,
      retryable: response.status >= 500,
      message: `The server returned an error (${response.status}).`,
    } as T;
  }

  if (payload.ok) {
    return payload;
  }

  // The remote having moved is an answer, not a fault, and it carries no sentence of its own.
  if (payload.message) {
    logger.error(`Git op ${String(body.op)} failed for ${projectId}: ${payload.message}`);
  }

  /*
   * ⚠️ Two spellings arrive here. The route's refusals carry `{ error: true, message }` and no `ok` at all, and
   * the retry signal is `retryable` from the git route's own mapper but `isRetryable` from the uniform error
   * envelope (`http.ts`). Collapsed here, at the one boundary that sees both.
   */
  return {
    ...payload,
    ok: false,
    retryable: payload.retryable ?? payload.isRetryable ?? response.status >= 500,
    message: payload.message ?? `The server returned an error (${response.status}).`,
  };
}

/**
 * Links the folder would not take, kept for this tab. The repository has already moved, so the next request
 * must send the new link and not the one on disk, or it would push against a commit the project has left.
 */
const unwrittenLinks = new Map<string, LocalGitLink>();

const LINK_NOT_WRITTEN_MESSAGE =
  'Your repository is up to date, but your project folder could not be updated with it. Keep this tab open and sync again.';

/** Write the link an operation ended on to the project's folder. A failure is shown and the link is kept here. */
async function storeLink(projectId: string, link: LocalGitLink): Promise<void> {
  try {
    await saveProjectFacts(projectId, { gitLink: link });
    unwrittenLinks.delete(projectId);
  } catch (error) {
    unwrittenLinks.set(projectId, link);
    logger.error(`Could not write the repository link of ${projectId} to its folder`, error);
    toast.error(LINK_NOT_WRITTEN_MESSAGE, { autoClose: false, toastId: `link-not-written-${projectId}` });
  }
}

/**
 * A Git request about the project's OWN repository: send the link its folder holds, and write back the link it
 * ends on. A folder that cannot be read refuses the operation — read as "no link", a save would create a second
 * repository for a project that already has one.
 */
async function postLinkedGitOp<T extends GitOutcomeBase>(
  projectId: string,
  body: Record<string, unknown>,
  transportMessage: string,
): Promise<T> {
  return withProjectLink<T>(projectId, (link, projectName) => {
    // The name goes along once, to name the repository the first save creates.
    const address = link ? { link } : body.op === 'save' ? { projectName } : {};

    return postGitOp<T & MovedLink>(projectId, { ...body, ...address }, transportMessage);
  });
}

/** Run a Git operation with the link the project's folder holds, and write back the one it ends on. */
async function withProjectLink<T extends GitOutcomeBase>(
  projectId: string,
  run: (link: LocalGitLink | undefined, projectName: string) => Promise<T & MovedLink>,
): Promise<T> {
  let facts: LocalProjectData;

  try {
    facts = await readProjectFacts(projectId);
  } catch (error) {
    return { ok: false, retryable: true, message: (error as Error).message } as T;
  }

  const outcome = await run(unwrittenLinks.get(projectId) ?? facts.gitLink, facts.name);

  if (outcome.ok && outcome.link) {
    await storeLink(projectId, outcome.link);
  }

  return outcome;
}

/**
 * Fetch-boundary normalization. A damaged repo (one carrying a nested workdir prefix) must not round-trip its
 * damage into the sandbox — and these files are about to REPLACE the working tree, so a wrong prefix here is
 * not a cosmetic path bug, it is a restore that deletes everything it failed to match.
 */
function withNormalizedFiles<T extends { files?: SerializedFileMap }>(outcome: T): T {
  return outcome.files ? { ...outcome, files: normalizeRepoFileMap(outcome.files) } : outcome;
}

/* ------------------------------------------------------------------- saving */

export interface RepoStatus {
  linked: boolean;
  provider?: 'github' | 'gitlab';
  repo?: string;
  branch?: string;
  lastSyncedCommitSha?: string;

  /**
   * The repo's head. `null` = the branch has no commits. **ABSENT = we could not ask** (offline, or a
   * lapsed token) — which `selectMountSource` treats as "unknown", never as "empty".
   */
  remoteHead?: string | null;

  /** True when the provider could not be reached. `remoteHead` is then absent, not null. */
  unreachable?: boolean;

  /**
   * Which git providers this deployment has OAuth configured for. Drives the first-save provider
   * choice: an unlinked project with more than one option must ask where it should live rather than
   * defaulting silently to one. Absent/one entry → no choice to offer.
   */
  configuredProviders?: Array<'github' | 'gitlab'>;
}

/** The link as the folder holds it, for when the server cannot be asked. */
function statusOfLink(link: LocalGitLink | undefined): RepoStatus {
  if (!link) {
    return { linked: false, unreachable: true };
  }

  return {
    linked: true,
    provider: link.provider,
    repo: link.repository,
    branch: link.branch,
    lastSyncedCommitSha: link.lastSyncedCommit,
    unreachable: true,
  };
}

async function knownLink(projectId: string): Promise<LocalGitLink | undefined> {
  const unwritten = unwrittenLinks.get(projectId);

  if (unwritten) {
    return unwritten;
  }

  try {
    return (await readProjectFacts(projectId)).gitLink;
  } catch (error) {
    logger.warn(`Could not read the repository link of ${projectId}: ${(error as Error).message}`);

    return undefined;
  }
}

/**
 * Where this project is saved, and where its repo is right now.
 *
 * Never throws: opening a project must work offline. The link comes from the folder, so a project stays linked
 * when the server cannot be reached; only `remoteHead` is then missing.
 */
export async function getRepoStatus(projectId: string): Promise<RepoStatus> {
  if (!GIT_SYNC_ENABLED) {
    // A link an older version wrote stays in the folder, unread.
    return { linked: false };
  }

  const link = await knownLink(projectId);
  const query = link ? `?${new URLSearchParams({ ...link })}` : '';

  try {
    const response = await fetch(`/api/projects/${projectId}/github${query}`, { credentials: 'same-origin' });

    if (!response.ok) {
      return statusOfLink(link);
    }

    return (await response.json()) as RepoStatus;
  } catch {
    return statusOfLink(link);
  }
}

/** A read or a replacement that carries a tree. `files` is normalised at the fetch boundary. */
export interface BranchTreeOutcome extends GitOutcomeBase {
  files?: SerializedFileMap;
  head?: string;
  branch?: string;
}

/** Pull the linked repo's files. The caller checkpoints before applying them (§4.12). */
export async function pullFromRepo(projectId: string): Promise<BranchTreeOutcome> {
  return withNormalizedFiles(
    await postLinkedGitOp<BranchTreeOutcome>(projectId, { op: 'pull' }, 'Could not reach the server.'),
  );
}

/** The two buttons (§4.13). There is deliberately no third option, and `merge` is not coming. */
export type DivergenceChoice = 'pull-overwrite' | 'push-to-new-branch';

export interface ResolveOutcome extends GitOutcomeBase {
  /** `pull-overwrite` — the repo's files, to mount. The caller checkpoints BEFORE applying them. */
  files?: SerializedFileMap;

  /** `push-to-new-branch` — where the user's work went. Worth showing them; it is theirs to find. */
  branch?: string;
}

/**
 * Answer a divergence (§4.13) — the repo moved AND this browser has work that was never saved.
 *
 * The platform never merges, so there are exactly two answers and the user picks one. Both are
 * lossless: `pull-overwrite` is preceded by a local checkpoint (the caller's job — it holds the files),
 * and `push-to-new-branch` puts the user's version somewhere new rather than over anything.
 */
export async function resolveDivergence(
  projectId: string,
  choice: DivergenceChoice,
  input?: { files?: SerializedFileMap; summary?: string },
): Promise<ResolveOutcome> {
  if (choice === 'push-to-new-branch' && input?.files) {
    return pushProject(projectId, { ...input, files: input.files, isNewBranch: true }, { op: 'resolve', choice });
  }

  return withNormalizedFiles(
    await postLinkedGitOp<ResolveOutcome>(
      projectId,
      { op: 'resolve', choice, ...input },
      'Could not reach the server. Your work is still here — try again.',
    ),
  );
}

export interface SaveOutcome extends GitOutcomeBase {
  /** The repo the project now lives in, `owner/name`. */
  repo?: string;
  branch?: string;
  provider?: 'github' | 'gitlab';
  commitSha?: string;

  /** True when Save created the repository (first save) rather than pushing to an existing link. */
  created?: boolean;

  /** The remote moved — the caller must offer the two-button choice (§4.13). Never merge. */
  divergence?: boolean;
}

/**
 * Save (§4.5.4b) — put this project in the user's own repository.
 *
 * On first save the server creates a private repo named after the project and pushes; afterwards this is a push
 * to the repo they already have. Either way the files are not kept on the way through.
 *
 * @param input.provider - Matters only on the FIRST save: which account the repo is created in. A linked
 *   project says so itself, so sending it on every push is harmless.
 */
export async function saveProjectToRepo(projectId: string, input: PushInput): Promise<SaveOutcome> {
  return pushProject(projectId, input, { op: 'save' });
}

interface PushInput {
  files: SerializedFileMap;
  summary?: string;
  provider?: 'github' | 'gitlab';
  onProgress?: (progress: PushProgress) => void;
}

const PUSH_TRANSPORT_MESSAGE = 'Could not reach the server. Your work is still here — try again.';

/**
 * Push file by file (`staged-push.ts`), or with `wholeOp` in one request for a provider that has no other way.
 */
async function pushProject(
  projectId: string,
  input: PushInput & { isNewBranch?: boolean },
  wholeOp: Record<string, unknown>,
): Promise<SaveOutcome> {
  const { files, summary, provider, isNewBranch, onProgress } = input;
  const post = <T extends GitOutcomeBase>(body: Record<string, unknown>) =>
    postGitOp<T>(projectId, body, PUSH_TRANSPORT_MESSAGE);

  return withProjectLink<SaveOutcome>(projectId, async (link, projectName) => {
    if (isNewBranch && !link) {
      return { ok: false, message: 'This project is not linked to a repository yet.' };
    }

    const outcome = await pushInSteps({
      projectId,
      files,
      link,
      projectName,
      provider,
      summary,
      isNewBranch,
      post,
      onProgress,
    });

    return outcome ?? post({ ...wholeOp, files, summary, provider, ...(link ? { link } : { projectName }) });
  });
}

/* ------------------------------------------------------------------ import */

export interface CloneOutcome extends GitOutcomeBase {
  /** The repository's tree, ready to write to the sandbox. Normalised at the fetch boundary. */
  files?: SerializedFileMap;
  head?: string;

  /** How the server resolved the coordinate — `owner/name`, and the branch it actually read. */
  repo?: string;
  branch?: string;
  provider?: 'github' | 'gitlab';

  /** Secret files the import declined to carry. Reported, never silently dropped. */
  skippedSecrets?: string[];
}

/**
 * Import an existing repository into this project (§4.13). The project has no folder yet, so no link is sent.
 *
 * The server resolves the credential from the caller's session, fetches the tree, and hands it back;
 * **the browser sends no credential and never sees one**. `repo` is whatever the user typed (a URL, an `scp`
 * address, or a bare `owner/repo`); reducing it to a coordinate is the server's job, because it is also the
 * SSRF wall (`git/clone.ts`).
 */
export async function cloneRepoIntoProject(
  projectId: string,
  input: { repo: string; branch?: string; provider?: 'github' | 'gitlab' },
): Promise<CloneOutcome> {
  return withNormalizedFiles(
    await postGitOp<CloneOutcome>(
      projectId,
      { op: 'clone', ...input },
      'Could not reach the server. Try the import again.',
    ),
  );
}

export type LinkOutcome = GitOutcomeBase;

/**
 * Record which repository this project lives in, in its folder.
 *
 * 🔴 **All of it or none.** Provider, repository and branch are one fact. `provider` is REQUIRED because a
 * GitLab project that records GitHub resolves the wrong token against the wrong host on every push. The server
 * checks the address and stores nothing.
 *
 * @param input.head - The commit the caller already holds. An import has one; a link the user typed has not.
 */
export async function linkProjectToRepo(
  projectId: string,
  input: { repo: string; branch: string; provider: 'github' | 'gitlab'; head?: string },
): Promise<LinkOutcome> {
  const outcome = await postGitOp<LinkOutcome & MovedLink>(
    projectId,
    { op: 'link', ...input },
    'Could not reach the server to check where this project is saved.',
  );

  if (!outcome.ok || !outcome.link) {
    return outcome;
  }

  try {
    await saveProjectFacts(projectId, { gitLink: outcome.link });
  } catch (error) {
    // Nothing was pushed, so this project is honestly unlinked.
    return { ok: false, retryable: true, message: (error as Error).message };
  }

  unwrittenLinks.delete(projectId);

  return { ok: true };
}

/* ------------------------------------------------------------------- chats */

/**
 * Mint the id a chat is known by everywhere: its file name on disk, its billing row, its AI session (§4.5.6).
 *
 * 🔴 **Never use the local chat id for this.** `getNextId` is `max(local keys) + 1` — a per-browser
 * counter — so every browser's first chat is "1", and two chats would be one file.
 */
export function mintServerChatId(): string {
  return crypto.randomUUID();
}

/** What a chat id is — the shared rule (`chat-id.ts`), re-exported so callers here have it to hand. */
export { isServerChatId } from './chat-id';

/**
 * Forget one conversation on the server: settle what its AI session still owes and remove its billing row. The
 * server holds none of its messages; its file is the caller's to remove, AFTER this succeeds.
 */
export async function deleteChat(projectId: string, serverChatId: string): Promise<void> {
  await api<{ ok: true }>(`/api/projects/${projectId}/chats/${serverChatId}`, { method: 'DELETE' });
}

/* ------------------------------------------------------------------ branches */

/*
 * The summary shapes are declared HERE rather than imported from `~/lib/.server/git/provider`, which is
 * server-only — importing it would pull the adapters (and their secrets reach) into the client bundle. They are
 * the wire shape, so they must stay structurally identical to the server's.
 */

/** One branch, as the picker and the switch decision need it. Mirrors the server's `BranchSummary`. */
export interface BranchSummary {
  name: string;
  head: string;
  isDefault: boolean;

  /** Advisory. The provider owns the rule — DIM a protected branch, never treat its absence as permission. */
  protected: boolean;
}

/** One commit for the history list. Short message only — never a diff. Mirrors `CommitSummary`. */
export interface CommitSummary {
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface ListBranchesOutcome extends GitOutcomeBase {
  branches?: BranchSummary[];
}

export interface ListCommitsOutcome extends GitOutcomeBase {
  commits?: CommitSummary[];

  /** Absent = the end of the history. Never an empty string, which reads as "there is more". */
  nextCursor?: string;
}

export interface BranchWriteOutcome extends GitOutcomeBase {
  branch?: string;
  head?: string;

  /**
   * `'name-taken'` — the branch already exists. The route echoes the TYPED name back in `name` so
   * the dialog can put it straight back in the field for editing; it never suffixes to `-2` and
   * never adopts, for `ensureRepo`'s reason (a name the user did not choose is a surprise, and
   * adopting somebody else's branch is destructive).
   */
  kind?: string;
  name?: string;
}

/** Every branch in the project's linked repository. An empty repository legitimately returns `[]`. */
export async function listBranches(projectId: string): Promise<ListBranchesOutcome> {
  return postLinkedGitOp<ListBranchesOutcome>(
    projectId,
    { op: 'branches' },
    'Could not reach the server to read the branches.',
  );
}

/** One bounded page of a branch's history. `limit` is clamped server-side; a bad value never refuses. */
export async function listCommits(
  projectId: string,
  input: { branch?: string; limit?: number; cursor?: string } = {},
): Promise<ListCommitsOutcome> {
  return postLinkedGitOp<ListCommitsOutcome>(
    projectId,
    { op: 'commits', ...input },
    'Could not reach the server to read the history.',
  );
}

/**
 * Read a branch's tree WITHOUT agreeing with it — the Review-changes read. Unlike `pullFromRepo`, the answer
 * carries no link: looking at a branch is not agreeing with it.
 */
export async function readBranchTree(projectId: string, input: { branch?: string } = {}): Promise<BranchTreeOutcome> {
  return withNormalizedFiles(
    await postLinkedGitOp<BranchTreeOutcome>(
      projectId,
      { op: 'tree', ...input },
      'Could not reach the server to read the branch.',
    ),
  );
}

/**
 * Create a branch from what the user is looking at, and point the project at it.
 *
 * **No file is touched** — the in-progress work carries onto the new branch, which is the whole
 * feature. A collision returns `kind: 'name-taken'` with the typed name intact in `name` for
 * editing; it never suffixes and never adopts.
 */
export async function createBranch(projectId: string, name: string): Promise<BranchWriteOutcome> {
  return postLinkedGitOp<BranchWriteOutcome>(
    projectId,
    { op: 'create-branch', name },
    'Could not reach the server to create the branch.',
  );
}

/**
 * Delete a branch in the user's own repository.
 *
 * ⚠️ The one operation in this group with **no undo** — a checkpoint is a snapshot of FILES and
 * cannot restore a remote ref. The current branch and the repository default are refused server-side,
 * each with its own sentence.
 */
export async function deleteBranch(projectId: string, name: string): Promise<BranchWriteOutcome> {
  return postLinkedGitOp<BranchWriteOutcome>(
    projectId,
    { op: 'delete-branch', name },
    'Could not reach the server to delete the branch.',
  );
}

/**
 * Switch the project to another branch: read its tree and move the link to it.
 *
 * Branch and commit move together, to the head the server just read. The caller applies the returned files
 * through `applyBranchTree` — never by re-mounting.
 */
export async function switchBranch(projectId: string, branch: string): Promise<BranchTreeOutcome> {
  return withNormalizedFiles(
    await postLinkedGitOp<BranchTreeOutcome>(
      projectId,
      { op: 'switch-branch', branch },
      'Could not reach the server to switch branches. Your work is still here — try again.',
    ),
  );
}

/**
 * Read the project's own branch back, so the client can reset to it.
 *
 * The link is NOT moved — it already names this branch, and the client is the party that decides
 * whether the reset landed. Refused for an unlinked project: there is nothing to reset *to*, and it
 * must never degrade to "delete everything".
 */
export async function discardChanges(projectId: string): Promise<BranchTreeOutcome> {
  return withNormalizedFiles(
    await postLinkedGitOp<BranchTreeOutcome>(
      projectId,
      { op: 'discard' },
      'Could not reach the server. Your work is still here — try again.',
    ),
  );
}
