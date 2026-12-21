import { describe, expect, it } from 'vitest';
import * as pricing from './pricing';
import { isLongOperation } from './pricing';
import type { BridgeOperation } from './protocol';

const blender = (timeoutSeconds: number): BridgeOperation => ({
  kind: 'blender.script',
  source: 'x',
  inputs: [],
  outputs: [],
  timeoutSeconds,
});

const command = (name: string, params: Record<string, unknown> = {}): BridgeOperation => ({
  kind: 'unity.command',
  name,
  params,
});

/** Named cases 51–59 (unity-pipeline-1-1-bridge-migration): a title, the operation and whether it is long. */
const LONG_COMMAND_CASES: Array<[string, BridgeOperation, boolean]> = [
  ['bt export_level → long', command('bt export_level'), true],
  ['legacy bt_export_level → long', command('bt_export_level'), true],
  ['lighting bake → long', command('lighting bake'), true],
  ['legacy bake_lighting → long', command('bake_lighting'), true],
  ['script run → long', command('script run'), true],
  ['test run → long', command('test run'), true],
  ['editor status → ordinary', command('editor status'), false],
  [
    'job batch with an inner bt export_level → long',
    command('job batch', { operations: [{ command: 'gameobject create' }, { command: 'bt export_level' }] }),
    true,
  ],
  [
    'job batch of ordinary commands → ordinary',
    command('job batch', { operations: [{ command: 'gameobject create' }, { command: 'gameobject set_transform' }] }),
    false,
  ],
];

describe('isLongOperation — unity.command (Unity Pipeline 1.1.0 names)', () => {
  it.each(LONG_COMMAND_CASES)('%s', (_title, op, isLong) => {
    expect(isLongOperation(op)).toBe(isLong);
  });
});

describe('bridge long-operation classification', () => {
  it('list / devserver.status / editor status are not long', () => {
    expect(isLongOperation({ kind: 'unity.list' })).toBe(false);
    expect(isLongOperation({ kind: 'devserver.status' })).toBe(false);
    expect(isLongOperation({ kind: 'unity.editor', action: 'status' })).toBe(false);
  });

  it('unity.command set_transform is not long', () => {
    expect(isLongOperation({ kind: 'unity.command', name: 'set_transform', params: {} })).toBe(false);
  });

  it('unity.script is not long', () => {
    expect(isLongOperation({ kind: 'unity.script', source: 'x', entry: 'A.B' })).toBe(false);
  });

  it('bt_export_level is long', () => {
    expect(isLongOperation({ kind: 'unity.command', name: 'bt_export_level', params: {} })).toBe(true);
  });

  it('batch containing bake_lighting is long; a batch of short commands is not', () => {
    const op: BridgeOperation = {
      kind: 'unity.command',
      name: 'batch',
      params: { commands: [{ name: 'set_transform' }, { name: 'bake_lighting' }] },
    };
    expect(isLongOperation(op)).toBe(true);
    expect(
      isLongOperation({ kind: 'unity.command', name: 'batch', params: { commands: [{ name: 'set_transform' }] } }),
    ).toBe(false);
  });

  it("unity.cli ['test'] is long; ['status'] is not", () => {
    expect(isLongOperation({ kind: 'unity.cli', args: ['test'] })).toBe(true);
    expect(isLongOperation({ kind: 'unity.cli', args: ['status'] })).toBe(false);
  });

  it('blender.script timeout 60 is not long, timeout 600 is', () => {
    expect(isLongOperation(blender(60))).toBe(false);
    expect(isLongOperation(blender(600))).toBe(true);
  });

  it('blender.setup install/update are long; status is not', () => {
    expect(isLongOperation({ kind: 'blender.setup', action: 'install' })).toBe(true);
    expect(isLongOperation({ kind: 'blender.setup', action: 'update' })).toBe(true);
    expect(isLongOperation({ kind: 'blender.setup', action: 'status' })).toBe(false);
  });

  it('unity.project open/create are long; list is not', () => {
    expect(isLongOperation({ kind: 'unity.project', action: 'open', name: 'A' })).toBe(true);
    expect(isLongOperation({ kind: 'unity.project', action: 'create', name: 'A' })).toBe(true);
    expect(isLongOperation({ kind: 'unity.project', action: 'list' })).toBe(false);
  });

  it('carries no per-operation price (D53 — bridge operations are not billed separately)', () => {
    expect(Object.keys(pricing).sort()).toEqual(['LONG_CLI', 'LONG_COMMANDS', 'isLongOperation']);
  });
});
