/**
 * Git sync for one project (SPEC §4.5.4b, §4.13).
 *
 * 🔴 Only `clone`, the import, is on. The rest is switched off in `git/git-sync.ts`, here and in the app.
 *
 *   GET  /api/projects/:id/github?provider=&repository=&branch=&lastSyncedCommit=   → the repo's head
 *   POST /api/projects/:id/github  { op, link?, … }
 *     { op: 'save',    files, summary?, projectName?, provider? }  → create the repo + push + link
 *     { op: 'clone',   repo, branch?, provider? }                  → import a repo's tree
 *     { op: 'link',    repo, branch, provider, head? }             → check an address and make it a link
 *     { op: 'push',    files, summary? }
 *     { op: 'push-start',  projectName?, provider?, target?, newBranch? }  → where a push goes, and what is there
 *     { op: 'push-files',  target, files: [{ path, content, encoding }] }  → store one large or a few small files
 *     { op: 'push-commit', target, baseCommit, files: [{ path, sha }], summary? }  → commit what was stored
 *     { op: 'pull' }
 *     { op: 'resolve', choice, files? }
 *     { op: 'branches' | 'commits' | 'tree' | 'create-branch' | 'delete-branch' | 'switch-branch' | 'discard' }
 *
 * ## 🔴 The link comes with the request and goes back with the answer (§4.5.4d)
 *
 * Which repository a project is in is kept in its folder on the user's computer, not here. Every request
 * carries it as `link` (`git/request-link.ts` checks it), and every operation that moves it answers with
 * the new `link`, which the browser writes to the folder. A request without one is an unlinked project.
 *
 * Two walls as always (verified user + owned project). No entitlement check anywhere — Pro adds only
 * BYOK + model choice (§4.6.1); a person's project is never held hostage to the platform (§4.13).
 *
 * ## 🔴 A project is not sent as one request (§4.13)
 *
 * `save` and `push` carry every file in one body, and a large game does not fit in one: a JavaScript string
 * ends at about 512 MB. So the browser pushes in the three `push-*` steps (`git/staged-push.ts`), and uses
 * the one-body ops only for a provider that has no steps (GitLab, `staged: false`).
 *
 * ## 🔴 This route is a RELAY, not a store (§4.5.4b)
 *
 * The user's game lives on their computer and, if they want, in their repo. So `push` takes the files from
 * the request body and hands them straight to the provider, and `pull` hands the provider's answer
 * straight back. The bytes exist here only for the life of the request.
 *
 * The checkpoint that a pull must take FIRST (§4.12, §4.13) therefore also happens client-side, before
 * the pulled files are applied. The server cannot take it: it has nothing to take a checkpoint OF.
 *
 * ## 🔴 The token no longer comes from the client (§4.5.4b)
 *
 * This route used to read `body.token` — a raw PAT the browser kept in `localStorage` and re-sent in
 * the POST body on every op — with the inherited `git:github.com` connector cookie as a fallback. Both
 * paths are GONE. The credential is resolved server-side from the encrypted per-user store
 * (`git/resolve.ts`), refreshed if needed: under §4.5.4b it is the key to the only permanent copy of
 * the user's game, and one that lives in a browser and crosses the wire on every save is a leak with a
 * retry loop. Pinned by `git/no-client-token.spec.ts`.
 *
 * A missing or lapsed connection surfaces as a typed `auth` error (HTTP 401 + `reconnect: true`), never
 * as a silently skipped save — §4.5.4b: "a lapsed token must never silently drop saves."
 *
 * Push is fast-forward only: if the remote moved, the route returns a `divergence` payload and the
 * client shows the two-button choice (§4.13) — the platform NEVER merges.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { denyWithoutPositiveBalance } from '~/lib/.server/billing/project-account';
import { divergenceBranchName, isValidDivergenceChoice } from '~/lib/.server/git/sync-logic';
import { GitProviderError, parseRepo, type GitProvider, type GitProviderId } from '~/lib/.server/git/provider';
import { readQueryLink, readRequestLink } from '~/lib/.server/git/request-link';
import { resolveProvider } from '~/lib/.server/git/resolve';
import { configuredProviders } from '~/lib/.server/git/oauth';
import { saveToNewRepo } from '~/lib/.server/git/save';
import { commitPush, startPush, storePushedFiles } from '~/lib/.server/git/staged-push';
import { cloneRepository, parseCloneTarget, readBranchTree } from '~/lib/.server/git/clone';
import { decideBranchCreateBase, decideBranchDelete } from '~/lib/.server/git/branch-ops';
import { GIT_SYNC_DISABLED_REASON, GIT_SYNC_ENABLED } from '~/lib/git/git-sync';
import { branchDeleteAvailability } from '~/lib/persistence/branch-delete';
import { validateBranchName } from '~/lib/.server/git/branch-name';
import { isProjectClaimed } from '~/lib/.server/agent/inflight';
import {
  BRANCH_WRITE_RATE_LIMIT,
  CLONE_RATE_LIMIT,
  enforceUserRateLimit,
  TREE_READ_RATE_LIMIT,
} from '~/lib/.server/security/user-rate-limit';
import { getOAuthConfig } from '~/lib/.server/git/oauth';
import { errorResponse } from '~/lib/.server/http';
import { createScopedLogger } from '~/utils/logger';
import type { LocalGitLink } from '~/lib/local-project/project-format';
import type { SerializedFileMap } from '~/lib/binary/binary-files';

const logger = createScopedLogger('git.sync-route');

interface Body {
  op:
    | 'save'
    | 'clone'
    | 'link'
    | 'push'
    | 'push-start'
    | 'push-files'
    | 'push-commit'
    | 'pull'
    | 'resolve'
    | 'branches'
    | 'commits'
    | 'tree'
    | 'create-branch'
    | 'delete-branch'
    | 'switch-branch'
    | 'discard';

  /** The project's repository, from its folder. Absent on an unlinked project. Checked by `readRequestLink`. */
  link?: unknown;
  repo?: string;
  branch?: string;
  provider?: string;

  /** `save` only: what to call the repository of a project that has none yet. Used once, never stored. */
  projectName?: unknown;

  /** The project's files, from the browser. The `push-*` ops send a list instead (`git/staged-push.ts`). */
  files?: SerializedFileMap;

  /** `push-*`: the repository and branch of this push, as `push-start` answered it. */
  target?: unknown;

  /** `push-commit`: the commit `push-start` found the branch on, or null for a branch with none. */
  baseCommit?: unknown;

  /** `push-start`: keep this version on a new branch instead of the project's own. */
  newBranch?: unknown;
  summary?: string;
  choice?: string;

  /** `link` only: the commit the caller already holds — see the `link` branch for why it matters. */
  head?: unknown;

  /**
   * `commits` only: page size and page cursor. Both are **`unknown` on purpose** — they arrive in a
   * browser body, so the declared type must say "not yet checked" rather than assert a shape nothing
   * verified. `limit` is clamped by `clampHistoryLimit`; `cursor` is coerced by the adapters'
   * `parseCursor` before it can reach a provider query string.
   */
  limit?: unknown;
  cursor?: unknown;

  /** `create-branch` / `delete-branch`: the branch name, VALIDATED before it reaches a provider path. */
  name?: unknown;
}

/**
 * How many commits one history page may carry.
 *
 * ⚠️ **CLAMPED, NOT VALIDATED.** The value arrives in a browser body, and every wrong answer here is
 * silent: too large is an unbounded read on our egress, and a refusal is an error card where the user
 * asked for a list. `parseUserEffort`'s rule — resolve DOWN, never invent something more expensive —
 * with a floor so `0` (which `Number(undefined)` and an empty field both produce) cannot mean "ask the
 * provider for no rows and render an empty history".
 */
const DEFAULT_HISTORY_LIMIT = 20;
const MAX_HISTORY_LIMIT = 100;

export function clampHistoryLimit(raw: unknown): number {
  const value = Math.floor(Number(raw));

  if (!Number.isFinite(value) || value < 1) {
    return DEFAULT_HISTORY_LIMIT;
  }

  return Math.min(value, MAX_HISTORY_LIMIT);
}

/**
 * The refusal a tree-replacing op gives while a generation holds the project.
 *
 * ⚠️ **ONE sentence, one trailing clause per op** — and the clause is the point, not decoration. This
 * shipped as a single constant ending "…before changing branches", served to Discard as well, which
 * tells a user who pressed Discard that they cannot do something they did not ask for. That is the
 * defect T4 had just fixed one file over (`RateLimitedError`'s dropped `subject`): a refusal naming
 * the wrong operation is the same class as one naming no cause — the user goes looking for a problem
 * that does not exist, and blames whichever button they last touched (`share/build-failure.ts`).
 *
 * The shared HALF stays shared, because the condition and the advice ("wait, or press Stop") really
 * are one fact; only the verb varies. `GenerationInFlightError` says the same thing on the generation
 * path — deliberately a sibling rather than a re-use, since that class is an ERROR the proxy throws
 * and this is a route refusal with no stack to carry.
 */
const IN_FLIGHT_VERB: Record<'switch-branch' | 'discard', string> = {
  'switch-branch': 'changing branches',
  discard: 'discarding your changes',
};

function buildInFlightMessage(op: 'switch-branch' | 'discard'): string {
  return `This project is building right now. Wait for it to finish, or press Stop, before ${IN_FLIGHT_VERB[op]}.`;
}

/** The longest name a repository is derived from. */
const MAX_PROJECT_NAME_LENGTH = 120;

/** Which account a FIRST save goes to. A linked project says so itself. */
function parseProviderId(raw: string | undefined): GitProviderId {
  return raw === 'gitlab' ? 'gitlab' : 'github';
}

const refuseRequest = (message: string, status: number) => json({ error: true, message }, { status });

/** A provider failure becomes an HTTP shape the client can act on — `reconnect` drives the re-auth UI. */
function providerErrorResponse(error: GitProviderError) {
  const status =
    error.kind === 'auth' ? 401 : error.kind === 'not-found' ? 404 : error.kind === 'forbidden' ? 403 : 409;

  return json(
    {
      error: true,
      message: error.message,
      kind: error.kind,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      reconnect: error.kind === 'auth',
    },
    { status },
  );
}

/**
 * The files to push, or a refusal.
 *
 * A push with no files is refused rather than treated as "push an empty project": `fastForwardPush`
 * would faithfully commit the deletion of everything in the repo. Under §4.5.4b that repo is the only
 * permanent copy, so a malformed request must never be able to empty it.
 */
function requireFiles(files: SerializedFileMap | undefined) {
  if (!files || typeof files !== 'object' || Object.keys(files).length === 0) {
    return json({ error: true, message: 'There is nothing to save yet — make a change first.' }, { status: 400 });
  }

  return null;
}

/**
 * Where the project's repository is right now (§4.13).
 *
 *   → { linked, provider?, repo?, branch?, lastSyncedCommitSha?, remoteHead?, configuredProviders }
 *
 * The browser asks this when it opens a project, and feeds the answer to `selectMountSource` along with
 * its own local state. That function decides what to mount; this only reports facts.
 *
 * 🔴 **`remoteHead` is absent when we could not ask, and that is not the same as `null`.**
 * `null` means the branch genuinely has no commits. Absent means offline, or a lapsed token, or the
 * provider is down — and `selectMountSource` treats the two very differently, because collapsing them
 * would let a reload on a flaky connection read the repo as empty, decide the browser is
 * authoritative, and offer to push over a repo it never managed to read. So a provider failure here
 * is swallowed DELIBERATELY (the one place in this file that swallows anything) and reported as "we
 * do not know" rather than as an error: opening a project must work on a train.
 */
export async function loader({ request, params, context }: LoaderFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    const project = await requireOwnedProject(user, params.projectId!, context);

    if (!GIT_SYNC_ENABLED) {
      return json({ linked: false });
    }

    const sentLink = readQueryLink(request.url);

    if (!sentLink.ok) {
      return refuseRequest(sentLink.message, 400);
    }

    const { link } = sentLink;

    /*
     * Which providers this deployment can save to (§4.5.4b). The client needs this BEFORE the first
     * save: an unlinked project with more than one configured provider must let the user choose where
     * it lives, rather than silently defaulting to one of them.
     */
    const providers = configuredProviders(context);

    if (!link) {
      return json({ linked: false, configuredProviders: providers });
    }

    const base = {
      linked: true,
      provider: link.provider,
      repo: link.repository,
      branch: link.branch,
      lastSyncedCommitSha: link.lastSyncedCommit,
      configuredProviders: providers,
    };

    try {
      const provider = await resolveProvider(context, user.id, link.provider);
      const remoteHead = await provider.getBranchHead(parseRepo(link.repository, link.branch));

      return json({ ...base, remoteHead });
    } catch (error) {
      // No `remoteHead` key at all — "unknown", never a guess. See the header.
      logger.warn(`Could not read the repo head for project ${project.id}: ${(error as Error).message}`);

      return json({ ...base, unreachable: true });
    }
  } catch (error) {
    return errorResponse(error);
  }
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    const project = await requireOwnedProject(user, params.projectId!, context);
    const body = await request.json<Body>();
    const sentLink = readRequestLink(body.link);

    if (!sentLink.ok) {
      return refuseRequest(sentLink.message, 400);
    }

    const { link } = sentLink;

    /*
     * CLONE (§4.13) — import an existing repository's tree into this project.
     *
     * It lives HERE, as an op on the project's git route, rather than on a route of its own, and that
     * is a security property rather than tidiness: by the time a clone runs the project already exists
     * (`openImportWorkspace` registers it before any fetch; an import is never charged for it), so
     * BOTH walls apply — verified user AND owned project — instead of the single `requireVerifiedUser`
     * a standalone route would have carried. It also inherits this file's `providerErrorResponse`
     * mapper, without which a `GitProviderError` reaching `errorResponse` would flatten to a generic
     * 500 and the client would lose the `reconnect` signal that drives the connect prompt.
     *
     * Handled BEFORE the linked-repo check below: an import is precisely what a project with no repo
     * does, and the repo being cloned is deliberately NOT the project's own link (there is not one yet
     * — T9 writes it afterwards, as a complete tuple).
     */
    if (body.op === 'clone') {
      if (!body.repo) {
        return json({ error: true, message: 'Enter a repository to import.' }, { status: 400 });
      }

      // An import is free, but like every way of bringing in a project it needs a balance above zero.
      const denied = await denyWithoutPositiveBalance({ userId: user.id, context });

      if (denied) {
        return denied;
      }

      /*
       * PER-USER (§5, §10 item 20) — not the inherited per-IP limiter, which a single account holder
       * resets by changing network. Counted BEFORE the fetch, so a refused call costs no egress.
       */
      await enforceUserRateLimit({ userId: user.id, bucket: 'git-clone', rule: CLONE_RATE_LIMIT });

      const target = parseCloneTarget(body.repo, {
        gitlabHost: getOAuthConfig(context, 'gitlab')?.host,
        provider: body.provider,
      });

      if (body.branch) {
        target.branch = body.branch;
      }

      try {
        const cloned = await cloneRepository({ context, userId: user.id, target });
        return json({ ok: true, ...cloned });
      } catch (error) {
        if (error instanceof GitProviderError) {
          return providerErrorResponse(error);
        }

        throw error;
      }
    }

    // Everything below keeps a project in a repository. Only the import above is always allowed.
    if (!GIT_SYNC_ENABLED) {
      return refuseRequest(GIT_SYNC_DISABLED_REASON, 403);
    }

    /*
     * Make an address the user chose, or a repository we just imported, this project's link. Nothing is
     * stored: the checked link goes back and the browser keeps it in the folder.
     *
     * `head` is the commit the caller already holds. An import read the tree at a known commit and must say
     * so: without it the next open compares the repository with nothing and reports two versions of a
     * project nobody has changed. A link the user typed has none, because nothing was read yet.
     */
    if (body.op === 'link') {
      const made = readRequestLink({
        provider: body.provider,
        repository: body.repo,
        branch: body.branch,
        lastSyncedCommit: body.head,
      });

      if (!made.ok) {
        return refuseRequest(made.message, 400);
      }

      if (!made.link) {
        return refuseRequest('Linking needs a provider, a repository (owner/name) and a branch.', 400);
      }

      return json({ ok: true, link: made.link });
    }

    /*
     * SAVE (§4.5.4b) — the one click that makes a browser-only project permanent.
     *
     * It is its own op rather than "link, then push" because the two must not be separable: a link without a
     * successful push points at an empty repository. So the link is returned only after the bytes land, and
     * a failed Save leaves the project honestly UNLINKED.
     *
     * Handled BEFORE the linked-repo check below, because Save is precisely what a project with no repo
     * does. An already-linked project that presses Save just pushes.
     */
    if (body.op === 'save') {
      const refusal = requireFiles(body.files);

      if (refusal) {
        return refusal;
      }

      return await save({ userId: user.id, link, body, context });
    }

    // Handled here for the reason `save` is: a first save has no link yet.
    if (body.op === 'push-start' || body.op === 'push-files' || body.op === 'push-commit') {
      return await pushInSteps({ userId: user.id, link, body, context });
    }

    /*
     * ⚠️ DISCARD GETS ITS OWN UNLINKED REFUSAL, ahead of the shared gate below.
     *
     * The generic sentence ("not linked to a repository yet") is correct and useless here: Discard is
     * the one operation in the product whose entire purpose is destruction, and a user who pressed it
     * needs to know that nothing happened AND why. Falling through to the shared gate would tell them
     * the button is unavailable without telling them what would make it work — and the far worse
     * reading, that Discard on an unlinked project might mean "delete everything", is exactly the one
     * this sentence forecloses. There is nothing to reset TO.
     */
    if (body.op === 'discard' && !link) {
      return json(
        {
          error: true,
          message:
            'This project is not linked to a repository, so there is no saved version to restore. Link it to GitHub first — nothing has been changed.',
          link: true,
        },
        { status: 409 },
      );
    }

    if (!link) {
      return refuseRequest('This project is not linked to a repository yet.', 409);
    }

    let provider: GitProvider;

    try {
      // Throws a typed `auth` error when the user has not connected, or their token lapsed.
      provider = await resolveProvider(context, user.id, link.provider);
    } catch (error) {
      if (error instanceof GitProviderError) {
        return providerErrorResponse(error);
      }

      throw error;
    }

    const ref = parseRepo(link.repository, link.branch);

    try {
      if (body.op === 'push') {
        const refusal = requireFiles(body.files);

        if (refusal) {
          return refusal;
        }

        const result = await provider.fastForwardPush({
          ref,
          files: body.files!,
          lastSyncedCommitSha: link.lastSyncedCommit,
          summary: body.summary,
        });

        if (!result.ok) {
          // Remote moved. Hand the client the two-button choice — never merge (§4.13).
          return json({ ok: false, divergence: true, remoteHead: result.divergence.remoteHead }, { status: 409 });
        }

        return json({
          ok: true,
          commitSha: result.commitSha,
          link: { ...link, lastSyncedCommit: result.commitSha } satisfies LocalGitLink,
        });
      }

      if (body.op === 'pull') {
        return await pull({ provider, link, context });
      }

      /*
       * The three READ ops (§4.13a). All three sit after the linked-repo gate above, so `ref` is the
       * project's own repository, read with the signed-in user's own access.
       */
      if (body.op === 'branches') {
        return json({ ok: true, branches: await provider.listBranches(ref) });
      }

      if (body.op === 'commits') {
        /*
         * ⚠️ BOUNDED SERVER-SIDE, never by the browser's number. `limit` arrives in a request body,
         * and an unbounded history read on a large repository is an availability problem for everyone
         * sharing the process — the `assertFetchedTreeUsable` lesson applied to a paged endpoint.
         * A missing, zero or absurd value clamps rather than refusing: a bad page size should show a
         * page of history, not an error card.
         */
        const limit = clampHistoryLimit(body.limit);
        const branch = typeof body.branch === 'string' && body.branch ? body.branch : ref.branch;

        return json({
          ok: true,
          ...(await provider.listCommits(
            { ...ref, branch },
            { limit, cursor: typeof body.cursor === 'string' ? body.cursor : undefined },
          )),
        });
      }

      if (body.op === 'tree') {
        /*
         * 🔴 READS A BRANCH AND MOVES NOTHING. This is the Review-changes read, and the difference
         * between it and `pull` is one line that is deliberately absent: `lastSyncedCommitSha` is the
         * commit this project has AGREED with, and looking at a branch is not agreeing with it. See
         * `readBranchTree`.
         *
         * Rate-limited BEFORE the outbound call, like the clone op — a whole-repository read is the
         * expensive shape whatever door it arrives through.
         */
        await enforceUserRateLimit({
          userId: user.id,
          bucket: 'git-tree-read',
          rule: TREE_READ_RATE_LIMIT,
          subject: 'branch reads',
        });

        const branch = typeof body.branch === 'string' && body.branch ? body.branch : ref.branch;
        const read = await readBranchTree({ provider, ref: { ...ref, branch }, context, operation: 'review' });

        if (!read) {
          return json({ error: true, message: `The branch ${branch} has no commits to compare.` }, { status: 409 });
        }

        return json({ ok: true, files: read.files, head: read.head, branch });
      }

      if (body.op === 'create-branch') {
        const name = typeof body.name === 'string' ? body.name : '';
        const valid = validateBranchName(name);

        if (!valid.ok) {
          return json({ error: true, message: valid.reason }, { status: 400 });
        }

        /* A WRITE into the user's own account — bounded before any outbound call, like the clone op. */
        await enforceUserRateLimit({
          userId: user.id,
          bucket: 'git-branch-write',
          rule: BRANCH_WRITE_RATE_LIMIT,
          subject: 'branch operations',
        });

        /*
         * You branch off what you are LOOKING AT. `decideBranchCreateBase` prefers the commit this
         * project agreed with and falls back to the live head of the branch it is on — never the
         * repository default, which would silently discard the branch point the user can see.
         */
        /*
         * ⚠️ `getBranchHead` is read EVEN WHEN the synced sha will win, and that extra call is
         * deliberate. The obvious saving — `link.lastSyncedCommit ? undefined : await …` —
         * moves the precedence rule OUT of the pure function and into the call site, so "which sha
         * wins" would be decided in two places that agree today. That is the shape this codebase
         * keeps rediscovering, and a create is a rare interactive action already bounded by its own
         * rate limit; one ref read is the cheaper half of that trade.
         */
        const base = decideBranchCreateBase({
          lastSyncedCommitSha: link.lastSyncedCommit,
          liveHead: await provider.getBranchHead(ref),
        });

        if (!base.ok) {
          return json({ error: true, message: base.reason }, { status: 409 });
        }

        let created: { head: string };

        try {
          created = await provider.createBranch(ref, name, base.fromSha);
        } catch (error) {
          if (error instanceof GitProviderError && error.kind === 'name-taken') {
            /*
             * The typed name is echoed back so the dialog can put it in the field for editing. It
             * NEVER suffixes to `-2` and never adopts: `ensureRepo`'s rule, for the same reason —
             * a name the user did not choose is a surprise, and adopting somebody else's branch is
             * destructive.
             */
            return json({ error: true, message: error.message, name, kind: 'name-taken' }, { status: 409 });
          }

          throw error;
        }

        /*
         * 🔴 Branch and commit move TOGETHER, to the commit we actually branched from. A new branch beside
         * the old commit would claim agreement with a commit this branch may never have had, and the next
         * push would be measured against it.
         *
         * ⚠️ NO FILE IS TOUCHED. That is the whole feature: the user's in-progress work carries onto
         * the new branch exactly as it is.
         */
        return json({
          ok: true,
          branch: name,
          head: created.head,
          link: { ...link, branch: name, lastSyncedCommit: created.head } satisfies LocalGitLink,
        });
      }

      if (body.op === 'delete-branch') {
        /*
         * 🔴 THE AUTHORITATIVE WALL for the owner's 2026-08-22 switch (`branch-delete.ts`).
         *
         * FIRST — before the name check, before the rate limit, before a single provider call. The
         * menu row is hidden, but hiding is cosmetic: this op is reachable by anyone with a session
         * and a project id, so the component-only version of this switch is not a switch at all.
         */
        const availability = branchDeleteAvailability();

        if (!availability.ok) {
          return json({ error: true, message: availability.reason }, { status: 409 });
        }

        const name = typeof body.name === 'string' ? body.name : '';

        if (!name) {
          return json({ error: true, message: 'Choose a branch to delete.' }, { status: 400 });
        }

        await enforceUserRateLimit({
          userId: user.id,
          bucket: 'git-branch-write',
          rule: BRANCH_WRITE_RATE_LIMIT,
          subject: 'branch operations',
        });

        /*
         * ⚠️ The default branch is READ from the provider, never guessed. A repository whose trunk is
         * `master` would otherwise have its real default deletable and a non-existent `main` refused.
         * `null` (we could not ask) disables the rule rather than inventing one — the provider's own
         * refusal still stands behind it.
         */
        const decision = decideBranchDelete({
          name,
          currentBranch: ref.branch,
          defaultBranch: await provider.getDefaultBranch(ref),
        });

        if (!decision.ok) {
          return json({ error: true, message: decision.reason }, { status: 409 });
        }

        /* An absent branch resolves — the intent is already satisfied. See `GitProvider.deleteBranch`. */
        await provider.deleteBranch(ref, name);

        return json({ ok: true, branch: name });
      }

      if (body.op === 'switch-branch' || body.op === 'discard') {
        /*
         * 🔴 A GENERATION OWNS THE TREE WHILE IT RUNS (§4.12). Both of these replace the whole working
         * tree, which is exactly the interleaving the one-build-at-a-time claim exists to prevent — a
         * restore landing between two file actions leaves a mix of two different ideas that the user
         * cannot see and cannot undo. `isProjectClaimed` READS the claim without taking it, because
         * this is a refusal path and a refusal with a side effect behaves differently depending on how
         * many times the button was pressed.
         */
        if (isProjectClaimed(project.id)) {
          return json({ error: true, message: buildInFlightMessage(body.op) }, { status: 409 });
        }

        await enforceUserRateLimit({
          userId: user.id,
          bucket: 'git-tree-read',
          rule: TREE_READ_RATE_LIMIT,
          subject: 'branch reads',
        });

        if (body.op === 'discard') {
          /*
           * Discard reads the project's OWN branch — `ref`, not a caller-supplied name. That is the
           * difference between it and a switch: "put this project back to where it is saved" can only
           * ever mean one branch, and accepting a name here would turn the destructive button into a
           * switch that also destroys. (The unlinked refusal is far earlier, ahead of the shared
           * linked-repo gate, because it must fire before a provider is ever resolved.)
           */
          const read = await readBranchTree({ provider, ref, context, operation: 'discard' });

          if (!read) {
            return json(
              { error: true, message: `The branch ${ref.branch} has no commits, so there is nothing to restore.` },
              { status: 409 },
            );
          }

          /*
           * 🔴 THE POINTER IS NOT MOVED. It already names this branch, and the CLIENT decides whether
           * the reset landed — the server has not seen the user's files and cannot know. See
           * `readBranchTree`: looking at a branch is not agreeing with it, and neither is offering its
           * bytes to a client that may still fail to apply them.
           */
          return json({ ok: true, files: read.files, head: read.head, branch: ref.branch });
        }

        const branch = typeof body.branch === 'string' ? body.branch : '';

        if (!branch) {
          return json({ error: true, message: 'Choose a branch to switch to.' }, { status: 400 });
        }

        const read = await readBranchTree({ provider, ref: { ...ref, branch }, context, operation: 'switch' });

        /*
         * ⚠️ A COMMIT-LESS BRANCH IS A REFUSAL, never a restore of emptiness. `planRestore` refuses an
         * empty incoming map by design ("a restore is never a wipe"), so handing the client `{}` would
         * restore nothing and report success — the switch would silently not happen.
         */
        if (!read) {
          return json(
            { error: true, message: `The branch ${branch} has no commits yet, so there is nothing to switch to.` },
            { status: 409 },
          );
        }

        /*
         * 🔴 Branch and commit together, and the head we ACTUALLY just read, never one from an earlier branch
         * list: a stale commit reports two versions of the files we are holding, and a stale branch aims
         * every later push at the branch the user just left.
         */
        return json({
          ok: true,
          files: read.files,
          head: read.head,
          branch,
          link: { ...link, branch, lastSyncedCommit: read.head } satisfies LocalGitLink,
        });
      }

      if (body.op === 'resolve') {
        if (!body.choice || !isValidDivergenceChoice(body.choice)) {
          return json({ error: true, message: 'Choose pull-overwrite or push-to-new-branch.' }, { status: 400 });
        }

        if (body.choice === 'push-to-new-branch') {
          const refusal = requireFiles(body.files);

          if (refusal) {
            return refusal;
          }

          /*
           * The date is minted HERE, not taken from the body. The old route accepted the client's
           * `isoDate` unvalidated and sliced it into a branch name, letting a caller name the branch
           * anything sliceable. It is our escape hatch; we name it.
           */
          const branch = divergenceBranchName(new Date().toISOString());

          const result = await provider.fastForwardPush({
            ref: { ...ref, branch },
            files: body.files!,

            // A brand-new branch has nothing to diverge from.
            lastSyncedCommitSha: undefined,
            summary: body.summary,
          });

          if (!result.ok) {
            return json({ error: true, message: 'That branch already exists — try again.' }, { status: 409 });
          }

          /*
           * 🔴 THE PROJECT FOLLOWS THE BRANCH IT JUST ESCAPED TO. Left on the old branch with the old commit,
           * every later push would diverge again, and the user's work would sit on a branch the project
           * does not know about.
           */
          return json({
            ok: true,
            branch,
            commitSha: result.commitSha,
            link: { ...link, branch, lastSyncedCommit: result.commitSha } satisfies LocalGitLink,
          });
        }

        // pull-overwrite: the same read a pull does. The client checkpoints before applying it.
        return await pull({ provider, link, context });
      }

      return json({ error: true, message: 'Unknown operation.' }, { status: 400 });
    } catch (error) {
      if (error instanceof GitProviderError) {
        return providerErrorResponse(error);
      }

      throw error;
    }
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Save: create the repo if needed, push, and answer with the link only once the bytes have landed.
 *
 * An already-linked project takes the push path — Save and "push my latest work" are the same verb to
 * a user, and making the button mean two different things would be the surprise, not the convenience.
 * A divergence on that path returns the two-button choice exactly as a manual push does (§4.13).
 */
async function save(input: { userId: string; link: LocalGitLink | undefined; body: Body; context: unknown }) {
  const { userId, link, body, context } = input;

  try {
    const provider = await resolveProvider(context, userId, link?.provider ?? parseProviderId(body.provider));

    // Already saved once: this is a push to the repo they already have.
    if (link) {
      const result = await provider.fastForwardPush({
        ref: parseRepo(link.repository, link.branch),
        files: body.files!,
        lastSyncedCommitSha: link.lastSyncedCommit,
        summary: body.summary,
      });

      if (!result.ok) {
        return json({ ok: false, divergence: true, remoteHead: result.divergence.remoteHead }, { status: 409 });
      }

      return json({
        ok: true,
        provider: link.provider,
        repo: link.repository,
        branch: link.branch,
        commitSha: result.commitSha,
        link: { ...link, lastSyncedCommit: result.commitSha } satisfies LocalGitLink,
      });
    }

    const projectName = typeof body.projectName === 'string' ? body.projectName.slice(0, MAX_PROJECT_NAME_LENGTH) : '';
    const saved = await saveToNewRepo({ provider, projectName, files: body.files!, summary: body.summary });

    return json({
      ok: true,
      created: saved.created,
      provider: saved.provider,
      repo: saved.repo,
      branch: saved.branch,
      commitSha: saved.commitSha,
      link: {
        provider: saved.provider,
        repository: saved.repo,
        branch: saved.branch,
        lastSyncedCommit: saved.commitSha,
      } satisfies LocalGitLink,
    });
  } catch (error) {
    if (error instanceof GitProviderError) {
      return providerErrorResponse(error);
    }

    throw error;
  }
}

/** One step of a staged push. The link is answered only by the last one, once the commit is on the branch. */
async function pushInSteps(input: { userId: string; link: LocalGitLink | undefined; body: Body; context: unknown }) {
  const { userId, link, body, context } = input;
  const sentTarget = readRequestLink(body.target);

  if (!sentTarget.ok) {
    return refuseRequest(sentTarget.message, 400);
  }

  const sentFiles: unknown = body.files;

  try {
    if (body.op === 'push-start') {
      const provider = await resolveProvider(context, userId, link?.provider ?? parseProviderId(body.provider));
      const start = await startPush({
        provider,
        link,
        target: sentTarget.link,
        projectName: typeof body.projectName === 'string' ? body.projectName.slice(0, MAX_PROJECT_NAME_LENGTH) : '',
        isNewBranch: body.newBranch === true,
      });

      if (start.kind === 'diverged') {
        return json({ ok: false, divergence: true, remoteHead: start.remoteHead }, { status: 409 });
      }

      if (start.kind === 'whole') {
        return json({ ok: true, staged: false });
      }

      if (start.kind === 'created') {
        return json({ ok: true, staged: true, created: true, target: start.target });
      }

      const { target, baseCommit, stored } = start;

      return json({ ok: true, staged: true, target, baseCommit, stored });
    }

    const { link: target } = sentTarget;

    if (!target) {
      return refuseRequest('This push does not say which repository it is for.', 400);
    }

    const provider = await resolveProvider(context, userId, target.provider);

    if (body.op === 'push-files') {
      return json({ ok: true, ...(await storePushedFiles(provider, target, sentFiles)) });
    }

    const result = await commitPush({
      provider,
      target,
      baseCommit: body.baseCommit,
      files: sentFiles,
      summary: body.summary,
    });

    if (result.kind === 'diverged') {
      return json({ ok: false, divergence: true, remoteHead: result.remoteHead }, { status: 409 });
    }

    return json({
      ok: true,
      provider: target.provider,
      repo: target.repository,
      branch: target.branch,
      commitSha: result.commitSha,
      link: { ...target, lastSyncedCommit: result.commitSha } satisfies LocalGitLink,
    });
  } catch (error) {
    if (error instanceof GitProviderError) {
      return providerErrorResponse(error);
    }

    throw error;
  }
}

/**
 * Read the linked branch and hand the files back, with the link moved to the commit that was read.
 *
 * The CLIENT checkpoints its current state before applying them (§4.12): it is the only party that holds
 * the state being replaced. Only a pull and a switch move the commit. A door that merely LOOKS at a branch
 * (Review changes, Discard) answers without a link, or the next push would fast-forward over work in the
 * repository that the user has not seen.
 *
 * 🔴 Every read goes through `readBranchTree`, which refuses an oversize tree and Git-LFS pointers.
 */
async function pull(input: { provider: GitProvider; link: LocalGitLink; context: unknown }) {
  const { provider, link, context } = input;
  const pulled = await readBranchTree({
    provider,
    ref: parseRepo(link.repository, link.branch),
    context,
    operation: 'sync',
  });

  if (!pulled) {
    return refuseRequest('The linked branch has no commits to pull.', 409);
  }

  return json({
    ok: true,
    files: pulled.files,
    head: pulled.head,
    link: { ...link, lastSyncedCommit: pulled.head } satisfies LocalGitLink,
  });
}
