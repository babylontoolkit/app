/** When the browser asks for a lost project to be registered again, and when it must not (SPEC §4.5.4d). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_SESSION, sessionStore, type SessionState } from '~/lib/stores/session';
import { knownOwnership } from './project-ownership';
import { askOrRestoreOwnership } from './restore-project';

const SETTINGS = JSON.stringify({
  enabled: true,
  version: 1,
  playerServices: { gameKey: 'cwx-0a1b2c3d4e5f6g7h8i9j', url: 'http://localhost:7773' },
});

vi.mock('./index', () => ({ openLocalFolderByName: async () => ({ readText: async () => SETTINGS }) }));

/** The session as `/api/me` answers it: the local developer has a user id like anyone else. */
function signIn(isLocal: boolean): void {
  const user = { id: '00000000-0000-4000-8000-000000000001', isLocal } as SessionState['user'];

  sessionStore.set({ ...EMPTY_SESSION, loading: false, authenticated: true, user });
}

let sent: { method: string; body: unknown }[] = [];
let readStatus = 404;
let restoreStatus = 200;
let projectNumber = 0;

const listed = () => {
  const projectId = `prj_20261223093649_test${projectNumber++}`;

  return {
    folderName: 'bt-chomp-man',
    data: {
      version: 1 as const,
      projectId,
      name: 'x',
      templateId: 'blank-canvas',
      createdAt: '2026-12-23T09:36:49.012Z',
    },
  };
};

beforeEach(() => {
  sent = [];
  readStatus = 404;
  restoreStatus = 200;
  signIn(true);
  vi.stubGlobal('fetch', async (_path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const status = method === 'PUT' ? restoreStatus : readStatus;

    sent.push({ method, body: init?.body ? JSON.parse(String(init.body)) : undefined });

    return new Response(JSON.stringify({ project: {} }), { status });
  });
});

describe('askOrRestoreOwnership', () => {
  it('registers an unknown project again, sending its game key, and remembers it as owned', async () => {
    const project = listed();

    expect(await askOrRestoreOwnership(project)).toEqual({ status: 'owned' });
    expect(sent[1]).toMatchObject({
      method: 'PUT',
      body: { gameServicesEnabled: true, playerServices: { gameKey: 'cwx-0a1b2c3d4e5f6g7h8i9j' } },
    });
    expect(knownOwnership(project.data.projectId)).toEqual({ status: 'owned' });
  });

  it('sends nothing more for a project the server knows, or when it does not answer', async () => {
    readStatus = 200;
    expect(await askOrRestoreOwnership(listed())).toEqual({ status: 'owned' });
    readStatus = 500;
    expect(await askOrRestoreOwnership(listed())).toEqual({ status: 'unknown' });
    expect(sent.map(({ method }) => method)).toEqual(['GET', 'GET']);
  });

  it('never asks for a restore while accounts are in use', async () => {
    signIn(false);
    expect(await askOrRestoreOwnership(listed())).toEqual({ status: 'not-owned' });
    expect(sent.map(({ method }) => method)).toEqual(['GET']);
  });

  it('a refused restore is not owned; a failed one is unknown, never an offer to copy', async () => {
    restoreStatus = 404;
    expect(await askOrRestoreOwnership(listed())).toEqual({ status: 'not-owned' });
    restoreStatus = 500;
    expect(await askOrRestoreOwnership(listed())).toEqual({ status: 'unknown' });
  });
});
