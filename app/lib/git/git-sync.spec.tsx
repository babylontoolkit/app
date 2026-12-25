/**
 * @vitest-environment jsdom
 *
 * Saving to GitHub or GitLab is switched off, and importing from them is not (SPEC §4.13).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GIT_SYNC_DISABLED_REASON, GIT_SYNC_ENABLED } from './git-sync';

const server = vi.hoisted(() => ({ cloneRepository: vi.fn(), resolveProvider: vi.fn() }));

vi.mock('~/lib/.server/supabase/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireVerifiedUser: async () => ({ id: 'user-1', email: 'a@example.com', emailVerified: true }),
}));
vi.mock('~/lib/.server/projects/ownership', () => ({ requireOwnedProject: async () => ({ id: 'p1' }) }));
vi.mock('~/lib/.server/billing/project-account', () => ({ denyWithoutPositiveBalance: async () => null }));
vi.mock('~/lib/.server/git/resolve', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveProvider: server.resolveProvider,
}));
vi.mock('~/lib/.server/git/clone', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cloneRepository: server.cloneRepository,
}));
vi.mock('~/components/persistence/SaveDivergenceDialog.client', () => ({
  SaveDivergenceDialog: () => <div>two versions</div>,
}));
vi.mock('~/components/persistence/UnappliedTurnDialog.client', () => ({
  UnappliedTurnDialog: () => <div>unapplied turn</div>,
}));

const LINK = { provider: 'github', repository: 'octocat/my-game', branch: 'main' };
const ROUTE = 'app/routes/api.projects.$projectId.github.ts';

async function post(body: Record<string, unknown>): Promise<Response> {
  const { action } = await import('~/routes/api.projects.$projectId.github');

  return (await action({
    request: new Request('https://app.example.com/api/projects/p1/github', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link: LINK, files: { 'a.ts': { type: 'file', content: 'x', isBinary: false } }, ...body }),
    }),
    params: { projectId: 'p1' },
    context: {},
  } as never)) as Response;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('is off', () => {
  expect(GIT_SYNC_ENABLED).toBe(false);
});

describe('the server', () => {
  it('refuses every operation except the import, without contacting a provider', async () => {
    const source = await fs.readFile(path.join(process.cwd(), ROUTE), 'utf8');

    // From the route's own list, so an operation added later is covered too.
    const union = source.slice(source.indexOf('  op:'), source.indexOf(';', source.indexOf('  op:')));
    const ops = [...union.matchAll(/'([a-z-]+)'/g)].map(([, op]) => op).filter((op) => op !== 'clone');

    expect(ops).toContain('push-commit');
    expect(ops.length).toBeGreaterThan(10);

    for (const op of ops) {
      const response = await post({ op, repo: 'octocat/my-game', branch: 'main', provider: 'github', name: 'x' });

      expect(response.status, op).toBe(403);
      expect(await response.json(), op).toMatchObject({ message: GIT_SYNC_DISABLED_REASON });
    }

    expect(server.resolveProvider).not.toHaveBeenCalled();
  });

  it('still imports a repository', async () => {
    server.cloneRepository.mockResolvedValue({ files: {}, repo: 'octocat/my-game' });

    const response = await post({ op: 'clone', repo: 'octocat/my-game', link: undefined });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, repo: 'octocat/my-game' });
  });

  it('calls a linked project unlinked, without asking the repository', async () => {
    const { loader } = await import('~/routes/api.projects.$projectId.github');
    const response = (await loader({
      request: new Request(`https://app.example.com/api/projects/p1/github?${new URLSearchParams(LINK)}`),
      params: { projectId: 'p1' },
      context: {},
    } as never)) as Response;

    expect(await response.json()).toEqual({ linked: false });
    expect(server.resolveProvider).not.toHaveBeenCalled();
  });
});

describe('the app', () => {
  it('sends nothing about a repository when a project is opened', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const { getRepoStatus } = await import('~/lib/persistence/projects');

    expect(await getRepoStatus('p1')).toEqual({ linked: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never asks which of two versions to keep', async () => {
    const { SavingSurface } = await import('~/components/persistence/SavingSurface.client');
    const { container } = render(<SavingSurface />);

    expect(container.textContent).toContain('unapplied turn');
    expect(container.textContent).not.toContain('two versions');
  });

  /** These need a whole running project to draw, so the switch is read in their source. */
  it.each([
    [
      'app/components/header/HeaderActionButtons.client.tsx',
      /\{GIT_SYNC_ENABLED && <GitStatusChip \/>\}/,
      /<GitStatusChip/g,
    ],
    [
      'app/components/deploy/DeployButton.tsx',
      /\{GIT_SYNC_ENABLED && \(\s*<>[\s\S]*Deploy to GitHub[\s\S]*Deploy to GitLab[\s\S]*?<\/>/,
      /Deploy to GitHub</g,
    ],
    [
      'app/components/projects/ProjectCard.tsx',
      /\{GIT_SYNC_ENABLED && data\.gitLink && <RepositoryBadge/,
      /<RepositoryBadge/g,
    ],
  ])('hides its controls in %s', async (file, guarded, control) => {
    const source = await fs.readFile(path.join(process.cwd(), file), 'utf8');

    expect(source).toMatch(guarded);
    expect(source.match(control)).toHaveLength(1);
  });
});
