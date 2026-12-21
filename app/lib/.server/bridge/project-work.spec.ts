/**
 * Which Unity Editor commands tie a project to a game (SPEC §4.17): a command is judged by its Unity Pipeline 1.1.0
 * verb, after a 0.x name is normalised, and a `job batch` by the commands inside it.
 */
import { describe, expect, it } from 'vitest';
import type { BridgeOperation } from '~/lib/bridge/protocol';
import { isProjectWork } from './project-work';

/**
 * A `unity.command` operation.
 * @param name - The command name, 1.x or 0.x.
 * @param params - Its parameters.
 * @returns The operation.
 */
function unityCommand(name: string, params: Record<string, unknown> = {}): BridgeOperation {
  return { kind: 'unity.command', name, params };
}

describe('isProjectWork — unity.command (Unity Pipeline 1.1.0 names)', () => {
  it.each(['editor status', 'package status', 'capture game_view', 'job wait'])('%s → not work', (name) => {
    expect(isProjectWork(unityCommand(name))).toBe(false);
  });

  it.each([
    'scene get_hierarchy',
    'gameobject find',
    'build.target list',
    'editor search',
    'job wait_status',
    'capture scene_view',
    'bt devserver_status',
  ])('the read-only %s → not work', (name) => {
    expect(isProjectWork(unityCommand(name))).toBe(false);
  });

  it('gameobject create → work', () => {
    expect(isProjectWork(unityCommand('gameobject create'))).toBe(true);
  });

  it.each(['component set_properties', 'editor save_all', 'bt export_level', 'console clear'])('%s → work', (name) => {
    expect(isProjectWork(unityCommand(name))).toBe(true);
  });

  it('a 0.x name is judged by its 1.x name', () => {
    expect(isProjectWork(unityCommand('editor_status'))).toBe(false);
    expect(isProjectWork(unityCommand('screenshot', { view: 'scene' }))).toBe(false);
    expect(isProjectWork(unityCommand('create_gameobject'))).toBe(true);
  });

  it('job batch with an inner gameobject delete → work', () => {
    const operations = [
      { command: 'scene get_hierarchy', params: {} },
      { command: 'gameobject delete', params: { target: 'Player' } },
    ];

    expect(isProjectWork(unityCommand('job batch', { operations }))).toBe(true);
  });

  it('job batch whose every inner command is read-only → not work', () => {
    const operations = [{ command: 'editor status' }, { command: 'capture game_view', params: {} }];

    expect(isProjectWork(unityCommand('job batch', { operations }))).toBe(false);
  });

  it("the legacy batch with commands in the bridge's shape is judged the same way", () => {
    expect(isProjectWork(unityCommand('batch', { commands: [{ name: 'get_scene_hierarchy' }] }))).toBe(false);
    expect(isProjectWork(unityCommand('batch', { commands: [{ name: 'delete_gameobject' }] }))).toBe(true);
  });

  it('a batch without a list, or with an entry that names no command, counts as work', () => {
    expect(isProjectWork(unityCommand('job batch'))).toBe(true);
    expect(isProjectWork(unityCommand('job batch', { operations: [{ params: {} }] }))).toBe(true);
  });
});
