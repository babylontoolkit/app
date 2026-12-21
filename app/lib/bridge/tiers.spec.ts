/**
 * The tier table (D14). These cases are copied VERBATIM as data into the Desktop Agent's
 * `tests/bridge-policy.test.js` (D3) — change both together. The `unity.command` rows are the
 * unity-pipeline-1-1-bridge-migration named cases 1–39, titles word for word.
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

/** The reason an unrecognised command asks first. */
const UNRECOGNISED = 'unrecognised command — asking first';

/** Named cases 1–39: a title, the operation, the tier and (when the case checks it) the reason. */
const UNITY_COMMAND_TIER_CASES: Array<[string, BridgeOperation, string, string?]> = [
  ['editor status → allowed', command('editor status'), 'allowed'],
  ['gameobject find → allowed', command('gameobject find'), 'allowed'],
  ['capture game_view → allowed', command('capture game_view'), 'allowed'],
  ['bt export_level → allowed', command('bt export_level'), 'allowed'],
  ['legacy bt_export_level → allowed', command('bt_export_level'), 'allowed'],
  ['legacy set_transform → allowed', command('set_transform'), 'allowed'],
  ['script run → scripts', command('script run'), 'scripts'],
  ['script eval → scripts', command('script eval'), 'scripts'],
  ['legacy eval → scripts', command('eval'), 'scripts'],
  ['legacy run_script → scripts', command('run_script'), 'scripts'],
  ['legacy run → scripts', command('run'), 'scripts'],
  ['gameobject delete → consent', command('gameobject delete'), 'consent'],
  ['asset move → consent', command('asset move'), 'consent'],
  ['lighting clear_bake → consent', command('lighting clear_bake'), 'consent'],
  ['package remove → consent', command('package remove'), 'consent'],
  ['editor invoke_menu → consent', command('editor invoke_menu'), 'consent'],
  ['editor quit → consent', command('editor quit'), 'consent'],
  ['build run → consent', command('build run'), 'consent'],
  ['asset set_import_settings → consent', command('asset set_import_settings'), 'consent'],
  ['settings.player set → consent', command('settings.player set'), 'consent'],
  ['lighting set_settings → consent', command('lighting set_settings'), 'consent'],
  ['bt deploy → consent', command('bt deploy'), 'consent'],
  ['bt automation → consent', command('bt automation'), 'consent'],
  ['legacy delete_gameobject → consent', command('delete_gameobject'), 'consent'],
  ['legacy menu → consent', command('menu'), 'consent'],
  ['legacy set_import_settings → consent', command('set_import_settings'), 'consent'],
  ['legacy bt_deploy → consent', command('bt_deploy'), 'consent'],
  ['unknown foo bar → consent with reason', command('foo bar'), 'consent', UNRECOGNISED],
  ['unknown legacy unknown_thing → consent with reason', command('unknown_thing'), 'consent', UNRECOGNISED],
  ['destructive verb in any group: widget delete_all → consent', command('widget delete_all'), 'consent'],
  [
    'job batch of [gameobject create, gameobject delete] → consent',
    command('job batch', { operations: [{ command: 'gameobject create' }, { command: 'gameobject delete' }] }),
    'consent',
  ],
  [
    'job batch of allowed commands → allowed (control)',
    command('job batch', { operations: [{ command: 'gameobject create' }, { command: 'gameobject set_transform' }] }),
    'allowed',
  ],
  [
    'job batch with legacy inner delete_gameobject → consent',
    command('job batch', { operations: [{ command: 'create_gameobject' }, { command: 'delete_gameobject' }] }),
    'consent',
  ],
  [
    'legacy batch with commands list → allowed',
    command('batch', { commands: [{ name: 'create_gameobject' }, { name: 'set_transform' }] }),
    'allowed',
  ],
  [
    'job batch with an inner script run → scripts',
    command('job batch', { operations: [{ command: 'gameobject create' }, { command: 'script run' }] }),
    'scripts',
  ],
  [
    'nested job batch → consent',
    command('job batch', {
      operations: [{ command: 'job batch', params: { operations: [{ command: 'editor status' }] } }],
    }),
    'consent',
  ],
  ['nested legacy batch → consent', command('job batch', { operations: [{ command: 'batch' }] }), 'consent'],
  [
    'job batch without operations → consent',
    command('job batch'),
    'consent',
    'a batch without an operations list — asking first',
  ],
  [
    'job batch entry without a command name → consent',
    command('job batch', { operations: [{ nope: 1 }] }),
    'consent',
    'a batch entry without a command name — asking first',
  ],
];

describe('classifyOperation — unity.command (Unity Pipeline 1.1.0 names)', () => {
  it.each(UNITY_COMMAND_TIER_CASES)('%s', (_name, op, tier, reason) => {
    const decision = classifyOperation(op);
    expect(decision.tier).toBe(tier);

    if (reason) {
      expect(decision.reason).toBe(reason);
    }
  });
});

describe('classifyOperation', () => {
  it('delete_foo → consent', () => {
    expect(classifyOperation(command('delete_foo')).tier).toBe('consent');
  });

  it('a nested job batch before a nameless entry asks first for the nested batch', () => {
    const op = command('job batch', { operations: [{ command: 'job batch' }, { nope: 1 }] });
    expect(classifyOperation(op).reason).toBe('a nested job batch — asking first');
  });

  it("unity.cli ['pipeline','editors'] → allowed", () => {
    expect(classifyOperation(cli('pipeline', 'editors')).tier).toBe('allowed');
  });

  it("unity.cli ['templates'] → allowed", () => {
    expect(classifyOperation(cli('templates')).tier).toBe('allowed');
  });

  it("unity.cli ['list'] → consent", () => {
    expect(classifyOperation(cli('list')).tier).toBe('consent');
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

  it("unity.cli ['version'] → allowed", () => {
    expect(classifyOperation(cli('version')).tier).toBe('allowed');
  });

  it("unity.cli ['changelog','--target','1.3.0'] → allowed", () => {
    expect(classifyOperation(cli('changelog', '--target', '1.3.0')).tier).toBe('allowed');
  });

  it("unity.cli ['commands','--compact'] → allowed", () => {
    expect(classifyOperation(cli('commands', '--compact')).tier).toBe('allowed');
  });

  it("unity.cli ['wait','ready'] → allowed", () => {
    expect(classifyOperation(cli('wait', 'ready')).tier).toBe('allowed');
  });

  it("unity.cli ['wait','operation'] → consent", () => {
    expect(classifyOperation(cli('wait', 'operation')).tier).toBe('consent');
  });

  it("unity.cli ['preflight'] → consent", () => {
    expect(classifyOperation(cli('preflight')).tier).toBe('consent');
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
