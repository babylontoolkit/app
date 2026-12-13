import { describe, expect, it } from 'vitest';
import { consentTarget, describeOperation, MAX_OPERATION_TEXT } from './describe';

describe('describeOperation — the exact operation a consent prompt shows (T25 step 4)', () => {
  it('unity.cli → unity <args…>, not the tool label', () => {
    expect(describeOperation({ kind: 'unity.cli', args: ['projects', 'clean'] })).toBe('unity projects clean');
    expect(describeOperation({ kind: 'unity.cli', args: ['install', '6000.5.10f1', '--module', 'webgl'] })).toBe(
      'unity install 6000.5.10f1 --module webgl',
    );
  });

  it('unity.command → unity command <name> --k v …, with the parameters (strings bare or quoted, others as JSON)', () => {
    expect(
      describeOperation({
        kind: 'unity.command',
        name: 'delete_gameobject',
        params: { target: '/Level/Old Crate', includeChildren: true, ids: [1, 2] },
      }),
    ).toBe('unity command delete_gameobject --target "/Level/Old Crate" --includeChildren true --ids [1,2]');
    expect(describeOperation({ kind: 'unity.command', name: 'save_all', params: {} })).toBe('unity command save_all');
  });

  it('a long rendering is cut at ~200 characters with an ellipsis', () => {
    const text = describeOperation({ kind: 'unity.command', name: 'set_text', params: { text: 'x'.repeat(500) } });

    expect(text.length).toBe(MAX_OPERATION_TEXT);
    expect(text.startsWith('unity command set_text --text ')).toBe(true);
    expect(text.endsWith('…')).toBe(true);
  });

  it('scripts → the entry and the first line of the source', () => {
    expect(
      describeOperation({ kind: 'unity.script', entry: 'Fix.Run', source: '\n  using UnityEditor;\nclass Fix {}' }),
    ).toBe('C# script Fix.Run\nusing UnityEditor;');
    expect(
      describeOperation({
        kind: 'blender.script',
        source: 'import bpy\nbpy.ops.wm.save()',
        inputs: [],
        outputs: [],
        timeoutSeconds: 60,
      }),
    ).toBe('Blender script\nimport bpy');
  });
});

describe('describeOperation — a project opened by its path or created in a folder shows where', () => {
  it.each([
    [
      { kind: 'unity.project', action: 'open', path: '/Volumes/Games/Racer' },
      'open Unity project /Volumes/Games/Racer',
    ],
    [
      { kind: 'unreal.project', action: 'create', name: 'Arena', path: '/Volumes/Games' },
      'create Unreal project Arena in /Volumes/Games',
    ],
    [
      { kind: 'blender.project', action: 'adopt', path: '/Volumes/My Art/Ship' },
      'adopt Blender project "/Volumes/My Art/Ship"',
    ],
    [{ kind: 'unity.project', action: 'list' }, 'list Unity projects'],
  ] as const)('%o → %s', (operation, text) => {
    expect(describeOperation(operation)).toBe(text);
  });
});

describe('describeOperation — the place the user approves is never cut', () => {
  const FOLDER = `/Users/me/${'Games-and-more/'.repeat(60)}Other`;

  it.each([
    [{ kind: 'unity.project', action: 'open', path: FOLDER }, `open Unity project ${FOLDER}`],
    [{ kind: 'blender.project', action: 'adopt', path: FOLDER }, `adopt Blender project ${FOLDER}`],
    [
      { kind: 'unreal.project', action: 'open', path: `${FOLDER}/Arena.uproject` },
      `open Unreal project ${FOLDER}/Arena.uproject`,
    ],
    [
      { kind: 'unity.project', action: 'create', name: 'Racer', path: FOLDER },
      `create Unity project Racer in ${FOLDER}`,
    ],
  ] as const)('a path of hundreds of characters is whole: %#', (operation, text) => {
    expect(text.length).toBeGreaterThan(MAX_OPERATION_TEXT);
    expect(describeOperation(operation)).toBe(text);
  });

  it('a takeover that names the project by its path shows the path, whole', () => {
    const path = `${FOLDER}/Arena.uproject`;

    expect(describeOperation({ kind: 'unreal.editor', action: 'takeover', name: 'Arena', path })).toContain(
      `Take over Arena (${path}) that you have open in Unreal Editor`,
    );
    expect(describeOperation({ kind: 'unreal.editor', action: 'takeover', path })).toContain(
      `Take over the Unreal project (${path}) that you have open`,
    );
  });

  it('a name pads nothing out of view: it is cut, the folder after it is not', () => {
    const text = describeOperation({ kind: 'blender.project', action: 'create', name: 'A'.repeat(900), path: FOLDER });

    expect(text).toMatch(/^create Blender project A{119}… in /);
    expect(text.endsWith(FOLDER)).toBe(true);
  });
});

describe('consentTarget — the project a consent prompt names', () => {
  it('is the project the operation works in, whatever its engine', () => {
    expect(
      consentTarget(
        { kind: 'unity.command', name: 'delete_x', params: {}, target: { engine: 'unity', project: 'Archive/Kart' } },
        'Studio Mac',
      ),
    ).toBe('Unity project Archive/Kart');
  });

  it('is the project an operation opens or creates, else the computer', () => {
    expect(consentTarget({ kind: 'blender.project', action: 'adopt', name: 'Ship' }, 'Studio Mac')).toBe(
      'Blender project Ship',
    );
    expect(consentTarget({ kind: 'unity.cli', args: ['install', '6000.5.10f1'] }, 'Studio Mac')).toBe('Studio Mac');
  });
});
