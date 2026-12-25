/**
 * A push, file by file: the browser's own code, through the real route, into a GitHub that stores what it gets.
 *
 * Only the ends are replaced: who the user is, their connection, and the project's folder. So a field the
 * browser sends and the route does not read fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import type { LocalProjectData } from '~/lib/local-project/project-format';
import { createFakeGitHub } from '~/lib/.server/git/fake-servers';
import { GitHubProvider } from '~/lib/.server/git/github';
import { GitProviderError, type GitProvider } from '~/lib/.server/git/provider';
import { resolveDivergence, saveProjectToRepo } from './projects';
import { planRequests, pushInSteps } from './staged-push';

const state = vi.hoisted(() => ({
  facts: {} as Partial<LocalProjectData>,
  provider: undefined as unknown,
  projectId: 'prj_1',
}));

/* Saving to a repository is off (`git-sync.ts`). Its rules stay tested, for the day it is switched back on. */
vi.mock('~/lib/git/git-sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/git/git-sync')>()),
  GIT_SYNC_ENABLED: true,
}));

vi.mock('~/lib/local-project', () => ({
  readProjectFacts: async () => state.facts,
  saveProjectFacts: async (_projectId: string, patch: Partial<LocalProjectData>) => {
    state.facts = { ...state.facts, ...patch };
    return state.facts;
  },
}));
vi.mock('~/lib/.server/supabase/auth', () => ({ requireVerifiedUser: async () => ({ id: 'user-1' }) }));
vi.mock('~/lib/.server/projects/ownership', () => ({ requireOwnedProject: async () => ({ id: state.projectId }) }));
vi.mock('~/lib/.server/git/resolve', () => ({ resolveProvider: async () => state.provider }));

const text = (content: string) => ({ type: 'file' as const, content, isBinary: false });
const binary = (...bytes: number[]) => ({
  type: 'file' as const,
  content: Buffer.from(bytes).toString('base64'),
  isBinary: true,
});

let github: ReturnType<typeof createFakeGitHub>;
let bodies: Array<Record<string, any>>;
let projectCount = 0;
let repository: string;

beforeEach(() => {
  github = createFakeGitHub();
  state.provider = new GitHubProvider('token', github.octokit);

  // A push remembers its project and repository between attempts, so each test has its own.
  state.projectId = `prj_${++projectCount}`;
  state.facts = { name: `Kart ${projectCount}` };
  repository = `testuser/linked-${projectCount}`;
  bodies = [];

  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));

    const { action } = await import('~/routes/api.projects.$projectId.github');

    return action({
      request: new Request(`https://app.example.com${url}`, init),
      params: { projectId: state.projectId },
      context: {},
    } as never);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const GAME: SerializedFileMap = {
  '/home/project/src': { type: 'folder' },
  '/home/project/src/game.ts': text('export const speed = 10;\n'),
  '/home/project/src/name.ts': text("export const name = 'Kärt 🏁';\n"),
  '/home/project/public/.gitkeep': text(''),
  '/home/project/public/logo.png': binary(0x89, 0x50, 0x00, 0xff),
  '/home/project/.env': text('SECRET=1'),
};

/** What the branch holds, as bytes. */
function branchFiles(branch = 'main') {
  const { store } = github;
  const commit = store.commits.get(store.branches.get(branch)!)!;

  return Object.fromEntries(
    [...store.trees.get(commit.treeSha)!].map(([path, sha]) => [path, Buffer.from(store.blobs.get(sha)!, 'base64')]),
  );
}

const save = (files = GAME) => saveProjectToRepo(state.projectId, { files });
const sentFiles = () => bodies.filter((body) => body.op === 'push-files').map((body) => body.files);

function linkTo(branch = 'main') {
  github.store.repos.add(repository);

  const head = github.store.seedBranch(branch, { 'src/game.ts': { content: 'export const speed = 10;\n' } });
  state.facts.gitLink = { provider: 'github', repository, branch, lastSyncedCommit: head };

  return head;
}

describe('a first save', () => {
  it('stores every file exactly and links the project to the commit', async () => {
    const outcome = await save();

    expect(outcome).toMatchObject({ ok: true, created: true, branch: 'main' });
    expect(state.facts.gitLink).toEqual({
      provider: 'github',
      repository: outcome.repo,
      branch: 'main',
      lastSyncedCommit: github.store.branches.get('main'),
    });

    const files = branchFiles();
    expect(Object.keys(files).sort()).toEqual(['public/.gitkeep', 'public/logo.png', 'src/game.ts', 'src/name.ts']);
    expect([...files['public/logo.png']]).toEqual([0x89, 0x50, 0x00, 0xff]);
    expect(files['src/name.ts'].toString('utf-8')).toBe("export const name = 'Kärt 🏁';\n");
    expect(files['public/.gitkeep'].byteLength).toBe(0);
  });

  it('sends a binary file on its own, small text files together, and no secret', async () => {
    await save();

    const paths = sentFiles().map((files) => files.map((file: { path: string }) => file.path));

    expect(paths).toContainEqual(['public/logo.png']);
    expect(paths).toContainEqual(['src/game.ts', 'src/name.ts']);
    expect(JSON.stringify(bodies)).not.toContain('SECRET');
  });

  it('does not create a second repository when the first cannot be read yet', async () => {
    github.failWith({ match: '/git/ref/', status: 500, times: 1 });

    expect(await save()).toMatchObject({ ok: false, retryable: true });
    expect(await save()).toMatchObject({ ok: true, created: true });
    expect(github.store.repos.size).toBe(1);
  });

  it('goes on in the same repository after a failure, without sending a file twice', async () => {
    vi.spyOn(github.octokit.git, 'createCommit').mockRejectedValueOnce({ status: 500 });

    expect(await save()).toMatchObject({ ok: false, retryable: true });
    expect(state.facts.gitLink, 'nothing is linked before the commit').toBeUndefined();

    bodies.length = 0;

    expect(await save()).toMatchObject({ ok: true });
    expect(github.store.repos.size).toBe(1);
    expect(sentFiles()).toEqual([]);
  });

  it('refuses a file over 100 MB before it creates a repository', async () => {
    const huge = { type: 'file' as const, content: 'A'.repeat(140 * 1024 * 1024), isBinary: true };
    const outcome = await save({ ...GAME, '/home/project/source/huge.npy': huge });

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('source/huge.npy is 105 MB');
    expect(bodies).toEqual([]);
  });
});

describe('a later push', () => {
  it('sends only what the repository does not have, and removes what the project dropped', async () => {
    linkTo();

    expect(
      await save({
        '/home/project/src/game.ts': text('export const speed = 10;\n'),
        '/home/project/src/new.ts': text('new'),
      }),
    ).toMatchObject({ ok: true });

    expect(sentFiles()).toEqual([[{ path: 'src/new.ts', content: 'new', encoding: 'utf-8' }]]);
    expect(Object.keys(branchFiles()).sort()).toEqual(['src/game.ts', 'src/new.ts']);
  });

  it('stops before sending anything when the repository moved', async () => {
    linkTo();
    github.store.seedBranch('main', { 'other.ts': { content: 'theirs' } });

    expect(await save()).toMatchObject({ ok: false, divergence: true });
    expect(sentFiles()).toEqual([]);
  });

  it('does not commit when the repository moves while the files are sent', async () => {
    linkTo();

    const provider = state.provider as GitHubProvider;
    const { storeFiles } = provider.stagedPush;
    let theirs = '';

    provider.stagedPush.storeFiles = async (...args) => {
      theirs = github.store.seedBranch('main', { 'other.ts': { content: 'theirs' } });
      return storeFiles(...args);
    };

    expect(await save()).toMatchObject({ ok: false, divergence: true });
    expect(github.store.branches.get('main')).toBe(theirs);
  });

  it('keeps this version on a new branch, and the project follows it', async () => {
    const head = linkTo();
    const outcome = await resolveDivergence(state.projectId, 'push-to-new-branch', { files: GAME });

    expect(outcome.branch).toMatch(/^platform\/\d{4}-\d\d-\d\d$/);
    expect(github.store.branches.get('main')).toBe(head);
    expect(state.facts.gitLink).toMatchObject({
      branch: outcome.branch,
      lastSyncedCommit: github.store.branches.get(outcome.branch!),
    });
  });
});

describe('a provider that takes one request only', () => {
  it('gets the whole project, and no repository is created by the start', async () => {
    const pushed: unknown[] = [];

    state.provider = {
      id: 'gitlab',
      ensureRepo: async () => ({ fullName: 'ana/kart', defaultBranch: 'main', created: true }),
      fastForwardPush: async (input: unknown) => {
        pushed.push(input);
        return { ok: true, commitSha: 'c'.repeat(40) };
      },
    } as Partial<GitProvider>;

    const outcome = await saveProjectToRepo(state.projectId, { files: GAME, provider: 'gitlab' });

    expect(outcome).toMatchObject({ ok: true, repo: 'ana/kart', provider: 'gitlab' });
    expect(bodies.map((body) => body.op)).toEqual(['push-start', 'save']);
    expect(pushed).toHaveLength(1);
  });

  it('says the project is too large, not that the server is away', async () => {
    state.provider = { id: 'gitlab' };

    // `JSON.stringify` throws this for a body past the string limit; building one here would take gigabytes.
    const files = {
      ...GAME,
      '/home/project/big.bin': {
        ...binary(1),
        toJSON: () => {
          throw new RangeError('Invalid string length');
        },
      },
    };

    const outcome = await saveProjectToRepo(state.projectId, { files, provider: 'gitlab' });

    expect(outcome).toMatchObject({ ok: false, retryable: false });
    expect(outcome.message).toContain('too large to send in one piece');
  });
});

describe('what the route refuses', () => {
  const step = async (body: Record<string, unknown>) => {
    const target = { provider: 'github', repository, branch: 'main' };
    const response = await fetch('/api/projects/p/github', {
      method: 'POST',
      body: JSON.stringify({ target, ...body }),
    });

    return (await response.json()) as { ok?: boolean; message?: string };
  };

  it.each(['.env', 'server/.env.production', '../outside.ts', '/home/project/src/game.ts', 'a//b.ts', ''])(
    'the path %j, stored or committed',
    async (path) => {
      linkTo();

      const head = github.store.branches.get('main');
      const [sha] = github.store.blobs.keys();

      expect((await step({ op: 'push-files', files: [{ path, content: 'x', encoding: 'utf-8' }] })).ok).toBeUndefined();
      expect((await step({ op: 'push-commit', baseCommit: head, files: [{ path, sha }] })).ok).toBeUndefined();
      expect(github.store.branches.get('main')).toBe(head);
    },
  );

  it('a commit of nothing, which would empty the repository', async () => {
    const head = linkTo();

    expect((await step({ op: 'push-commit', baseCommit: head, files: [] })).message).toMatch(/nothing to save/i);
    expect(github.store.branches.get('main')).toBe(head);
  });
});

describe('waiting for GitHub', () => {
  const run = async (
    failure: { retryAfterMs?: number; kind: 'rate-limit' | 'unavailable' | 'forbidden' },
    times: number,
  ) => {
    const waits: number[] = [];
    let left = times;
    const target = { provider: 'github' as const, repository, branch: 'main' };

    const outcome = await pushInSteps({
      projectId: state.projectId,
      files: { 'a.png': binary(1) },
      post: async (body) => {
        if (body.op === 'push-start') {
          return { ok: true, staged: true, target, baseCommit: null, stored: [] } as never;
        }

        if (body.op === 'push-files' && left-- > 0) {
          const { kind, retryable, retryAfterMs, message } = new GitProviderError({ ...failure, message: 'No.' });
          return { ok: false, kind, retryable, retryAfterMs, message } as never;
        }

        return { ok: true } as never;
      },
      sleep: async (ms) => void waits.push(ms),
    });

    return { outcome, waits };
  };

  it('waits as long as it is asked, and goes on', async () => {
    expect(await run({ kind: 'rate-limit', retryAfterMs: 7_000 }, 2)).toMatchObject({
      outcome: { ok: true },
      waits: [7_000, 7_000],
    });
  });

  it('gives up on a wait nobody would sit through, and says how long it is', async () => {
    vi.resetModules();

    const { pushInSteps: freshPush } = await import('./staged-push');
    const target = { provider: 'github' as const, repository: 'testuser/long-wait', branch: 'main' };
    const outcome = await freshPush({
      projectId: state.projectId,
      files: { 'a.png': binary(1) },
      post: async (body) =>
        (body.op === 'push-start'
          ? { ok: true, staged: true, target, stored: [] }
          : { ok: false, kind: 'rate-limit', retryable: true, retryAfterMs: 40 * 60_000 }) as never,
      sleep: async () => undefined,
    });

    expect(outcome).toMatchObject({ ok: false });
    expect(outcome!.retryable).toBeFalsy();
    expect(outcome!.message).toContain('40 minutes');
  });
});

describe('planRequests', () => {
  const file = (content: string, encoding: 'utf-8' | 'base64' = 'utf-8') => ({
    blob: { path: 'f', content, encoding },
  });

  it('keeps shared requests under about 1 MB and 100 files', () => {
    const large = Array.from({ length: 9 }, () => file('x'.repeat(200 * 1024)));
    const many = Array.from({ length: 250 }, () => file('x'));

    expect(planRequests(large).map((files) => files.length)).toEqual([5, 4]);
    expect(planRequests(many).map((files) => files.length)).toEqual([100, 100, 50]);
  });

  it('gives a binary, a large and an empty file a request each', () => {
    const files = [file('AAAA', 'base64'), file('x'.repeat(300 * 1024)), file(''), file('a'), file('b')];

    expect(planRequests(files).map((request) => request.length)).toEqual([1, 1, 1, 2]);
  });
});
