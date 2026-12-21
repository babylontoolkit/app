/**
 * The Unity Pipeline 1.1.0 vocabulary: legacy command and parameter names normalised to 1.x. The titles are the
 * feature's named cases 60–69, word for word — the Desktop Agent's `tests/helper-vocabulary.test.js` carries the same.
 */
import { describe, expect, it } from 'vitest';
import { normalizeUnityCommand, splitCommandName } from './unity-command-names';

describe('normalizeUnityCommand', () => {
  it('normalizes eval_file', () => {
    expect(normalizeUnityCommand('eval_file', { file: 'Assets/a.cs' })).toEqual({
      name: 'script eval',
      params: { file: 'Assets/a.cs' },
      legacyName: 'eval_file',
    });
  });

  it('normalizes package_add', () => {
    expect(normalizeUnityCommand('package_add', { identifier: 'com.unity.cinemachine' })).toEqual({
      name: 'package add',
      params: { name: 'com.unity.cinemachine' },
      legacyName: 'package_add',
    });
  });

  it('normalizes capture_game_view save_path', () => {
    expect(normalizeUnityCommand('capture_game_view', { save_path: 'Shots/a.png' })).toEqual({
      name: 'capture game_view',
      params: { 'output-path': 'Shots/a.png' },
      legacyName: 'capture_game_view',
    });
  });

  it('normalizes screenshot view scene', () => {
    expect(normalizeUnityCommand('screenshot', { view: 'scene', output: 'a.png' })).toEqual({
      name: 'capture scene_view',
      params: { 'output-path': 'a.png' },
      legacyName: 'screenshot',
    });
  });

  it('normalizes timeout_ms', () => {
    expect(normalizeUnityCommand('script run', { file: 'B.cs', timeout_ms: 300000 })).toEqual({
      name: 'script run',
      params: { file: 'B.cs', timeout: 300 },
    });
  });

  it('explicit timeout wins', () => {
    expect(normalizeUnityCommand('script run', { timeout: 20, timeout_ms: 300000 }).params).toEqual({ timeout: 20 });
  });

  it('bt_ rule', () => {
    expect(normalizeUnityCommand('bt_export_level', {})).toEqual({
      name: 'bt export_level',
      params: {},
      legacyName: 'bt_export_level',
    });
    expect(normalizeUnityCommand('bt_some_future_command', {}).name).toBe('bt some_future_command');
  });

  it('1.x passes through', () => {
    expect(normalizeUnityCommand('editor status', {})).toEqual({ name: 'editor status', params: {} });
  });

  it('batch inner names', () => {
    const params = { commands: [{ name: 'delete_gameobject', params: { dry_run: true } }] };
    const sentParams = structuredClone(params);

    expect(normalizeUnityCommand('batch', params)).toEqual({
      name: 'job batch',
      params: { operations: [{ command: 'gameobject delete', params: { 'dry-run': true } }] },
      legacyName: 'batch',
    });
    expect(params).toEqual(sentParams);
  });

  it("two legacy keys for one 1.x key → the table's first wins", () => {
    expect(normalizeUnityCommand('capture_game_view', { save_path: 'a.png', output: 'b.png' }).params).toEqual({
      'output-path': 'b.png',
    });
  });

  it('splitCommandName', () => {
    expect(splitCommandName('editor.playmode start')).toEqual({ group: 'editor.playmode', verb: 'start' });
    expect(splitCommandName('delete_gameobject')).toEqual({ group: '', verb: 'delete_gameobject' });
  });
});
