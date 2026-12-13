/**
 * The tier table (D14). These cases are copied VERBATIM as data into the Desktop Agent's
 * `tests/bridge-policy.test.js` (D3) — change both together.
 */
import { describe, expect, it } from 'vitest';
import type { BridgeOperation } from './protocol';
import { classifyOperation } from './tiers';

const command = (name: string, params: Record<string, unknown> = {}): BridgeOperation => ({
  kind: 'unity.command',
  name,
  params,
});
const cli = (...args: string[]): BridgeOperation => ({ kind: 'unity.cli', args });

describe('classifyOperation', () => {
  it('unity.command bt_export_level → allowed', () => {
    expect(classifyOperation(command('bt_export_level')).tier).toBe('allowed');
  });

  it('set_transform → allowed', () => {
    expect(classifyOperation(command('set_transform')).tier).toBe('allowed');
  });

  it('run_script → scripts', () => {
    expect(classifyOperation(command('run_script')).tier).toBe('scripts');
  });

  it('run (the Unity CLI 1.0.1 short name for script run) → scripts', () => {
    expect(classifyOperation(command('run')).tier).toBe('scripts');
  });

  it('set_import_settings → consent', () => {
    expect(classifyOperation(command('set_import_settings')).tier).toBe('consent');
  });

  it('delete_foo → consent', () => {
    expect(classifyOperation(command('delete_foo')).tier).toBe('consent');
  });

  it('unknown_thing → consent with reason', () => {
    const decision = classifyOperation(command('unknown_thing'));
    expect(decision.tier).toBe('consent');
    expect(decision.reason).toBe('unrecognised command — asking first');
  });

  it('batch of [create_gameobject, delete_gameobject] → consent', () => {
    const op = command('batch', { commands: [{ name: 'create_gameobject' }, { name: 'delete_gameobject' }] });
    expect(classifyOperation(op).tier).toBe('consent');
  });

  it('batch of allowed commands → allowed (control)', () => {
    const op = command('batch', { commands: [{ name: 'create_gameobject' }, { name: 'set_transform' }] });
    expect(classifyOperation(op).tier).toBe('allowed');
  });

  it('batch without commands → consent', () => {
    expect(classifyOperation(command('batch')).tier).toBe('consent');
    expect(classifyOperation(command('batch', { commands: [{ nope: 1 }] })).tier).toBe('consent');
  });

  it("unity.cli ['license','return'] → refused", () => {
    expect(classifyOperation(cli('license', 'return')).tier).toBe('refused');
  });

  it("unity.cli ['editors'] → allowed", () => {
    expect(classifyOperation(cli('editors')).tier).toBe('allowed');
  });

  it("unity.cli ['projects','new','--help'] → allowed", () => {
    expect(classifyOperation(cli('projects', 'new', '--help')).tier).toBe('allowed');
  });

  it("unity.cli ['license','return','-h'] → refused", () => {
    expect(classifyOperation(cli('license', 'return', '-h')).tier).toBe('refused');
  });

  it("unity.cli ['license','status'] → refused", () => {
    expect(classifyOperation(cli('license', 'status')).tier).toBe('refused');
  });

  it("unity.cli ['auth','logout'] → refused", () => {
    expect(classifyOperation(cli('auth', 'logout')).tier).toBe('refused');
  });

  it("unity.cli ['shell','--help'] → refused", () => {
    expect(classifyOperation(cli('shell', '--help')).tier).toBe('refused');
  });

  it("['status'] → allowed", () => {
    expect(classifyOperation(cli('status')).tier).toBe('allowed');
  });

  it("['projects','info'] → allowed", () => {
    expect(classifyOperation(cli('projects', 'info')).tier).toBe('allowed');
  });

  it("['projects','clean'] → consent", () => {
    expect(classifyOperation(cli('projects', 'clean')).tier).toBe('consent');
  });

  it('[\'shell\'] → refused, reason mentions "not available"', () => {
    const decision = classifyOperation(cli('shell'));
    expect(decision.tier).toBe('refused');
    expect(decision.reason).toContain('not available');
  });

  it("['open'] → refused, reason mentions unity_editor", () => {
    const decision = classifyOperation(cli('open'));
    expect(decision.tier).toBe('refused');
    expect(decision.reason).toContain('unity_editor');
  });

  it('[] → refused', () => {
    expect(classifyOperation(cli()).tier).toBe('refused');
  });

  it('blender.script → scripts', () => {
    const op: BridgeOperation = { kind: 'blender.script', source: 'x', inputs: [], outputs: [], timeoutSeconds: 60 };
    expect(classifyOperation(op).tier).toBe('scripts');
  });

  it('unity.editor close → allowed', () => {
    expect(classifyOperation({ kind: 'unity.editor', action: 'close' }).tier).toBe('allowed');
  });

  it('unity.project list → allowed', () => {
    expect(classifyOperation({ kind: 'unity.project', action: 'list' }).tier).toBe('allowed');
  });

  it('unity.project open → allowed', () => {
    expect(classifyOperation({ kind: 'unity.project', action: 'open', name: 'My Game' }).tier).toBe('allowed');
  });

  it('unity.project create → allowed', () => {
    expect(classifyOperation({ kind: 'unity.project', action: 'create', name: 'My Game' }).tier).toBe('allowed');
  });
});

/*
 * validate-desktop-client-bridge T2/T4 — the blender.* kinds, named exactly as the helper's
 * `tests/bridge-policy.test.js` names them. A wrong action arrives from a model, so the ops are built loosely.
 */
const BLENDER_TIER_CASES: Array<[string, Record<string, unknown>, string, string?]> = [
  ['blender.setup status → allowed', { kind: 'blender.setup', action: 'status' }, 'allowed'],
  ['blender.setup install → allowed', { kind: 'blender.setup', action: 'install' }, 'allowed'],
  ['blender.setup update (own install) → allowed', { kind: 'blender.setup', action: 'update' }, 'allowed'],
  [
    'blender.setup update replaceUserInstall → consent',
    { kind: 'blender.setup', action: 'update', replaceUserInstall: true },
    'consent',
  ],
  [
    'blender.setup install replaceUserInstall → consent',
    { kind: 'blender.setup', action: 'install', replaceUserInstall: true },
    'consent',
  ],
  ['blender.setup remove → consent', { kind: 'blender.setup', action: 'remove' }, 'consent'],
  [
    'blender.setup unknown action → consent with reason',
    { kind: 'blender.setup', action: 'wipe' },
    'consent',
    'unrecognised operation — asking first',
  ],
  ['blender.project list → allowed', { kind: 'blender.project', action: 'list' }, 'allowed'],
  ['blender.project create → allowed', { kind: 'blender.project', action: 'create', name: 'Kart' }, 'allowed'],
  ['blender.project select → allowed', { kind: 'blender.project', action: 'select', name: 'Kart' }, 'allowed'],
  ['blender.project adopt → consent', { kind: 'blender.project', action: 'adopt', name: 'Kart' }, 'consent'],
  ['blender.serve start → allowed', { kind: 'blender.serve', action: 'start' }, 'allowed'],
  ['blender.serve stop → allowed', { kind: 'blender.serve', action: 'stop' }, 'allowed'],
  ['blender.serve status → allowed', { kind: 'blender.serve', action: 'status' }, 'allowed'],
  [
    'blender.unknown → consent with reason',
    { kind: 'blender.unknown' },
    'consent',
    'unrecognised operation — asking first',
  ],
];

describe('classifyOperation — blender.*', () => {
  it.each(BLENDER_TIER_CASES)('%s', (_name, op, tier, reason) => {
    const decision = classifyOperation(op as unknown as BridgeOperation);
    expect(decision.tier).toBe(tier);

    if (reason) {
      expect(decision.reason).toBe(reason);
    }
  });
});

/*
 * headless-unreal-control T5 — the Shared contract's tier rows, copied word for word from the helper's
 * `tests/bridge-policy.test.js` (T2). Change both tables together.
 */
const UNREAL_TIER_CASES: Array<[string, Record<string, unknown>, string, string?]> = [
  [
    'unreal.project adopt → consent with reason',
    { kind: 'unreal.project', action: 'adopt', path: '/Users/me/Game/Game.uproject' },
    'consent',
    'adopting a project made outside the Desktop Client Bridge — asking first',
  ],
  [
    'unreal.project build_level overwrite → consent with reason',
    {
      kind: 'unreal.project',
      action: 'build_level',
      scene: { level: '/Game/Maps/Lvl_Arena', mode: 'replace' },
      overwrite: true,
    },
    'consent',
    'replacing a level that already exists — asking first',
  ],
  [
    'unreal.project build_level → allowed',
    { kind: 'unreal.project', action: 'build_level', scene: { level: '/Game/Maps/Lvl_Arena' } },
    'allowed',
  ],
  [
    'unreal.project run_script → scripts',
    { kind: 'unreal.project', action: 'run_script', source: 'print(1)' },
    'scripts',
  ],
  [
    'unreal.editor takeover → consent with reason',
    { kind: 'unreal.editor', action: 'takeover', name: 'AgentDemo' },
    'consent',
    'taking over an Unreal Editor the user opened — asking first',
  ],
  ['unreal.editor status → allowed', { kind: 'unreal.editor', action: 'status' }, 'allowed'],
  ['unreal.editor start → allowed', { kind: 'unreal.editor', action: 'start', window: 'hidden' }, 'allowed'],
  ['unreal.editor stop → allowed', { kind: 'unreal.editor', action: 'stop' }, 'allowed'],
  ['unreal.editor switch → allowed', { kind: 'unreal.editor', action: 'switch', window: 'visible' }, 'allowed'],
];

describe('classifyOperation — unreal.* (headless-unreal-control)', () => {
  it.each(UNREAL_TIER_CASES)('%s', (_name, op, tier, reason) => {
    const decision = classifyOperation(op as unknown as BridgeOperation);
    expect(decision.tier).toBe(tier);

    if (reason) {
      expect(decision.reason).toBe(reason);
    }
  });
});

/*
 * open-anywhere — a project opened by its path or created in a folder the operation names asks first, on every
 * engine. The helper's `tests/bridge-policy.test.js` carries the same rows — change both tables together.
 */
const OPEN_ANYWHERE_TIER_CASES: Array<[string, Record<string, unknown>, string, string?]> = [
  [
    'unreal.project open by path → consent with reason',
    { kind: 'unreal.project', action: 'open', path: '/Volumes/Games/Arena/Arena.uproject' },
    'consent',
    'opening an Unreal project outside its projects folder — asking first',
  ],
  ['unreal.project open by name → allowed', { kind: 'unreal.project', action: 'open', name: 'Arena' }, 'allowed'],
  [
    'unreal.project create in a named folder → consent with reason',
    { kind: 'unreal.project', action: 'create', name: 'Arena', path: '/Volumes/Games' },
    'consent',
    'creating a project in a folder you named — asking first',
  ],
  ['unreal.project create by name → allowed', { kind: 'unreal.project', action: 'create', name: 'Arena' }, 'allowed'],
  [
    'unity.project open by path → consent with reason',
    { kind: 'unity.project', action: 'open', path: 'D:\\Games\\Racer' },
    'consent',
    'opening a Unity project outside its projects folder — asking first',
  ],
  ['unity.project open by name → allowed', { kind: 'unity.project', action: 'open', name: 'Racer' }, 'allowed'],
  [
    'unity.project create in a named folder → consent with reason',
    { kind: 'unity.project', action: 'create', name: 'Racer', path: '/Volumes/Games' },
    'consent',
    'creating a project in a folder you named — asking first',
  ],
  ['unity.project create by name → allowed', { kind: 'unity.project', action: 'create', name: 'Racer' }, 'allowed'],
  [
    'blender.project select by path → consent with reason',
    { kind: 'blender.project', action: 'select', path: '/Volumes/Art/Ship' },
    'consent',
    'opening a Blender project outside its projects folder — asking first',
  ],
  [
    'blender.project adopt by path → consent with reason',
    { kind: 'blender.project', action: 'adopt', path: '/Volumes/Art/Ship' },
    'consent',
    'opening a Blender project outside its projects folder — asking first',
  ],
  ['blender.project adopt by name → consent', { kind: 'blender.project', action: 'adopt', name: 'Ship' }, 'consent'],
  [
    'blender.project create in a named folder → consent with reason',
    { kind: 'blender.project', action: 'create', name: 'Ship', path: '/Volumes/Art' },
    'consent',
    'creating a project in a folder you named — asking first',
  ],
  ['blender.project select by name → allowed', { kind: 'blender.project', action: 'select', name: 'Ship' }, 'allowed'],
];

describe('classifyOperation — open-anywhere', () => {
  it.each(OPEN_ANYWHERE_TIER_CASES)('%s', (_name, op, tier, reason) => {
    const decision = classifyOperation(op as unknown as BridgeOperation);
    expect(decision.tier).toBe(tier);
    expect(decision.reason).toBe(reason);
  });
});
