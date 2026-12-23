/**
 * The path wall and shape checks (D20, D21). These cases are copied VERBATIM as data into the Desktop
 * Agent's `tests/bridge-policy.test.js` (D3) — change both together.
 */
import { describe, expect, it } from 'vitest';
import { capText, type BridgeOperation } from './protocol';
import { isUnsafePath, targetEnginesOf, validateOperation } from './validate';

describe('isUnsafePath', () => {
  it.each(['/etc', '~/x', 'C:\\x', 'a/../b'])('%s → true', (value) => {
    expect(isUnsafePath(value)).toBe(true);
  });

  it('Assets/x.png → false', () => {
    expect(isUnsafePath('Assets/x.png')).toBe(false);
  });

  it("'t:Texture' (a search filter, not a drive) → false", () => {
    expect(isUnsafePath('t:Texture')).toBe(false);
  });

  it.each(['C:', 'C:/x', 'C:\\x'])('drive %s → true', (value) => {
    expect(isUnsafePath(value)).toBe(true);
  });
});

/** The operation in the project it names: the first engine it can run in, project "Kart". */
function targeted(op: BridgeOperation): BridgeOperation {
  const [engine] = targetEnginesOf(op);

  return engine ? ({ target: { engine, project: 'Kart' }, ...op } as BridgeOperation) : op;
}

/** Validates an operation that names its project. */
const validateTargeted = (op: BridgeOperation) => validateOperation(targeted(op));

/** The sentence an invalid command name gets (the shared `messages.invalidName`). */
const INVALID_NAME =
  'The command name must be a lower-case Unity command name such as "gameobject set_transform" — call unity_list_commands to see them.';

/** A grouped command name of 65 characters: one over the limit. */
const NAME_OF_65_CHARACTERS = `editor ${'a'.repeat(58)}`;

/** Named cases 40–50 (unity-pipeline-1-1-bridge-migration): a title, the command name, its params, the result. */
const COMMAND_NAME_CASES: Array<[string, string, Record<string, unknown>, string | null]> = [
  ['grouped name editor status → valid', 'editor status', {}, null],
  ['dotted subgroup editor.playmode start → valid', 'editor.playmode start', {}, null],
  ['dotted subgroup animation.animator add_state → valid', 'animation.animator add_state', {}, null],
  ['legacy flat name delete_gameobject → valid', 'delete_gameobject', {}, null],
  ['two spaces editor  status → invalid name', 'editor  status', {}, INVALID_NAME],
  ['tab editor\\tstatus → invalid name', 'editor\tstatus', {}, INVALID_NAME],
  ['upper case Editor status → invalid name', 'Editor status', {}, INVALID_NAME],
  ['option smuggled editor status --yes → invalid name', 'editor status --yes', {}, INVALID_NAME],
  ['three words editor save all → invalid name', 'editor save all', {}, INVALID_NAME],
  ['65 characters → invalid name', NAME_OF_65_CHARACTERS, {}, INVALID_NAME],
  [
    'legacy param keys still valid: package_add {identifier} → valid',
    'package_add',
    { identifier: 'com.unity.cinemachine' },
    null,
  ],
];

describe('validateOperation — unity.command names (Unity Pipeline 1.1.0)', () => {
  it.each(COMMAND_NAME_CASES)('%s', (_title, name, params, result) => {
    expect(validateTargeted({ kind: 'unity.command', name, params })).toBe(result);
  });

  it('a 64-character grouped name is valid', () => {
    expect(validateTargeted({ kind: 'unity.command', name: `editor ${'a'.repeat(57)}`, params: {} })).toBeNull();
  });
});

describe('validateOperation', () => {
  it("unity.command screenshot {output:'/tmp/a.png'} → a sentence", () => {
    const result = validateTargeted({ kind: 'unity.command', name: 'screenshot', params: { output: '/tmp/a.png' } });
    expect(typeof result).toBe('string');
    expect(result!.length).toBeGreaterThan(10);
  });

  it("unity.command capture_game_view {'output-path':'/tmp/a.png'} (Unity CLI 1.0.1) → a sentence", () => {
    const result = validateTargeted({
      kind: 'unity.command',
      name: 'capture_game_view',
      params: { 'output-path': '/tmp/a.png' },
    });
    expect(typeof result).toBe('string');
  });

  it("{output:'.bridge/out/a.png'} → null", () => {
    expect(
      validateTargeted({ kind: 'unity.command', name: 'screenshot', params: { output: '.bridge/out/a.png' } }),
    ).toBeNull();
  });

  it("{target:'/Directional Light'} (not a path param) → null", () => {
    expect(
      validateTargeted({ kind: 'unity.command', name: 'set_transform', params: { target: '/Directional Light' } }),
    ).toBeNull();
  });

  it.each(['yes', 'project-path', 'non-interactive', 'result-only', 'detach', 'project'])(
    'reserved param key %s → sentence',
    (key) => {
      expect(typeof validateTargeted({ kind: 'unity.command', name: 'set_transform', params: { [key]: true } })).toBe(
        'string',
      );
    },
  );

  it.each(['--yes', '1abc', 'a b', 'x'.repeat(65)])('invalid param key %s → sentence', (key) => {
    expect(typeof validateTargeted({ kind: 'unity.command', name: 'set_transform', params: { [key]: 1 } })).toBe(
      'string',
    );
  });

  it("{format:'yaml', timeout:5} (real command params) → null", () => {
    expect(
      validateTargeted({
        kind: 'unity.command',
        name: 'get_serialized_fields',
        params: { format: 'yaml', timeout: 5 },
      }),
    ).toBeNull();
  });

  it('unity.capture 2048 → sentence', () => {
    expect(typeof validateTargeted({ kind: 'unity.capture', view: 'game', width: 2048, height: 512 })).toBe('string');
  });

  it("unity.script entry 'Build' (no dot) → sentence", () => {
    expect(typeof validateTargeted({ kind: 'unity.script', source: 'class A {}', entry: 'Build' })).toBe('string');
  });

  it('unity.project open with no name → sentence', () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'open' } as BridgeOperation)).toBe('string');
  });

  it('unity.project create with no name → sentence', () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'create' } as BridgeOperation)).toBe('string');
  });

  it("unity.project open '../x' → sentence", () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'open', name: '../x' } as BridgeOperation)).toBe(
      'string',
    );
  });

  it("unity.project create '../x' → sentence", () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'create', name: '../x' } as BridgeOperation)).toBe(
      'string',
    );
  });

  it("unity.project create 'a..b' → sentence", () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'create', name: 'a..b' } as BridgeOperation)).toBe(
      'string',
    );
  });

  it("unity.project create 'x.' (trailing dot) → sentence", () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'create', name: 'x.' } as BridgeOperation)).toBe(
      'string',
    );
  });

  it("unity.project create 'Real ' (trailing space) → sentence", () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'create', name: 'Real ' } as BridgeOperation)).toBe(
      'string',
    );
  });

  it("unity.project open 'My Game' → null", () => {
    expect(validateTargeted({ kind: 'unity.project', action: 'open', name: 'My Game' } as BridgeOperation)).toBeNull();
  });

  it("unity.project create 'My Game' → null", () => {
    expect(
      validateTargeted({ kind: 'unity.project', action: 'create', name: 'My Game' } as BridgeOperation),
    ).toBeNull();
  });

  it("unity.project create 'Level_01-v2.0a' → null", () => {
    expect(
      validateTargeted({ kind: 'unity.project', action: 'create', name: 'Level_01-v2.0a' } as BridgeOperation),
    ).toBeNull();
  });

  it("unity.project open 'Archive/Kart' → null", () => {
    expect(
      validateTargeted({ kind: 'unity.project', action: 'open', name: 'Archive/Kart' } as BridgeOperation),
    ).toBeNull();
  });

  it("unity.project create 'Archive/Kart' → sentence", () => {
    expect(
      typeof validateTargeted({ kind: 'unity.project', action: 'create', name: 'Archive/Kart' } as BridgeOperation),
    ).toBe('string');
  });

  it("unity.project open 'A/../Kart' → sentence", () => {
    expect(
      typeof validateTargeted({ kind: 'unity.project', action: 'open', name: 'A/../Kart' } as BridgeOperation),
    ).toBe('string');
  });

  it("unity.project open 'a/b/c' (folders that share a name too) → null", () => {
    expect(validateTargeted({ kind: 'unity.project', action: 'open', name: 'a/b/c' } as BridgeOperation)).toBeNull();
  });

  it('unity.project list → null', () => {
    expect(validateTargeted({ kind: 'unity.project', action: 'list' } as BridgeOperation)).toBeNull();
  });

  it("unity.project list with name '../ignored' → null", () => {
    expect(
      validateTargeted({ kind: 'unity.project', action: 'list', name: '../ignored' } as BridgeOperation),
    ).toBeNull();
  });

  it("unity.project action 'delete' → sentence", () => {
    expect(typeof validateTargeted({ kind: 'unity.project', action: 'delete' } as unknown as BridgeOperation)).toBe(
      'string',
    );
  });

  it('unity.project refusal sentences are exact (the helper carries the same three)', () => {
    expect(validateTargeted({ kind: 'unity.project', action: 'delete' } as unknown as BridgeOperation)).toBe(
      'unity_project action must be list, open or create.',
    );
    expect(validateTargeted({ kind: 'unity.project', action: 'create' })).toBe(
      'unity_project needs a project name for create.',
    );
    expect(validateTargeted({ kind: 'unity.project', action: 'create', name: 'a/b' })).toBe(
      'The Unity project name "a/b" is not valid — use letters, numbers, spaces, dots, dashes or underscores.',
    );
  });
});

/* validate-desktop-client-bridge T2/T4 — the blender.* kinds, named exactly as the helper's table names them. */
const BLENDER_VALIDATE_CASES: Array<[string, Record<string, unknown>, string | null]> = [
  ['blender.setup install → null', { kind: 'blender.setup', action: 'install' }, null],
  [
    'blender.setup update replaceUserInstall true → null',
    { kind: 'blender.setup', action: 'update', replaceUserInstall: true },
    null,
  ],
  [
    "blender.setup action 'wipe' → sentence",
    { kind: 'blender.setup', action: 'wipe' },
    'blender_setup action must be status, install, update or remove.',
  ],
  [
    "blender.setup replaceUserInstall 'yes' → sentence",
    { kind: 'blender.setup', action: 'update', replaceUserInstall: 'yes' },
    'blender_setup replaceUserInstall must be true or false.',
  ],
  ['blender.project list → null', { kind: 'blender.project', action: 'list' }, null],
  ["blender.project create 'Kart' → null", { kind: 'blender.project', action: 'create', name: 'Kart' }, null],
  [
    'blender.project create with no name → sentence',
    { kind: 'blender.project', action: 'create' },
    'The Blender project name "" is not valid — start with a letter, then use at most 19 letters or digits.',
  ],
  [
    "blender.project select '../x' → sentence",
    { kind: 'blender.project', action: 'select', name: '../x' },
    'There is no Blender project named "../x" that the bridge knows — open it once by its path, or create it.',
  ],
  [
    "blender.project create 'My Kart' (space) → sentence",
    { kind: 'blender.project', action: 'create', name: 'My Kart' },
    'The Blender project name "My Kart" is not valid — start with a letter, then use at most 19 letters or digits.',
  ],
  [
    "blender.project adopt '1Kart' (digit first) → sentence",
    { kind: 'blender.project', action: 'adopt', name: '1Kart' },
    'The Blender project name "1Kart" is not valid — start with a letter, then use at most 19 letters or digits.',
  ],
  [
    "blender.project action 'delete' → sentence",
    { kind: 'blender.project', action: 'delete' },
    'blender_project action must be list, create, adopt or select.',
  ],
  ['blender.serve start → null', { kind: 'blender.serve', action: 'start' }, null],
  [
    "blender.serve action 'restart' → sentence",
    { kind: 'blender.serve', action: 'restart' },
    'blender_serve action must be start, stop or status.',
  ],
  [
    "blender.script outputs ['../x.glb'] → sentence",
    { kind: 'blender.script', source: 'x', inputs: [], outputs: ['../x.glb'], timeoutSeconds: 60 },
    'outputs contains "../x.glb" — use a project-relative path (no leading /, \\, ~, drive letter or "..").',
  ],
  [
    "blender.script outputs ['export/Kart.glb'] → null",
    { kind: 'blender.script', source: 'x', inputs: [], outputs: ['export/Kart.glb'], timeoutSeconds: 60 },
    null,
  ],
];

describe('validateOperation — blender.*', () => {
  it.each(BLENDER_VALIDATE_CASES)('%s', (_name, op, expected) => {
    expect(validateTargeted(op as unknown as BridgeOperation)).toBe(expected);
  });
});

describe('capText', () => {
  it('25_000 chars → starts with the truncation notice and ends with the last char', () => {
    const text = 'a'.repeat(24_999) + 'Z';
    const capped = capText(text);
    expect(capped.startsWith('…(earlier output truncated)')).toBe(true);
    expect(capped.endsWith('Z')).toBe(true);
  });
});

/*
 * open-anywhere — the only absolute paths the model may send: a project's location for open, adopt and select, and
 * the parent folder of a create. The helper's `tests/bridge-policy.test.js` carries the same rows — change both
 * tables together.
 */
const CREATE_PARENT_SENTENCE = (toolName: string) =>
  `${toolName} create path must be the absolute path of the folder to create the project in — not a drive root or a home folder itself.`;

const OPEN_ANYWHERE_VALIDATE_CASES: Array<[string, Record<string, unknown>, string | null]> = [
  [
    'unreal open by path',
    { kind: 'unreal.project', action: 'open', path: '/Volumes/Games/Arena/Arena.uproject' },
    null,
  ],
  [
    'unreal open by a relative path',
    { kind: 'unreal.project', action: 'open', path: 'Arena/Arena.uproject' },
    'unreal_project open path must be the absolute path of a .uproject file.',
  ],
  [
    'unreal open by a path with ..',
    { kind: 'unreal.project', action: 'open', path: '/Volumes/Games/../Arena.uproject' },
    'unreal_project open path must be the absolute path of a .uproject file.',
  ],
  [
    'unreal open by a folder, not a .uproject',
    { kind: 'unreal.project', action: 'open', path: '/Volumes/Games/Arena' },
    'unreal_project open path must be the absolute path of a .uproject file.',
  ],
  ['unreal create in a folder', { kind: 'unreal.project', action: 'create', name: 'Arena', path: 'C:\\Games' }, null],
  [
    'unreal create in the home folder',
    { kind: 'unreal.project', action: 'create', name: 'Arena', path: '/Users/me/' },
    CREATE_PARENT_SENTENCE('unreal_project'),
  ],
  [
    'unreal create in a drive root',
    { kind: 'unreal.project', action: 'create', name: 'Arena', path: 'C:\\' },
    CREATE_PARENT_SENTENCE('unreal_project'),
  ],
  [
    'unreal create in a path still needs a name',
    { kind: 'unreal.project', action: 'create', path: '/Volumes/Games' },
    'The Unreal project name "" is not valid — start with a letter, then use at most 19 letters or digits.',
  ],
  ['unity open by path', { kind: 'unity.project', action: 'open', path: 'D:\\Games\\Racer' }, null],
  [
    'unity open by a home-relative path',
    { kind: 'unity.project', action: 'open', path: '~/Games/Racer' },
    'unity_project open path must be the absolute path of a Unity project folder.',
  ],
  [
    'unity create in a folder',
    { kind: 'unity.project', action: 'create', name: 'Racer', path: '/Volumes/Games' },
    null,
  ],
  [
    'unity create in a share root',
    { kind: 'unity.project', action: 'create', name: 'Racer', path: '\\\\server\\share' },
    CREATE_PARENT_SENTENCE('unity_project'),
  ],
  [
    'unity create in /home',
    { kind: 'unity.project', action: 'create', name: 'Racer', path: '/home' },
    CREATE_PARENT_SENTENCE('unity_project'),
  ],
  ['blender select by path', { kind: 'blender.project', action: 'select', path: '/Volumes/Art/Ship' }, null],
  [
    'blender adopt by a relative path',
    { kind: 'blender.project', action: 'adopt', path: 'Art/Ship' },
    'blender_project adopt path must be the absolute path of a project folder.',
  ],
  [
    'blender create in a folder',
    { kind: 'blender.project', action: 'create', name: 'Ship', path: '/Volumes/Art' },
    null,
  ],
  [
    'blender create in a home folder',
    { kind: 'blender.project', action: 'create', name: 'Ship', path: 'C:\\Users\\me' },
    CREATE_PARENT_SENTENCE('blender_project'),
  ],
];

describe('validateOperation — open-anywhere paths', () => {
  it.each(OPEN_ANYWHERE_VALIDATE_CASES)('%s', (_name, op, sentence) => {
    expect(validateOperation(op as unknown as BridgeOperation)).toBe(sentence);
  });
});

/*
 * companion-project-locations — the project a job runs in (`target`), checked before everything else. The helper's
 * `tests/bridge-policy.test.js` carries the same rows — change both tables together.
 */
const MISSING = 'This job does not say which project to run in — name the project, or open or create one first.';
const SCRIPT = { kind: 'blender.script', source: 'x', inputs: [], outputs: [], timeoutSeconds: 60 };
const UNITY_CLI = { kind: 'unity.cli', args: ['editors', 'list'] };
const inProject = (engine: string, project = 'Kart') => ({ target: { engine, project } });

const TARGET_CASES: Array<[string, Record<string, unknown>, string | null]> = [
  ['unity.list in a Unity project', { kind: 'unity.list', ...inProject('unity') }, null],
  ['unity.list in "<folder>/<name>"', { kind: 'unity.list', ...inProject('unity', 'Archive/Kart') }, null],
  ['unity.list without a target', { kind: 'unity.list' }, MISSING],
  ['devserver.status without a target', { kind: 'devserver.status' }, MISSING],
  ['unreal.package without a target', { kind: 'unreal.package' }, MISSING],
  [
    'unreal.package to publish, with mobile',
    { kind: 'unreal.package', release: true, mobile: true, ...inProject('unreal') },
    null,
  ],
  [
    'unreal.package with a release that is not a boolean',
    { kind: 'unreal.package', release: 'yes', ...inProject('unreal') },
    'unreal_package release must be true or false.',
  ],
  [
    'unreal.package with mobile that is not a boolean',
    { kind: 'unreal.package', mobile: 1, ...inProject('unreal') },
    'unreal_package mobile must be true or false.',
  ],
  ['unreal.project status without a target', { kind: 'unreal.project', action: 'status' }, MISSING],
  ['blender.serve without a target', { kind: 'blender.serve', action: 'start' }, MISSING],
  ['blender.script without a target', SCRIPT, MISSING],
  ['a target without a project', { kind: 'unity.list', target: { engine: 'unity' } }, MISSING],
  ['a target with an empty project', { kind: 'unity.list', ...inProject('unity', '') }, MISSING],
  ['a target with an unknown engine', { kind: 'unity.list', ...inProject('godot') }, MISSING],
  ['a target that is a name only', { kind: 'unity.list', target: 'Kart' }, MISSING],
  [
    'unity.list in a Blender project',
    { kind: 'unity.list', ...inProject('blender') },
    'This job runs in a Unity project, not in a Blender project.',
  ],
  [
    'unreal.serve in a Unity project',
    { kind: 'unreal.serve', action: 'start', ...inProject('unity') },
    'This job runs in an Unreal project, not in a Unity project.',
  ],
  [
    'a path in the target',
    { kind: 'unity.list', ...inProject('unity', '/Users/me/Kart') },
    'There is no Unity project named "/Users/me/Kart" that the bridge knows — open it once by its path, or create it.',
  ],
  [
    'a climbing path in the target',
    { kind: 'unreal.package', ...inProject('unreal', '../Arena') },
    'There is no Unreal project named "../Arena" that the bridge knows — open it once by its path, or create it.',
  ],
  ['blender.script in a Unity project', { ...SCRIPT, ...inProject('unity') }, null],
  ['blender.script in an Unreal project', { ...SCRIPT, ...inProject('unreal') }, null],
  ['blender.script in a Blender project', { ...SCRIPT, ...inProject('blender') }, null],
  ['unity.cli without a target', UNITY_CLI, null],
  [
    'unity.cli in a Blender project',
    { ...UNITY_CLI, ...inProject('blender') },
    'This job runs in a Unity project, not in a Blender project.',
  ],
  ['the jobs that find or add a project name none', { kind: 'unreal.project', action: 'list' }, null],
  [
    'unreal.editor takeover names an open editor instead',
    { kind: 'unreal.editor', action: 'takeover', name: 'Arena' },
    null,
  ],
];

describe('validateOperation — the project a job runs in', () => {
  it.each(TARGET_CASES)('%s', (_name, op, sentence) => {
    expect(validateOperation(op as unknown as BridgeOperation)).toBe(sentence);
  });
});
