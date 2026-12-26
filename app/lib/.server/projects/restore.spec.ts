/**
 * Registering a project again when a local App Builder lost its record (SPEC §4.5.4d).
 *
 * Found with a real game: the data folder was replaced, the game's project and key were gone, and its players could
 * not sign in. The dangerous half is the refusals: with accounts, a restore would give a project to whoever holds a
 * copy of its folder.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsProjectStore, setProjectStore } from './store';
import { FsGameBackendStore, setGameBackendStore } from '~/lib/.server/game-backend/backends';
import {
  ensureGameOfProject,
  FsPlayerServicesGameStore,
  setPlayerServicesGameStore,
} from '~/lib/.server/player-services/games';
import { LOCAL_USER, type AuthUser } from '~/lib/.server/supabase/auth';

const PROJECT_ID = 'prj_20261223093649_sjf5rqm1';
const HOSTED_PROJECT_ID = '0b0f7a52-52b2-4a0e-9d0c-0d2f6f0b9c11';
const GAME_KEY = 'cwx-0a1b2c3d4e5f6g7h8i9j';
const LOCAL_ADDRESS = 'http://localhost:7773';

const FACTS = {
  templateId: 'blank-canvas',
  platform: 'threejs',
  createdAt: '2026-12-23T09:36:49.012Z',
  supabaseRef: null,
  playerServices: { gameKey: GAME_KEY, url: LOCAL_ADDRESS },
  gameServicesEnabled: true,
};

let currentUser: AuthUser = LOCAL_USER;
let isSupabaseOn = false;

vi.mock('~/lib/.server/supabase/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/.server/supabase/auth')>();
  return { ...actual, requireVerifiedUser: async () => currentUser, requireUser: async () => currentUser };
});

vi.mock('~/lib/.server/supabase/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/.server/supabase/client')>()),
  isSupabaseConfigured: () => isSupabaseOn,
}));

vi.mock('~/lib/.server/sandbox/service', () => ({ deleteSandbox: async () => undefined }));

let folder: string;
let projects: FsProjectStore;
let games: FsPlayerServicesGameStore;
let backends: FsGameBackendStore;

beforeEach(async () => {
  vi.stubEnv('SUPABASE_URL', undefined as unknown as string);
  vi.stubEnv('SUPABASE_ANON_KEY', undefined as unknown as string);
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'project-restore-'));
  vi.stubEnv('PLATFORM_DATA_DIR', folder);

  projects = new FsProjectStore(path.join(folder, 'projects'));
  games = new FsPlayerServicesGameStore(path.join(folder, 'games'));
  backends = new FsGameBackendStore(path.join(folder, 'backends'));
  setProjectStore(projects);
  setPlayerServicesGameStore(games);
  setGameBackendStore(backends);
  currentUser = LOCAL_USER;
  isSupabaseOn = false;
});

afterEach(async () => {
  setProjectStore(undefined);
  setPlayerServicesGameStore(undefined);
  setGameBackendStore(undefined);
  vi.unstubAllEnvs();
  await fs.rm(folder, { recursive: true, force: true });
});

async function call(method: 'GET' | 'PUT', projectId: string, facts?: unknown): Promise<Response> {
  const route = await import('~/routes/api.projects.$projectId');
  const args = {
    request: new Request('http://localhost:7773/api/projects/x', {
      method,
      ...(facts === undefined ? {} : { body: JSON.stringify(facts) }),
    }),
    params: { projectId },
    context: {},
  } as never;

  return method === 'GET' ? route.loader(args) : route.action(args);
}

describe('a local App Builder that lost its records', () => {
  it('registers the project again under its own id, and its game under its own key', async () => {
    expect((await call('GET', PROJECT_ID)).status).toBe(404);
    expect((await call('PUT', PROJECT_ID, FACTS)).status).toBe(200);
    expect((await call('GET', PROJECT_ID)).status).toBe(200);

    expect(await projects.get(PROJECT_ID)).toMatchObject({
      userId: LOCAL_USER.id,
      platform: 'threejs',
      createdAt: FACTS.createdAt,
    });
    expect(await games.getByKey(GAME_KEY)).toMatchObject({ projectId: PROJECT_ID, gameServicesEnabled: true });
  });

  it('opening the project afterwards keeps the key, so its players and boards stay', async () => {
    await call('PUT', PROJECT_ID, FACTS);

    const project = await projects.get(PROJECT_ID);

    expect((await ensureGameOfProject(project!, LOCAL_USER, {})).gameKey).toBe(GAME_KEY);
  });

  it('changes nothing when the record is still there', async () => {
    await call('PUT', PROJECT_ID, FACTS);

    const before = await projects.get(PROJECT_ID);

    expect((await call('PUT', PROJECT_ID, { ...FACTS, platform: 'phaser' })).status).toBe(200);
    expect(await projects.get(PROJECT_ID)).toEqual(before);
  });

  it('never gives one key to two projects', async () => {
    await call('PUT', PROJECT_ID, FACTS);
    await call('PUT', 'prj_20261224093649_copy1234', FACTS);

    expect(await games.getByKey(GAME_KEY)).toMatchObject({ projectId: PROJECT_ID });
    expect(await games.getByProject('prj_20261224093649_copy1234')).toBeNull();
  });

  it.each([
    ['a hosted App Builder made it', { gameKey: GAME_KEY, url: 'https://codewrx.ai' }],
    ['an address only looks local', { gameKey: GAME_KEY, url: 'http://localhost.example.com' }],
    ['it is malformed', { gameKey: 'cwx-../../x', url: LOCAL_ADDRESS }],
    ['there is none', null],
  ])('restores the project without the key when %s', async (_reason, playerServices) => {
    expect((await call('PUT', PROJECT_ID, { ...FACTS, playerServices })).status).toBe(200);
    expect(await games.getByProject(PROJECT_ID)).toBeNull();
  });

  it('keeps a Game Backend only when this server has its record', async () => {
    await call('PUT', PROJECT_ID, { ...FACTS, supabaseRef: 'unknownref' });
    expect((await projects.get(PROJECT_ID))?.gameBackendRef).toBeUndefined();

    await backends.save({ projectRef: 'knownref', userId: LOCAL_USER.id } as never);
    await call('PUT', 'prj_20261224093649_second12', { ...FACTS, supabaseRef: 'knownref' });
    expect((await projects.get('prj_20261224093649_second12'))?.gameBackendRef).toBe('knownref');
  });

  it('survives a body that says nothing', async () => {
    expect((await call('PUT', PROJECT_ID)).status).toBe(200);
    expect(await projects.get(PROJECT_ID)).toMatchObject({ platform: 'babylonjs' });
  });
});

describe('what is never restored', () => {
  it('anything while accounts are in use', async () => {
    isSupabaseOn = true;
    expect((await call('PUT', PROJECT_ID, FACTS)).status).toBe(404);
    expect(await projects.get(PROJECT_ID)).toBeNull();
  });

  it('anything for a user who is not the local one', async () => {
    currentUser = { ...LOCAL_USER, id: 'user-1', isLocal: false };
    expect((await call('PUT', PROJECT_ID, FACTS)).status).toBe(404);
    expect(await projects.get(PROJECT_ID)).toBeNull();
  });

  it.each([HOSTED_PROJECT_ID, '../projects/x', 'prj_1', ''])(
    'the id %j, which no local App Builder makes',
    async (id) => {
      expect((await call('PUT', id, FACTS)).status).toBe(404);
    },
  );

  it("another user's project", async () => {
    const theirs = await projects.create({ userId: 'someone-else', templateId: 'racing' });

    expect((await call('PUT', theirs.id, FACTS)).status).toBe(404);
    expect((await projects.get(theirs.id))?.userId).toBe('someone-else');
  });
});
