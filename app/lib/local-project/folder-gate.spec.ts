import { describe, expect, it } from 'vitest';
import { decideFolderGate, folderGateCopy, type FolderGateFacts, type FolderGateRequest } from './folder-gate';
import type { LocalProjectState } from './status';

const decide = (state: LocalProjectState, over: Partial<FolderGateFacts> = {}) =>
  decideFolderGate({ waitedTooLong: false, state, ...over });

describe('decideFolderGate — the workspace projects-folder gate (§4.5.4d)', () => {
  it('asks to choose a folder when this account has none on this machine', () => {
    expect(decide({ kind: 'unset' })).toBe('choose');
  });

  it('asks to reconnect when the folder is remembered but this session cannot reach it', () => {
    expect(decide({ kind: 'needs-permission', folderName: 'Projects' })).toBe('reconnect');
  });

  it('passes once connected', () => {
    expect(decide({ kind: 'connected', folderName: 'Projects' })).toBe('pass');
  });

  /* Projects are files in a folder, so without one there is nothing to open: say so, and never let it through. */
  it('stops a browser that cannot pick a folder (Safari, Firefox), and waiting does not change that', () => {
    expect(decide({ kind: 'unavailable' })).toBe('unsupported');
    expect(decide({ kind: 'unavailable' }, { waitedTooLong: true })).toBe('unsupported');
  });

  /* The folder handle is keyed by account, and the sign-in surface is behind any workspace. */
  it('passes a signed-out visitor', () => {
    expect(decide({ kind: 'signed-out' })).toBe('pass');
  });

  it('covers while the account is unknown, and never passes however long that takes', () => {
    expect(decide({ kind: 'unknown' })).toBe('checking');
    expect(decide({ kind: 'unknown' }, { waitedTooLong: true })).toBe('no-answer');
  });
});

/*
 * 🔴 The gate is raised by the WORKSPACE DOORS (`workspace-gate.ts`), never by a route. A path list is
 * how it first shipped, and it put the question on the app builder's front page — before there was a
 * project for a folder to hold. This scan fails if one grows back.
 */
describe('the gate is not a route rule', () => {
  it('nothing in the module decides from a path', async () => {
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('./folder-gate.ts', import.meta.url), 'utf8'),
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');

    for (const banned of ['isGatedPath', 'pathname', 'useLocation', 'location.path']) {
      expect(code, `the gate must not consult ${banned}`).not.toContain(banned);
    }

    /* CONTROL: the scan reads real code, so "no matches" means something. */
    expect(code).toContain('decideFolderGate');
  });
});

describe('folderGateCopy — every string the gate shows', () => {
  const request = (over: Partial<FolderGateRequest> = {}): FolderGateRequest => ({
    gate: 'choose',
    intent: 'create',
    state: { kind: 'unset' },
    ...over,
  });

  it('offers Cancel as the only way out of a question', () => {
    expect(folderGateCopy(request()).cancel).toBe('Cancel');
    expect(
      folderGateCopy(request({ gate: 'reconnect', state: { kind: 'needs-permission', folderName: 'P' } })).cancel,
    ).toBe('Cancel');
  });

  it('names the browsers that work, what the user wanted, and what still works here', () => {
    const copy = folderGateCopy(request({ gate: 'unsupported', intent: 'remix', state: { kind: 'unavailable' } }));

    for (const part of ['Chrome', 'Edge', 'Brave', 'Opera', 'on a computer', 'remix this game', 'gallery', 'account']) {
      expect(copy.detail).toContain(part);
    }

    expect(copy.primary).toBe('');
  });

  it('names the intent, so the panel reads as part of the thing the user just asked for', () => {
    expect(folderGateCopy(request({ intent: 'create' })).detail).toContain('create this project');
    expect(folderGateCopy(request({ intent: 'open' })).detail).toContain('open this project');
  });

  it('tells a new user what the folder is for and that it can be changed later', () => {
    const copy = folderGateCopy(request());
    expect(copy.primary).toBe('Choose a folder on this computer');
    expect(copy.detail).toMatch(/Settings/);
    expect(copy.detail).toMatch(/GitHub/);
    expect(copy.detail).toContain('Each project gets its own folder in it, and nothing else in it is touched.');
    expect(copy.alternate).toBeUndefined();
  });

  it('names the remembered folder on reconnect and offers a different folder as the way out', () => {
    const copy = folderGateCopy(
      request({ gate: 'reconnect', state: { kind: 'needs-permission', folderName: 'BTK Projects' } }),
    );
    expect(copy.title).toBe('Reconnect BTK Projects');
    expect(copy.primary).toBe('Open BTK Projects');
    expect(copy.detail).toContain('BTK Projects');
    expect(copy.alternate).toBe('Use a different folder…');
  });

  it('an account that does not answer: says so, names the goal, and Cancel is the only button', () => {
    const copy = folderGateCopy(request({ gate: 'no-answer', intent: 'import', state: { kind: 'unknown' } }));
    expect(copy.detail).toContain('import this project');
    expect(copy.primary).toBe('');
    expect(copy.alternate).toBeUndefined();
    expect(copy.cancel).toBe('Cancel');
  });

  it('the checking cover has no buttons at all', () => {
    const copy = folderGateCopy(request({ gate: 'checking', state: { kind: 'unknown' } }));
    expect(copy.primary).toBe('');
    expect(copy.cancel).toBeUndefined();
    expect(copy.alternate).toBeUndefined();
  });
});
