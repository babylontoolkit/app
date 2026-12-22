import { describe, expect, it } from 'vitest';
import { describeUnity, unityStateLine, unityStateOf } from './unity-editors';

const unityCli = { path: 'unity', version: '1.4.0' };
const WEB = { version: '6000.7.1f1', web: true };
const NO_WEB = { version: '6000.5.10f1', web: false };

describe('unityStateOf', () => {
  it('needs the command-line tool and an editor', () => {
    expect(unityStateOf(undefined)).toBe('no-cli');
    expect(unityStateOf({ unityEditors: [WEB] })).toBe('no-cli');
    expect(unityStateOf({ unityCli, unityEditors: [] })).toBe('no-editor');
    expect(unityStateOf({ unityCli, unityEditors: [NO_WEB, WEB] })).toBe('ready');
  });

  it('an older helper that reports no editors is unknown, never "none"', () => {
    expect(unityStateOf({ unityCli })).toBe('unknown-editors');
  });

  it('web builds need Web Build Support and Unity 6', () => {
    expect(unityStateOf({ unityCli, unityEditors: [NO_WEB] })).toBe('no-web');
    expect(unityStateOf({ unityCli, unityEditors: [{ version: '2022.3.50f1', web: true }] })).toBe('no-web');
  });
});

describe('describeUnity', () => {
  it("gives the computer's own install command for a missing tool, and none before the first hello", () => {
    expect(describeUnity({ os: 'win32' })[0].warning).toContain('install.ps1');
    expect(describeUnity({ os: 'darwin' })[0].warning).toContain('install.sh');
    expect(describeUnity(undefined)[0].warning).toBeUndefined();
  });

  it('adds an editor row only when the editors are known', () => {
    expect(describeUnity({ unityCli })).toHaveLength(1);
    expect(describeUnity({ unityCli, unityEditors: [] })[1].tone).toBe('missing');
    expect(describeUnity({ unityCli, unityEditors: [NO_WEB] })[1].tone).toBe('warning');
    expect(describeUnity({ unityCli, unityEditors: [WEB] })[1].tone).toBe('ready');
  });
});

describe('unityStateLine', () => {
  it('tells the AI what the user must install first', () => {
    expect(unityStateLine({ unityCli, unityEditors: [] })).toContain('installs one from the Unity Hub');
    expect(unityStateLine({ unityCli, unityEditors: [NO_WEB] })).toContain('before the first web build');
    expect(unityStateLine({ unityCli })).toBe('Unity CLI 1.4.0.');
  });
});
