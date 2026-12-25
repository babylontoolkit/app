/**
 * The undo history in the project's folder (SPEC §4.12): only what changed is stored, and everything a checkpoint names
 * can be read back. The disk is `MemoryDirectory`, which really replaces and deletes bytes, and the mirror is the real
 * one, because "the old version is kept before it is replaced" is a property of the two together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saving } from '~/config/saving';
import type { SandboxWatchEvent } from '~/lib/sandbox/types';
import { applyExternalChanges } from './external-changes';
import { ProjectFolder } from './fsa-store';
import { MemoryDirectory } from './memory-directory';
import { LocalMirror } from './mirror';
import { UndoHistory, type ProjectPhoto } from './undo-history';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xfe, 0xff]);
const text = (bytes: Uint8Array | undefined) => bytes && new TextDecoder().decode(bytes);

/** A project open in the workspace: a sandbox, its folder, the mirror between them, and the history. */
async function openProject(directory: MemoryDirectory, files: Record<string, string | Uint8Array>) {
  const folder = new ProjectFolder(directory, { isExcludedDir: () => false });
  const workspace = new Map<string, Uint8Array>();
  const history = await UndoHistory.open(folder);
  const sandbox = {
    workdir: '/home/project',
    watchPaths: () => () => undefined,
    fs: {
      readFile: async (rel: string) => {
        const bytes = workspace.get(rel);

        if (!bytes) {
          throw new Error(`ENOENT ${rel}`);
        }

        return bytes;
      },
      writeFile: async (rel: string, data: string | Uint8Array) => {
        workspace.set(rel, typeof data === 'string' ? new TextEncoder().encode(data) : data);
      },
      mkdir: async () => undefined,
      rm: async (rel: string) => void workspace.delete(rel),
    },
  } as any;
  const mirror = new LocalMirror({
    sandbox,
    folder,
    history,
    excludeGlobs: [],
    isRestoreInFlight: () => false,
    onStatus: () => undefined,
    setTimer: () => undefined,
  });

  const event = (type: SandboxWatchEvent['type'], rel: string) =>
    mirror.accept([{ type, path: `/home/project/${rel}` } as SandboxWatchEvent]);

  const project = {
    folder,
    history,
    workspace,

    /** Change a file in the workspace. It reaches the disk with the next `save`. */
    edit: async (rel: string, content: string | Uint8Array) => {
      await sandbox.fs.writeFile(rel, content);
      event('change', rel);
    },
    remove: (rel: string) => {
      for (const path of [...workspace.keys()]) {
        if (path === rel || path.startsWith(`${rel}/`)) {
          workspace.delete(path);
        }
      }

      event('remove_file', rel);
    },
    save: () => mirror.drain(),
    readOutsideEdits: () => applyExternalChanges({ folder, mirror, sandbox, history }),
    photograph: () =>
      history.photograph({ files: [...workspace.keys()], folders: [], read: (rel) => sandbox.fs.readFile(rel) }),
    checkpoint: async (label: string, kind?: 'top-up') => history.add(await project.photograph(), { label, kind }),
    textAt: async (id: string, rel: string) => {
      const photo = (await history.read(id)) as ProjectPhoto;

      return text(await history.readVersion(rel, photo.files[rel]));
    },
  };

  for (const [rel, content] of Object.entries(files)) {
    await project.edit(rel, content);
  }

  await project.save();

  return project;
}

/** The stored file versions: what undo costs on the disk besides the lists. */
const storedVersions = (directory: MemoryDirectory) =>
  directory.paths().filter((path) => path.startsWith('.btk/history/files/'));

let directory: MemoryDirectory;

beforeEach(() => {
  let now = Date.now() - 3_600_000;

  directory = new MemoryDirectory('kart', () => ++now);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('only what changed is stored', () => {
  it('stores no file at all for a project that did not change', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one', 'public/car.png': PNG });

    await project.checkpoint('first');
    await project.checkpoint('second');

    expect(storedVersions(directory)).toEqual([]);
  });

  it('stores the old version of the one file that changed, and only that', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one', 'src/b.ts': 'b', 'public/car.png': PNG });
    const before = await project.checkpoint('before');

    await project.edit('src/a.ts', 'two');
    await project.save();

    expect(storedVersions(directory)).toHaveLength(1);
    expect(await project.textAt(before.id, 'src/a.ts')).toBe('one');
    expect(directory.text('src/a.ts')).toBe('two');
  });

  it('stores nothing for changes no checkpoint has seen', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one' });

    await project.checkpoint('before');
    await project.edit('src/a.ts', 'two');
    await project.save();
    await project.edit('src/a.ts', 'three');
    await project.save();

    expect(storedVersions(directory)).toHaveLength(1);
  });

  it('never puts a version into the project itself', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one' });

    await project.checkpoint('before');
    await project.edit('src/a.ts', 'two');
    await project.save();

    expect(Object.keys((await project.folder.readTree({ withBytes: false })).index)).toEqual(['src/a.ts']);
    expect(directory.text('.btk/.gitignore')).toBe('*\n');
  });
});

describe('every version a checkpoint names can be read back', () => {
  it('keeps a deleted file, byte for byte', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one', 'public/car.png': PNG });
    const before = await project.checkpoint('before');

    project.remove('public/car.png');
    await project.save();

    const photo = (await project.history.read(before.id))!;

    expect(directory.file('public/car.png')).toBeUndefined();
    expect(await project.history.readVersion('public/car.png', photo.files['public/car.png'])).toEqual(PNG);
  });

  it('keeps every file of a deleted folder', async () => {
    const project = await openProject(directory, { 'src/x/a.ts': 'a', 'src/x/b.ts': 'b', 'src/xy.ts': 'other' });
    const before = await project.checkpoint('before');

    project.remove('src/x');
    await project.save();

    expect(await project.textAt(before.id, 'src/x/a.ts')).toBe('a');
    expect(await project.textAt(before.id, 'src/x/b.ts')).toBe('b');
    expect(storedVersions(directory)).toHaveLength(2);
  });

  it('keeps a version the disk never had, because the next change came first', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one' });

    await project.edit('src/a.ts', 'two');

    const middle = await project.checkpoint('middle');

    await project.edit('src/a.ts', 'three');
    await project.save();

    expect(await project.textAt(middle.id, 'src/a.ts')).toBe('two');
  });

  it('keeps the version before an edit made in another program', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one', 'src/b.ts': 'b' });
    const before = await project.checkpoint('before');

    await directory.put('src/a.ts', 'edited in VS Code');
    await (directory.children.get('src') as MemoryDirectory).removeEntry('b.ts');
    await project.readOutsideEdits();

    expect(text(project.workspace.get('src/a.ts'))).toBe('edited in VS Code');
    expect(await project.textAt(before.id, 'src/a.ts')).toBe('one');
    expect(await project.textAt(before.id, 'src/b.ts')).toBe('b');
  });

  it('answers "gone" for a file changed while the project was closed, never other bytes', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one' });
    const before = await project.checkpoint('before');

    await directory.put('src/a.ts', 'edited while closed');

    const reopened = await UndoHistory.open(project.folder);
    const photo = (await reopened.read(before.id))!;

    expect(await reopened.readVersion('src/a.ts', photo.files['src/a.ts'])).toBeUndefined();
  });

  it('still has everything after the project is closed and opened again', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one' });
    const before = await project.checkpoint('before');
    const reopened = await openProject(directory, { 'src/a.ts': 'two' });

    expect(await reopened.textAt(before.id, 'src/a.ts')).toBe('one');
    expect((await reopened.history.current())?.id).toBe(before.id);
  });

  it('refuses a photo with a file missing: undoing to it would delete that file', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one' });
    const source = {
      files: ['src/a.ts', 'havok.wasm'],
      folders: [],
      read: async () => Promise.reject(new Error('gone')),
    };

    await expect(project.history.photograph(source)).rejects.toThrow('gone');
    expect(await project.history.list()).toEqual([]);
  });

  it('writes the file even when its old version cannot be kept', async () => {
    const project = await openProject(directory, { 'src/a.ts': 'one' });

    await project.checkpoint('before');

    const open = vi.spyOn(project.folder, 'openDataFolder').mockRejectedValue(new Error('disk full'));

    await project.edit('src/a.ts', 'two');
    await project.save();
    open.mockRestore();

    expect(directory.text('src/a.ts')).toBe('two');
  });
});

describe('the order and the current checkpoint', () => {
  it('lists oldest first by seq, and stands on the newest', async () => {
    const project = await openProject(directory, { 'a.ts': '1' });

    await project.checkpoint('first');
    await project.edit('a.ts', '2');

    const second = await project.checkpoint('second');

    expect((await project.history.list()).map(({ label, seq }) => [label, seq])).toEqual([
      ['first', 0],
      ['second', 1],
    ]);
    expect(await project.history.current()).toMatchObject({ id: second.id, isNewest: true });
  });

  it('moves back without losing what came after, and the next one still gets a new seq', async () => {
    const project = await openProject(directory, { 'a.ts': '1' });
    const first = await project.checkpoint('first');

    await project.edit('a.ts', '2');
    await project.checkpoint('second');
    await project.history.standOn(first.id);

    expect(await project.history.current()).toMatchObject({ id: first.id, isNewest: false });
    await project.edit('a.ts', '3');
    expect((await project.checkpoint('third')).seq).toBe(2);
    expect(await project.history.list()).toHaveLength(3);
  });

  it('adds nothing for an unchanged project when asked not to', async () => {
    const project = await openProject(directory, { 'a.ts': '1' });
    const first = await project.checkpoint('first');

    await project.history.add(await project.photograph(), { label: 'opened' }, { unlessUnchanged: true });
    expect(await project.history.list()).toHaveLength(1);

    await project.edit('a.ts', '2');

    const changed = await project.history.add(
      await project.photograph(),
      { label: 'opened' },
      { unlessUnchanged: true },
    );

    expect(changed.id).not.toBe(first.id);
  });

  it('knows what was saved to the repository', async () => {
    const project = await openProject(directory, { 'a.ts': '1' });

    expect(await project.history.syncState()).toEqual({});
    await project.checkpoint('first');
    await project.history.markSynced();
    expect(await project.history.syncState()).toMatchObject({ localSeq: 0, syncedSeq: 0 });
    await project.edit('a.ts', '2');
    await project.checkpoint('second');
    expect(await project.history.syncState()).toMatchObject({ localSeq: 1, syncedSeq: 0 });
  });

  it('sees a checkpoint another tab has added, and keeps the versions it needs', async () => {
    const project = await openProject(directory, { 'a.ts': '1' });
    const otherTab = await UndoHistory.open(project.folder);
    const photo = await otherTab.photograph({
      files: ['a.ts'],
      folders: [],
      read: async () => new TextEncoder().encode('1'),
    });
    const theirs = await otherTab.add(photo, { label: 'theirs' });

    await project.edit('a.ts', '2');
    await project.save();

    expect((await project.history.list()).map(({ label }) => label)).toEqual(['theirs']);
    expect(await project.textAt(theirs.id, 'a.ts')).toBe('1');
  });
});

describe('rewriting a top-up', () => {
  it('replaces its files and keeps its place', async () => {
    const project = await openProject(directory, { 'a.ts': '1' });

    await project.checkpoint('turn');
    await project.edit('a.ts', '2');

    const topUp = await project.checkpoint('late', 'top-up');

    await project.edit('a.ts', '3');
    expect(await project.history.amend(topUp.id, await project.photograph())).toBe(true);
    await project.save();

    expect((await project.history.list()).map(({ id, seq }) => [id, seq])[1]).toEqual([topUp.id, 1]);
    expect(await project.textAt(topUp.id, 'a.ts')).toBe('3');
  });

  it('refuses a turn’s own checkpoint, one that is not the newest, and one the project no longer stands on', async () => {
    const project = await openProject(directory, { 'a.ts': '1' });
    const turn = await project.checkpoint('turn');

    expect(await project.history.amend(turn.id, await project.photograph())).toBe(false);

    const topUp = await project.checkpoint('late', 'top-up');

    await project.history.standOn(turn.id);
    expect(await project.history.amend(topUp.id, await project.photograph())).toBe(false);
    await project.history.standOn(topUp.id);
    await project.checkpoint('next turn');
    await project.history.standOn(topUp.id);
    expect(await project.history.amend(topUp.id, await project.photograph())).toBe(false);
  });
});

describe('the limits', () => {
  it('drops the oldest checkpoints, and the versions only they needed', async () => {
    const project = await openProject(directory, { 'a.ts': 'v0' });

    for (let i = 0; i < saving.undoHistoryVersions + 5; i++) {
      await project.checkpoint(`c${i}`);
      await project.edit('a.ts', `v${i + 1}`);
      await project.save();
    }

    await project.checkpoint('last');

    const kept = await project.history.list();

    expect(kept).toHaveLength(saving.undoHistoryVersions);
    expect(kept[0].label).toBe('c6');
    expect(storedVersions(directory)).toHaveLength(saving.undoHistoryVersions - 1);

    for (const checkpoint of kept.slice(0, -1)) {
      expect(await project.textAt(checkpoint.id, 'a.ts')).toBe(`v${checkpoint.label!.slice(1)}`);
    }
  });

  it('drops the oldest when the stored versions take too much space, never the current one', async () => {
    const limit = saving.undoHistoryMaxBytes;

    (saving as { undoHistoryMaxBytes: number }).undoHistoryMaxBytes = 250;

    try {
      const project = await openProject(directory, { 'a.bin': new Uint8Array(100).fill(0) });

      for (let i = 1; i <= 5; i++) {
        await project.checkpoint(`c${i}`);
        await project.edit('a.bin', new Uint8Array(100).fill(i));
        await project.save();
      }

      const last = await project.checkpoint('last');

      expect((await project.history.list()).map(({ label }) => label)).toEqual(['c4', 'c5', 'last']);
      expect((await project.history.current())?.id).toBe(last.id);
      expect(storedVersions(directory)).toHaveLength(2);
    } finally {
      (saving as { undoHistoryMaxBytes: number }).undoHistoryMaxBytes = limit;
    }
  });

  it('keeps the checkpoint that is about to be restored, however old', async () => {
    const project = await openProject(directory, { 'a.ts': 'v0' });
    const oldest = await project.checkpoint('oldest');

    for (let i = 1; i < saving.undoHistoryVersions; i++) {
      await project.edit('a.ts', `v${i}`);
      await project.checkpoint(`c${i}`);
    }

    await project.edit('a.ts', 'now');
    await project.save();
    await project.history.add(await project.photograph(), { label: 'Before restore' }, { keep: oldest.id });

    expect((await project.history.list())[0].id).toBe(oldest.id);
    expect(await project.textAt(oldest.id, 'a.ts')).toBe('v0');
  });
});

it('starts a new history when the index is damaged, and leaves the project alone', async () => {
  const project = await openProject(directory, { 'a.ts': '1' });

  await project.checkpoint('first');
  await directory.put('.btk/history/index.json', '{ broken');

  const reopened = await UndoHistory.open(project.folder);

  expect(await reopened.list()).toEqual([]);
  expect(directory.text('a.ts')).toBe('1');
});
