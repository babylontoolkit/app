/**
 * Going back to a checkpoint (SPEC §4.12), with the real store, the real history and the real folder writer. Only the
 * sandbox and the disk are doubles, and both hold real bytes.
 *
 * What matters is what is on the DISK afterwards: undo is only true if the user's own files are back.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileEntryFromBuffer } from '~/lib/binary/binary-files';
import { ProjectFolder } from '~/lib/local-project/fsa-store';
import { MemoryDirectory } from '~/lib/local-project/memory-directory';
import { LocalMirror } from '~/lib/local-project/mirror';
import { UndoHistory } from '~/lib/local-project/undo-history';

const WORKDIR = '/home/project';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xfe, 0xff]);

const workspace = new Map<string, Uint8Array>();
const unreadable = new Set<string>();
const written: string[] = [];

let directory: MemoryDirectory;
let history: UndoHistory;
let mirror: LocalMirror;
let workbenchStore: typeof import('~/lib/stores/workbench').workbenchStore;
let checkpoints: typeof import('./checkpoints');

const { fs } = vi.hoisted(() => ({ fs: {} as any }));

vi.mock('~/lib/sandbox', () => ({
  sandbox: Promise.resolve({
    workdir: '/home/project',
    fs,
    watchPaths: () => () => undefined,
    onServerReady: () => undefined,
    onPort: () => undefined,
  }),
  SANDBOX_PROVIDER: 'nodepod',
  SANDBOX_OUTLIVES_SESSION: false,
}));
vi.mock('~/lib/persistence/useChatHistory', () => ({
  projectId: { get: () => 'prj_1' },
  unsavedWork: { set: () => undefined },
  description: { get: () => undefined, set: () => undefined, subscribe: () => () => undefined },
}));
vi.mock('~/lib/local-project', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/local-project')>()),
  openUndoHistory: async () => history,
}));

const changed = (type: string, rel: string) => mirror.accept([{ type, path: `${WORKDIR}/${rel}` } as any]);

Object.assign(fs, {
  readFile: async (rel: string) => {
    const bytes = workspace.get(rel);

    if (!bytes || unreadable.has(rel)) {
      throw new Error(`ENOENT ${rel}`);
    }

    return bytes;
  },
  writeFile: async (rel: string, data: string | Uint8Array) => {
    written.push(rel);
    workspace.set(rel, typeof data === 'string' ? new TextEncoder().encode(data) : data);
    changed('change', rel);
  },
  mkdir: async () => undefined,
  readdir: async () => [],
  rm: async (rel: string) => {
    workspace.delete(rel);
    changed('remove_file', rel);
  },
});

/** Change files the way a build does: in the sandbox and in the store's file map. `null` deletes. */
async function change(files: Record<string, string | Uint8Array | null>) {
  for (const [rel, content] of Object.entries(files)) {
    const key = `${WORKDIR}/${rel}`;

    if (content === null) {
      await fs.rm(rel);
      workbenchStore.files.setKey(key, undefined);
    } else {
      await fs.writeFile(rel, content);
      workbenchStore.files.setKey(key, fileEntryFromBuffer(workspace.get(rel)!));
    }
  }

  await mirror.drain();
}

async function checkpoint(label: string, messageId?: string) {
  const photo = await checkpoints.photographProject('prj_1');

  if (photo.kind !== 'ok') {
    throw new Error(photo.detail);
  }

  return checkpoints.createCheckpoint({ projectId: 'prj_1', photo: photo.files, label, messageId });
}

async function goBackTo(id: string) {
  written.length = 0;

  const result = await checkpoints.restoreCheckpoint('prj_1', id);

  await mirror.drain();

  return result;
}

/** The user's own files on the disk. */
const onDisk = () =>
  Object.fromEntries(
    directory
      .paths()
      .filter((path) => !path.startsWith('.btk/'))
      .map((path) => [path, directory.text(path)]),
  );

beforeAll(async () => {
  ({ workbenchStore } = await import('~/lib/stores/workbench'));
  checkpoints = await import('./checkpoints');
});

beforeEach(async () => {
  let now = Date.now() - 3_600_000;

  directory = new MemoryDirectory('kart', () => ++now);
  workspace.clear();
  unreadable.clear();
  workbenchStore.files.set({});

  const folder = new ProjectFolder(directory, { isExcludedDir: () => false });

  history = await UndoHistory.open(folder);
  mirror = new LocalMirror({
    sandbox: { workdir: WORKDIR, watchPaths: () => () => undefined, fs } as any,
    folder,
    history,
    excludeGlobs: [],
    isRestoreInFlight: () => false,
    onStatus: () => undefined,
    setTimer: () => undefined,
  });

  await change({ 'src/kart.ts': 'speed = 10', 'src/track.ts': 'laps = 3', 'public/car.png': PNG });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('going back', () => {
  it('puts back what was changed, deleted and added, and touches nothing else', async () => {
    const before = await checkpoint('before');
    const project = onDisk();

    await change({ 'src/kart.ts': 'speed = 99', 'public/car.png': null, 'src/boost.ts': 'new' });
    await checkpoint('after');

    expect(await goBackTo(before.id)).toEqual({ missing: [] });

    expect(onDisk()).toEqual(project);
    expect(directory.file('public/car.png')!.bytes).toEqual(PNG);
    expect(written.sort()).toEqual(['public/car.png', 'src/kart.ts']);
    expect(workbenchStore.files.get()[`${WORKDIR}/src/boost.ts`]).toBeUndefined();
  });

  it('goes forward again to where the user was, without asking them to save first', async () => {
    const before = await checkpoint('before');

    await change({ 'src/kart.ts': 'speed = 99', 'src/boost.ts': 'new' });

    const project = onDisk();

    await goBackTo(before.id);

    const undone = (await checkpoints.listCheckpoints('prj_1')).find(({ label }) => label === 'Before restore');

    await goBackTo(undone!.id);
    expect(onDisk()).toEqual(project);
  });

  /* `restoreFiles` ignores an empty map, and here there is no file to write back. */
  it('deletes the added file also when that is the only difference', async () => {
    const before = await checkpoint('before');

    await change({ 'src/boost.ts': 'new' });
    await goBackTo(before.id);

    expect(Object.keys(onDisk()).sort()).toEqual(['public/car.png', 'src/kart.ts', 'src/track.ts']);
  });

  it('stands on the checkpoint it went back to, with its message', async () => {
    const before = await checkpoint('before', 'msg_1');

    await change({ 'src/kart.ts': 'speed = 99' });
    await checkpoint('after', 'msg_2');
    await goBackTo(before.id);

    expect(await checkpoints.readCurrentCheckpoint('prj_1')).toMatchObject({ id: before.id, messageId: 'msg_1' });
  });

  it('says which file it could not put back, and leaves that file as it is', async () => {
    const before = await checkpoint('before');

    // Another program, while the project was closed: nothing could keep the earlier version.
    await directory.put('src/kart.ts', 'edited elsewhere');
    workspace.set('src/kart.ts', new TextEncoder().encode('edited elsewhere'));
    workbenchStore.files.setKey(`${WORKDIR}/src/kart.ts`, fileEntryFromBuffer(workspace.get('src/kart.ts')!));
    await change({ 'src/track.ts': 'laps = 5' });

    expect(await goBackTo(before.id)).toEqual({ missing: ['src/kart.ts'] });
    expect(onDisk()).toMatchObject({ 'src/kart.ts': 'edited elsewhere', 'src/track.ts': 'laps = 3' });
  });
});

describe('when it cannot be done', () => {
  it('changes nothing if the present files cannot be kept first', async () => {
    const before = await checkpoint('before');

    await change({ 'src/kart.ts': 'speed = 99' });

    const project = onDisk();

    unreadable.add('public/car.png');

    // The retries wait on the clock, the hashing in between does not.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    let failure: Error | undefined;

    void checkpoints.restoreCheckpoint('prj_1', before.id).catch((error) => (failure = error));

    while (!failure) {
      await vi.advanceTimersByTimeAsync(500);
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(failure.message).toContain('nothing was changed');
    expect(onDisk()).toEqual(project);
    expect(await checkpoints.listCheckpoints('prj_1')).toHaveLength(1);
  });

  it('says so when the checkpoint is gone', async () => {
    await expect(checkpoints.restoreCheckpoint('prj_1', 'nope')).rejects.toBeInstanceOf(
      checkpoints.CheckpointGoneError,
    );
  });
});
