/**
 * One rule for every game platform (SPEC §4.4, owner 2026-12-22): its starter is available once an admin's
 * Promote or `pnpm templates:load` has stored it, and nothing downloads by itself.
 *
 * Each case runs for every row of the platform table, so a platform cannot quietly get its own behaviour again.
 * GitHub is a `fetch` that fails the test when it is touched.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsLedger, setLedger } from '~/lib/.server/billing/ledger';
import { FsProjectStore, setProjectStore } from '~/lib/.server/projects/store';
import { FsObjectStore, setObjectStore } from '~/lib/.server/storage';
import { IMPORT_ORIGIN, IMPORT_TEMPLATE_ID } from '~/lib/registry/import-origin';
import { GAME_PLATFORMS } from '~/lib/registry/platforms';
import type { TemplateFile } from '~/types/template';
import { saveLastKnownGood } from './last-known-good';
import { saveSnapshot, writePin } from './pin';
import { listPlatformAvailability } from './registry';

const USER = { id: 'user-1', email: 'a@example.com', emailVerified: true } as const;
const SHA = 'a'.repeat(40);
const FILES: TemplateFile[] = [{ name: 'package.json', path: 'package.json', content: '{}' }];

vi.mock('~/lib/.server/supabase/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireVerifiedUser: async () => USER,
  requireUser: async () => USER,
}));

// The bridge gate is its own feature; here every platform is allowed past it, so only the starter decides.
vi.mock('~/lib/.server/bridge/creation-gate', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bridgePlatformRefusal: async () => null,
}));

let folder: string;
let objects: FsObjectStore;
let projects: FsProjectStore;
let ledger: FsLedger;
const network = vi.fn(async () => {
  throw new Error('GitHub must not be contacted');
});

/** Store a starter the way Promote does: a snapshot and the pin that names it. */
async function promote(repo: string): Promise<void> {
  await saveSnapshot(objects, repo, SHA, FILES);
  await writePin(objects, { repo, sha: SHA, ref: 'main', pinnedAt: '', pinnedBy: 'promote', fileCount: 1 });
}

/** `POST /api/projects` for a new project on a platform. */
async function createProject(platform: string, body: Record<string, unknown> = {}): Promise<Response> {
  const { action } = await import('~/routes/api.projects');
  const request = new Request('https://app.example.com/api/projects', {
    method: 'POST',
    body: JSON.stringify({ templateId: 'blank-canvas', platform, ...body }),
  });

  return action({ request, params: {}, context: {} } as never);
}

/** `GET /api/github-template` for a project that was created on a platform. */
async function fetchStarter(platform: (typeof GAME_PLATFORMS)[number], query = ''): Promise<Response> {
  const project = await projects.create({ userId: USER.id, templateId: 'blank-canvas', platform: platform.id });
  const { loader } = await import('~/routes/api.github-template');
  const url = `https://app.example.com/api/github-template?repo=${platform.starter_repo}&projectId=${project.id}${query}`;

  return loader({ request: new Request(url), context: {} });
}

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'starter-availability-'));
  objects = new FsObjectStore(path.join(folder, 'objects'));
  projects = new FsProjectStore(path.join(folder, 'projects'));
  ledger = new FsLedger(path.join(folder, 'ledger'));
  setObjectStore(objects);
  setProjectStore(projects);
  setLedger(ledger);
  await ledger.append({ userId: USER.id, delta: 1000, reason: 'grant' });

  vi.stubEnv('TEMPLATE_PINNING_ENABLED', '');
  vi.stubEnv('BILLING_ENFORCED', 'true');
  vi.stubEnv('PROJECT_CREATE_CREDITS', '100');
  vi.stubGlobal('fetch', network);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  network.mockClear();
});

afterEach(async () => {
  setObjectStore(undefined);
  setProjectStore(undefined);
  setLedger(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await fs.rm(folder, { recursive: true, force: true });
});

describe('with nothing stored', () => {
  it('reports every platform unavailable, the default included', async () => {
    const platforms = await listPlatformAvailability(objects);

    expect(platforms.map((platform) => platform.available)).toEqual(GAME_PLATFORMS.map(() => false));
  });

  it.each(GAME_PLATFORMS)('$id: refuses the create before any charge, naming both ways to load it', async ({ id }) => {
    const response = await createProject(id);
    const body = (await response.json()) as { message: string };

    expect(response.status).toBe(409);
    expect(body.message).toContain('Promote');
    expect(body.message).toContain(`pnpm templates:load ${id}`);
    expect(await projects.listByUser(USER.id)).toEqual([]);
    expect(await ledger.list(USER.id, 10)).toHaveLength(1);
  });

  it.each(GAME_PLATFORMS)('$id: the template route answers 503 and never contacts GitHub', async (platform) => {
    expect((await fetchStarter(platform)).status).toBe(503);
    expect((await fetchStarter(platform, '&fallback=1')).status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });

  it('still lets an import through, which brings its own files', async () => {
    const response = await createProject('babylonjs', { templateId: IMPORT_TEMPLATE_ID, origin: IMPORT_ORIGIN });

    expect(response.status).toBe(201);
  });
});

describe('once stored', () => {
  it.each(GAME_PLATFORMS)('$id: Promote makes only that platform available, and serves it', async (platform) => {
    await promote(platform.starter_repo);

    const available = (await listPlatformAvailability(objects)).filter((row) => row.available);
    expect(available.map((row) => row.id)).toEqual([platform.id]);

    expect((await createProject(platform.id)).status).toBe(201);

    const response = await fetchStarter(platform);
    expect(response.headers.get('X-Template-Source')).toBe('pinned');
    expect(await response.json()).toEqual(FILES);
    expect(network).not.toHaveBeenCalled();
  });

  it('serves the older good copy when a pinned snapshot is gone', async () => {
    const [platform] = GAME_PLATFORMS;
    await saveLastKnownGood(objects, platform.starter_repo, FILES);
    await writePin(objects, {
      repo: platform.starter_repo,
      sha: SHA,
      ref: 'main',
      pinnedAt: '',
      pinnedBy: 'promote',
      fileCount: 1,
    });

    const response = await fetchStarter(platform);

    expect(response.headers.get('X-Template-Source')).toBe('last-known-good');
    expect(network).not.toHaveBeenCalled();
  });

  it('serves the pinned bytes to a fallback request that has no older copy', async () => {
    const [platform] = GAME_PLATFORMS;
    await promote(platform.starter_repo);

    const response = await fetchStarter(platform, '&fallback=1');

    expect(response.headers.get('X-Template-Source')).toBe('pinned');
    expect(network).not.toHaveBeenCalled();
  });
});
