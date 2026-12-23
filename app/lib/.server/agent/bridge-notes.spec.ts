/**
 * Per-turn Unity Bridge notes (§4.17, D37) — pure. The placement (after the last cache breakpoint) is
 * the proxy's; `cache-breakpoints.spec.ts` covers the breakpoint budget.
 */
import { describe, expect, it } from 'vitest';
import type { BridgeHello } from '~/lib/bridge/protocol';
import {
  bridgeTurnNotes,
  NAME_THE_PROJECT_NOTE,
  OPEN_ANYWHERE_NOTE,
  PLAIN_WORDS_NOTE,
  scriptsStateLine,
} from './bridge-notes';

const hello = (overrides: Partial<BridgeHello> = {}): BridgeHello => ({
  protocol: 6,
  helperVersion: '1.1.0',
  os: 'darwin',
  projectsDir: 'Unity',
  unityProjects: [
    { key: 'k1', name: 'Racer', unityVersion: '6000.0.30f1', toolkitVersion: '9.28.0' },
    { key: 'k2', name: 'Kart', unityVersion: '6000.0.30f1', toolkitVersion: '9.29.0' },
  ],
  unityCli: { path: '/u', version: '1.4.0' },
  scriptsDisabledLocally: false,
  ...overrides,
});

describe('the scripts state (D58)', () => {
  const online = (allowScripts: boolean | undefined, scriptsDisabledLocally = false) =>
    bridgeTurnNotes({
      bridgeTurn: {
        state: 'online',
        device: { name: 'Studio Mac', allowScripts },
        hello: hello({ scriptsDisabledLocally }),
      },
      finishedJobs: [],
    })[0];

  it('switch on → "Scripts: on."', () => {
    expect(online(true)).toContain(' Scripts: on. ');
  });

  it('switch off → off, naming the dialog switch — never a command; ABSENT is on (the D58 default, as dispatched)', () => {
    const off =
      'Scripts: off — the user can turn on Allow scripts in the Desktop Client Bridge dialog (the cube icon).';

    expect(online(false)).toContain(off);
    expect(online(undefined)).toContain(' Scripts: on. ');
    expect(online(undefined)).not.toContain(off);
    expect(online(false)).not.toMatch(/npx|codewrx|--/);
  });

  it('--no-scripts on the helper → disabled on this computer, and it wins over an ON switch', () => {
    const disabled =
      'Scripts are disabled on this computer (--no-scripts) — the Allow scripts switch has no effect; the user must re-run the install command from the Desktop Client Bridge dialog without --no-scripts.';

    expect(online(true, true)).toContain(disabled);
    expect(online(false, true)).toContain(disabled);
    expect(online(true, true)).not.toContain('Scripts: on.');

    // the D58 slip: under --no-scripts the model must never be steered to the (already on, disabled) switch
    expect(online(true, true)).not.toMatch(/can turn on Allow scripts/);
  });

  it('online note tells the model to speak in plain words — no tool names or job ids (verifier item 10)', () => {
    expect(online(true)).toContain(
      'Speak to the user in plain words — never name these tools (unity_command, unity_project, …) or internal job ids in replies.',
    );
  });

  it('scriptsStateLine is the one wording (three states)', () => {
    expect(scriptsStateLine({ allowScripts: true }, { scriptsDisabledLocally: false })).toBe('Scripts: on.');

    // A device that never touched the switch is ON — the same reading the dispatch uses (D58 default).
    expect(scriptsStateLine({}, undefined)).toBe('Scripts: on.');
    expect(scriptsStateLine({ allowScripts: undefined }, undefined)).toBe('Scripts: on.');
    expect(scriptsStateLine({ allowScripts: false }, undefined)).toMatch(/^Scripts: off — /);
    expect(scriptsStateLine(undefined, { scriptsDisabledLocally: true })).toBe(
      'Scripts are disabled on this computer (--no-scripts) — the Allow scripts switch has no effect; the user must re-run the install command from the Desktop Client Bridge dialog without --no-scripts.',
    );
  });
});

describe('bridgeTurnNotes', () => {
  it('offline → the one-line note naming the device', () => {
    const notes = bridgeTurnNotes({
      bridgeTurn: { state: 'offline', device: { name: 'Studio Mac' } },
      finishedJobs: [],
    });

    expect(notes).toHaveLength(1);
    expect(notes[0]).toBe(
      'Your computer "Studio Mac" is paired but the helper is not running. If the user asks for Unity, Unreal or Blender work, tell them to open the Desktop Client Bridge dialog (the cube icon in the chat box) and run the install command it shows. Never claim to have run a command on it.',
    );
  });

  it('none and no local scene server → no notes', () => {
    expect(bridgeTurnNotes({ bridgeTurn: { state: 'none' }, finishedJobs: [] })).toEqual([]);
    expect(bridgeTurnNotes({ bridgeTurn: { state: 'disabled' }, finishedJobs: [] })).toEqual([]);
  });

  it('online → what the computer runs, how a call names its project, and every project of the three engines', () => {
    const [note] = bridgeTurnNotes({
      bridgeTurn: {
        state: 'online',
        device: { name: 'Studio Mac' },
        hello: hello({
          blender: { version: '5.3.1', usable: true, managed: true },
          unrealProjects: [
            {
              name: 'Arena',
              editor: { state: 'ready', window: 'hidden' },
              serve: { running: true, origin: 'http://localhost:9010' },
            },
          ],
          blenderProjects: [{ name: 'Ship', serve: { port: 8950 } }, { name: 'Island' }],
        }),
      },
      finishedJobs: [],
    });

    expect(note).toBe(
      [
        `# Desktop Client Bridge\n\nConnected to "Studio Mac". Unity CLI 1.4.0. Blender 5.3.1 — usable, managed by the bridge. Scripts: on. ${NAME_THE_PROJECT_NOTE} ${OPEN_ANYWHERE_NOTE} ${PLAIN_WORDS_NOTE}`,
        'Unity projects: Racer (Toolkit 9.28.0), Kart (Toolkit 9.29.0).',
        'Unreal projects: Arena (editor ready, hidden window; web export served at http://localhost:9010).',
        'Blender projects: Ship (export/ served at http://localhost:8950/), Island.',
      ].join('\n'),
    );
  });

  it('two projects that share a name are listed with their folders, as the calls name them', () => {
    const [note] = bridgeTurnNotes({
      bridgeTurn: {
        state: 'online',
        device: { name: 'Mac' },
        hello: hello({
          unityProjects: [
            { key: 'a', name: 'Kart', folder: 'Archive' },
            { key: 'b', name: 'Kart', folder: 'Work' },
          ],
        }),
      },
      finishedJobs: [],
    });

    expect(note).toContain('Unity projects: Archive/Kart, Work/Kart.');
  });

  it('online with nothing installed and no projects → says so, per engine', () => {
    const [note] = bridgeTurnNotes({
      bridgeTurn: {
        state: 'online',
        device: { name: 'Studio Mac' },
        hello: hello({ unityCli: undefined, unityProjects: [] }),
      },
      finishedJobs: [],
    });

    expect(note).toContain('Unity CLI not found: before any Unity work the user installs');
    expect(note).toContain('Blender not found; call blender_setup install.');
    expect(note).toContain('Unity projects: none yet.\nUnreal projects: none yet.\nBlender projects: none yet.');
  });

  it('names the Unity Editors, so the AI knows what it can build with', () => {
    const [note] = bridgeTurnNotes({
      bridgeTurn: {
        state: 'online',
        device: { name: 'Studio Mac' },
        hello: hello({ unityEditors: [{ version: '6000.7.1f1', web: true }] }),
      },
      finishedJobs: [],
    });

    expect(note).toContain('Unity CLI 1.4.0. Unity Editors: 6000.7.1f1 (web builds). Blender');
  });

  it('a hello of an older helper, without the new fields, never throws', () => {
    const oldHello = { protocol: 4, helperVersion: '1.0.8', os: 'darwin' } as unknown as BridgeHello;

    for (const gamePlatform of ['generic', 'babylonjs', 'threejs', 'unreal', 'unity'] as const) {
      expect(() =>
        bridgeTurnNotes({
          bridgeTurn: { state: 'online', device: { name: 'Mac' }, hello: oldHello },
          finishedJobs: [],
          gamePlatform,
        }),
      ).not.toThrow();
    }
  });

  it('online → at most 20 project names, the rest counted', () => {
    const many = Array.from({ length: 23 }, (_, i) => ({ key: `k${i}`, name: `P${i}` }));
    const [note] = bridgeTurnNotes({
      bridgeTurn: { state: 'online', device: { name: 'Mac' }, hello: hello({ unityProjects: many }) },
      finishedJobs: [],
    });

    expect(note).toContain('P19 (and 3 more).');
    expect(note).not.toContain('P20');
  });

  it('online with scene servers running → the local scene note names each project and its origin', () => {
    const notes = bridgeTurnNotes({
      bridgeTurn: {
        state: 'online',
        device: { name: 'Studio Mac' },
        hello: hello({
          unityProjects: [
            {
              key: 'k1',
              name: 'Racer',
              devServer: { running: true, origin: 'http://localhost:8888', scenes: ['Level.gltf'] },
            },
            { key: 'k2', name: 'Kart', devServer: { running: true, origin: 'http://localhost:8889' } },
          ],
        }),
      },
      finishedJobs: [],
    });

    const scene = notes.find((n) => n.startsWith('# Local scene server'));
    expect(scene).toContain('"Racer": http://localhost:8888 serves exported scenes');
    expect(scene).toContain('"Kart": http://localhost:8889 serves exported scenes');
    expect(scene).toContain('Scenes: Level.gltf.');

    // Where exported scenes live is the user's choice (2026-12-22); a published game never reaches this server.
    expect(scene).toContain("unless the user keeps them in the project's public/scenes/");
    expect(scene).toContain('A published game cannot reach this server');
    expect(scene).not.toMatch(/never copy/i);
    expect(scene).not.toContain('import_local_scene');
    expect(notes[0]).toContain('Blender not found');
  });

  it('no local scene note without a running helper dev server (D55 — the browser no longer supplies one)', () => {
    expect(bridgeTurnNotes({ bridgeTurn: { state: 'none' }, finishedJobs: [] })).toEqual([]);

    const stopped = bridgeTurnNotes({
      bridgeTurn: {
        state: 'online',
        device: { name: 'Studio Mac' },
        hello: hello({
          unityProjects: [{ key: 'k1', name: 'Racer', devServer: { running: false, origin: 'http://localhost:8888' } }],
        }),
      },
      finishedJobs: [],
    });
    expect(stopped.some((n) => n.startsWith('# Local scene server'))).toBe(false);
  });

  it('finished jobs are listed by id', () => {
    const notes = bridgeTurnNotes({
      bridgeTurn: { state: 'offline', device: { name: 'Studio Mac' } },
      finishedJobs: [
        { id: 'brg_1', operation: 'unity_command bt export_level', status: 'succeeded', resultText: 'Exported.' },
        { id: 'brg_2', operation: 'unity_command editor save_all', status: 'cancelled', error: 'not picked up' },
      ],
    });

    const jobs = notes.find((n) => n.startsWith('# Desktop Client Bridge jobs finished since your last turn'))!;
    expect(jobs).toContain('- brg_1 unity_command bt export_level: succeeded\n  Exported.');
    expect(jobs).toContain('- brg_2 unity_command editor save_all: cancelled — not picked up');
  });

  it('a 1000-char resultText is truncated to 400', () => {
    const [note] = bridgeTurnNotes({
      bridgeTurn: { state: 'none' },
      finishedJobs: [{ id: 'brg_1', operation: 'op', status: 'succeeded', resultText: 'y'.repeat(1000) }],
    });

    expect(note).toBe(
      `# Desktop Client Bridge jobs finished since your last turn\n- brg_1 op: succeeded\n  ${'y'.repeat(400)}`,
    );
  });
});
