/**
 * Which copy of the project gets mounted (SPEC §4.5.4b, §4.5.4d, §4.13).
 *
 * The project's folder is the project, so it wins whenever it is there. Every case below is a way to lose
 * someone's game, or to tell them something false about their repository, without an error message:
 *
 *   - this browser's old checkpoint mounted over a folder that has moved on;
 *   - "your work is saved" said about work the repository does not have;
 *   - a divergence decided for the user. §4.13 forbids the platform ever merging or choosing.
 */
import { describe, expect, it } from 'vitest';
import { decideLiveSandboxIsTruth, selectMountSource, type MountFacts } from './mount-source';

/** A linked project sitting exactly where it was last saved. Each test perturbs one fact. */
const inSync: MountFacts = {
  hasLocalDir: true,
  linked: true,
  lastSyncedCommitSha: 'abc123',
  remoteHead: 'abc123',
  localSeq: 5,
  syncedSeq: 5,
};

describe('the folder is the project', () => {
  it.each([
    ['in sync', inSync],
    ['this browser holds no copy', { ...inSync, localSeq: undefined, syncedSeq: undefined }],
    ['this browser has newer checkpoints', { ...inSync, localSeq: 9 }],
    ['the repository moved', { ...inSync, remoteHead: 'def456' }],
    ['the repository cannot be reached', { ...inSync, remoteHead: undefined }],
    ['the project is not linked', { hasLocalDir: true, linked: false }],
  ])('mounts the folder when %s', (_situation, facts: MountFacts) => {
    expect(selectMountSource(facts).source).toBe('disk');
  });

  it('uses this browser’s copy only while there is no folder', () => {
    expect(selectMountSource({ hasLocalDir: false, linked: false, localSeq: 3 })).toEqual({
      source: 'local',
      unsavedWork: true,
    });
  });

  /** Sequence 0 is the creation checkpoint. Read as "nothing", a project just made would open empty. */
  it('counts checkpoint 0 as a copy', () => {
    expect(selectMountSource({ hasLocalDir: false, linked: false, localSeq: 0 }).source).toBe('local');
  });

  it('mounts nothing when neither holds anything', () => {
    expect(selectMountSource({ hasLocalDir: false, linked: false })).toEqual({ source: 'empty' });
  });
});

describe('what the user is told about their repository', () => {
  it('a project at the commit it last agreed with has nothing unsaved', () => {
    expect(selectMountSource(inSync)).toEqual({ source: 'disk', unsavedWork: false });
  });

  it('checkpoints after the last save are work the repository does not have', () => {
    expect(selectMountSource({ ...inSync, localSeq: 6 })).toEqual({ source: 'disk', unsavedWork: true });
  });

  it('checkpoints that were never saved are too', () => {
    expect(selectMountSource({ ...inSync, localSeq: 0, syncedSeq: undefined })).toEqual({
      source: 'disk',
      unsavedWork: true,
    });
  });

  it('an unlinked project is always unsaved in that sense', () => {
    expect(selectMountSource({ ...inSync, linked: false })).toEqual({ source: 'disk', unsavedWork: true });
  });

  it('a branch with no commits holds nothing, so everything is unsaved', () => {
    expect(selectMountSource({ ...inSync, remoteHead: null })).toEqual({ source: 'disk', unsavedWork: true });
  });

  /** "We could not ask" is not "there is nothing there": offline, a saved project still reads as saved. */
  it('a repository that cannot be reached changes nothing about what is known', () => {
    expect(selectMountSource({ ...inSync, remoteHead: undefined })).toEqual({ source: 'disk', unsavedWork: false });
  });
});

describe('divergence — the user chooses, never the platform', () => {
  it('is reported when the repository moved and there is unsaved work', () => {
    expect(selectMountSource({ ...inSync, remoteHead: 'def456', localSeq: 6 })).toEqual({
      source: 'disk',
      unsavedWork: true,
      divergedFrom: 'def456',
    });
  });

  /** Nothing is at stake: the user can pull whenever they like. */
  it('is not reported when only the repository moved', () => {
    expect(selectMountSource({ ...inSync, remoteHead: 'def456' })).not.toHaveProperty('divergedFrom');
  });

  it('is not reported when only this project moved', () => {
    expect(selectMountSource({ ...inSync, localSeq: 6 })).not.toHaveProperty('divergedFrom');
  });

  it('is not reported when the repository could not be reached', () => {
    expect(selectMountSource({ ...inSync, remoteHead: undefined, localSeq: 6 })).not.toHaveProperty('divergedFrom');
  });
});

describe('when a sandbox that came back with its files outranks the copy here', () => {
  const resumed = { bootRestoredFilesystem: true, identity: 'match', source: 'local' } as const;

  it('outranks this browser’s checkpoint, which is older', () => {
    expect(decideLiveSandboxIsTruth(resumed)).toBe(true);
  });

  /** A sandbox from before the sentinel makes no claim, and silence is not an accusation. */
  it('also when the sandbox does not say whose it is', () => {
    expect(decideLiveSandboxIsTruth({ ...resumed, identity: 'unknown' })).toBe(true);
  });

  it('never when it says it belongs to another project', () => {
    expect(decideLiveSandboxIsTruth({ ...resumed, identity: 'mismatch' })).toBe(false);
  });

  it('never when the sandbox started empty', () => {
    expect(decideLiveSandboxIsTruth({ ...resumed, bootRestoredFilesystem: false })).toBe(false);
  });

  it.each(['disk', 'empty'] as const)('never over %s', (source) => {
    expect(decideLiveSandboxIsTruth({ ...resumed, source })).toBe(false);
  });
});
