/**
 * Moving the browser's old project copies into the projects' folders (SPEC §4.5.4d, §4.12).
 *
 * This deletes copies of a user's game, so what matters is what it does NOT delete, and that a checkpoint is in the
 * folder before it leaves the browser. It runs against `fake-indexeddb` and `MemoryDirectory`, which both hold real
 * bytes.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToBase64, type SerializedFileMap } from '~/lib/binary/binary-files';
import { saving } from '~/config/saving';
import { ProjectFolder } from '~/lib/local-project/fsa-store';
import { MemoryDirectory } from '~/lib/local-project/memory-directory';
import { PROJECT_DATA_FILE } from '~/lib/local-project/project-format';
import { UndoHistory } from '~/lib/local-project/undo-history';
import {
  browserCopiesMoved,
  deleteBrowserCopies,
  moveBrowserCopies,
  readProjectCopy,
  readProjectCopyState,
} from './browser-copies';
import { openDatabase, setMessages, setSnapshot } from './db';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xfe, 0xff]);

let db: IDBDatabase;
let rounds = 0;
let folders: Map<string, { directory: MemoryDirectory; folder: ProjectFolder }>;

const where = {
  findFolder: async (projectId: string) => folders.get(projectId)?.folder,
  openHistory: async (projectId: string) => UndoHistory.open(folders.get(projectId)!.folder),
};

const file = (content: string) => ({ type: 'file' as const, content, isBinary: false, size: content.length });
const project = (speed: string): SerializedFileMap => ({
  '/home/project/src': { type: 'folder' },
  '/home/project/src/kart.ts': file(speed),
  '/home/project/src/empty': { type: 'folder' },
  '/home/project/car.png': { type: 'file', content: bytesToBase64(PNG), isBinary: true, size: PNG.byteLength },
});

function put(store: string, row: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');

    tx.objectStore(store).put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function keys(store: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).getAllKeys();

    request.onsuccess = () => resolve(request.result as string[]);
    request.onerror = () => reject(request.error);
  });
}

interface OldCheckpoint {
  files: SerializedFileMap;
  label?: string;
  messageId?: string;
  kind?: 'top-up';
}

/** A history as the older version stored it: every checkpoint a whole project, the last one current. */
async function storeOldHistory(projectId: string, history: OldCheckpoint[], state: object = {}) {
  const round = rounds++;

  for (const [seq, checkpoint] of history.entries()) {
    await put('projectSnapshots', {
      id: `snp_${projectId}_${round}${String(seq).padStart(2, '0')}`,
      projectId,
      seq,
      createdAt: `2026-12-0${(seq % 9) + 1}T10:00:00.000Z`,
      ...checkpoint,
    });
  }

  await put('projectState', {
    projectId,
    currentSnapshotId: `snp_${projectId}_${round}${String(history.length - 1).padStart(2, '0')}`,
    nextSeq: history.length,
    ...state,
  });
}

async function giveFolder(projectId: string, files: Record<string, string>, data: object = {}) {
  const directory = new MemoryDirectory(projectId);

  for (const [path, content] of Object.entries(files)) {
    await directory.put(path, content);
  }

  await directory.put(
    `.btk/${PROJECT_DATA_FILE}`,
    JSON.stringify({ version: 1, projectId, name: 'Kart', templateId: 'kart', createdAt: '2026-12-01', ...data }),
  );
  folders.set(projectId, { directory, folder: new ProjectFolder(directory, { isExcludedDir: () => false }) });
}

const historyOf = (projectId: string) => where.openHistory(projectId);

async function textAt(history: UndoHistory, id: string, rel: string) {
  const bytes = await history.readVersion(rel, (await history.read(id))!.files[rel]);

  return bytes && new TextDecoder().decode(bytes);
}

/** Runs a worker's real code in this thread, from the text it is started with. */
class TextWorker {
  static open = 0;
  static mostOpen = 0;

  onmessage?: (event: { data: unknown }) => void;
  readonly #self = { postMessage: (data: unknown) => this.onmessage?.({ data }) } as {
    postMessage(data: unknown): void;
    onmessage?(event: { data: unknown }): void;
  };

  constructor(code: string) {
    // Only `self` exists for it besides the browser's own: anything it takes from this file or an import is missing.
    new Function('self', codeOf.get(code)!)(this.#self);
    TextWorker.mostOpen = Math.max(TextWorker.mostOpen, ++TextWorker.open);
  }

  postMessage(data: unknown) {
    this.#self.onmessage?.({ data });
  }

  terminate() {
    TextWorker.open--;
  }
}

const codeOf = new Map<string, string>();

vi.stubGlobal('Worker', TextWorker);
vi.stubGlobal(
  'Blob',
  class {
    constructor(readonly parts: string[]) {}
  },
);

URL.createObjectURL = (blob) => {
  codeOf.set(`blob:${codeOf.size}`, (blob as unknown as { parts: string[] }).parts.join(''));

  return `blob:${codeOf.size - 1}`;
};

beforeEach(async () => {
  TextWorker.mostOpen = 0;
  db = (await openDatabase())!;
  folders = new Map();
  rounds = 0;
});

afterEach(() => {
  expect(TextWorker.open, 'a worker that is not ended keeps a whole project in memory').toBe(0);
  vi.restoreAllMocks();
  db.close();
  indexedDB.deleteDatabase('boltHistory');
});

describe('a project with a folder', () => {
  beforeEach(async () => {
    await giveFolder('p1', { 'src/kart.ts': 'speed 3' });
    await storeOldHistory(
      'p1',
      [
        { files: project('speed 1'), label: 'Project created' },
        { files: project('speed 2'), messageId: 'msg_1' },
        { files: project('speed 3'), messageId: 'msg_1', label: 'Unsaved changes', kind: 'top-up' },
      ],
      { syncedSeq: 1 },
    );
  });

  it('gets every checkpoint in its folder, byte for byte and in order', async () => {
    await moveBrowserCopies(db, 'p1', where);

    const history = await historyOf('p1');
    const moved = await history.list();

    expect(moved.map(({ seq, label, messageId, kind }) => ({ seq, label, messageId, kind }))).toEqual([
      { seq: 0, label: 'Project created', messageId: undefined, kind: undefined },
      { seq: 1, label: undefined, messageId: 'msg_1', kind: undefined },
      { seq: 2, label: 'Unsaved changes', messageId: 'msg_1', kind: 'top-up' },
    ]);

    for (const [index, { id }] of moved.entries()) {
      const photo = (await history.read(id))!;

      expect(await textAt(history, id, 'src/kart.ts')).toBe(`speed ${index + 1}`);
      expect(await history.readVersion('car.png', photo.files['car.png'])).toEqual(PNG);
      expect(photo.folders).toContain('src/empty');
    }
  });

  it('stores a file that is the same in all of them once', async () => {
    await moveBrowserCopies(db, 'p1', where);

    const versions = folders
      .get('p1')!
      .directory.paths()
      .filter((path) => path.startsWith('.btk/history/files/'));

    // The picture and the two earlier speeds. The third speed is the project's own file.
    expect(versions).toHaveLength(3);
  });

  it('leaves nothing of the project in the browser, and keeps its chats', async () => {
    await setMessages(db, 'chat_1', [{ id: 'm', role: 'user', content: 'hi' } as any], 'chat-1', 'Chat', undefined, {
      projectId: 'p1',
    } as any);
    await setSnapshot(db, 'chat_1', { chatIndex: 'm', files: project('speed 1') as any });

    await moveBrowserCopies(db, 'p1', where);

    expect(await keys('projectSnapshots')).toEqual([]);
    expect(await keys('projectState')).toEqual([]);
    expect(await keys('snapshots')).toEqual([]);
    expect(await keys('chats')).toEqual(['chat_1']);
  });

  it('continues the numbering and remembers what the repository has', async () => {
    await moveBrowserCopies(db, 'p1', where);

    const history = await historyOf('p1');

    expect(await history.syncState()).toMatchObject({ syncedSeq: 1 });

    const next = await history.add(
      await history.photograph({ files: [], folders: [], read: async () => new Uint8Array() }),
      { label: 'next' },
    );

    expect(next.seq).toBe(3);
  });

  it('keeps the checkpoints made while the older ones were still in the browser, as the newest', async () => {
    const history = await historyOf('p1');
    const opened = await history.add(
      await history.photograph({ files: ['src/kart.ts'], folders: [], read: async () => new Uint8Array([1]) }),
      { label: 'Changed outside the app' },
    );

    await moveBrowserCopies(db, 'p1', { ...where, openHistory: async () => history });

    const labels = (await history.list()).map(({ label }) => label);

    expect(labels).toHaveLength(4);
    expect(labels.at(-1)).toBe('Changed outside the app');
    expect((await history.current())?.id).toBe(opened.id);
  });

  /* The local app and the live site are two browsers' worth of copies for one folder. */
  it('puts the copies of a second browser in front too, also when the first try was cut off', async () => {
    await moveBrowserCopies(db, 'p1', where);
    await storeOldHistory('p1', [
      { files: project('other 1') },
      { files: project('other 2') },
      { files: project('x') },
    ]);

    const history = await historyOf('p1');
    const insert = history.insert.bind(history);

    vi.spyOn(history, 'insert').mockImplementationOnce(insert).mockRejectedValueOnce(new Error('disk full'));
    await moveBrowserCopies(db, 'p1', { ...where, openHistory: async () => history });
    await moveBrowserCopies(db, 'p1', where);

    const moved = await historyOf('p1');

    expect(await Promise.all((await moved.list()).map(({ id }) => textAt(moved, id, 'src/kart.ts')))).toEqual([
      'other 1',
      'other 2',
      'x',
      'speed 1',
      'speed 2',
      'speed 3',
    ]);
    expect(await moved.syncState()).toMatchObject({ syncedSeq: 4 });
  });

  it('does not carry on the checkpoints that only opening the project made', async () => {
    await giveFolder('p2', { 'src/kart.ts': 'speed 2' });
    await storeOldHistory('p2', [
      { files: project('speed 1'), label: 'Loaded from disk' },
      { files: project('speed 1'), label: 'Loaded from disk' },
      { files: project('speed 2'), label: 'Loaded from disk' },
      { files: project('speed 2'), messageId: 'msg_1' },
    ]);
    await moveBrowserCopies(db, 'p2', where);

    expect((await (await historyOf('p2')).list()).map(({ seq }) => seq)).toEqual([0, 2, 3]);
  });
});

describe('🔴 what is not deleted', () => {
  const stays = async (projectId: string) =>
    expect((await readProjectCopy(db, projectId))?.files).toEqual(project('only copy'));

  it.each([
    ['has no folder on this computer', async () => undefined],
    ['has an empty folder', () => giveFolder('p1', {})],
    [
      'was cut off while its files were written',
      () => giveFolder('p1', { 'a.ts': '1' }, { unfinishedFiles: { from: 'starter' } }),
    ],
  ])('the copy of a project that %s', async (_name, prepare) => {
    await prepare();
    await storeOldHistory('p1', [{ files: project('only copy') }]);
    await moveBrowserCopies(db, 'p1', where);
    await stays('p1');
  });

  it('the copy of a project whose folder could not be looked for', async () => {
    await storeOldHistory('p1', [{ files: project('only copy') }]);
    await moveBrowserCopies(db, 'p1', { ...where, findFolder: () => Promise.reject(new Error('drive is gone')) });
    await stays('p1');
  });

  it('a checkpoint that could not be written to the folder, and it is moved the next time', async () => {
    await giveFolder('p1', { 'src/kart.ts': 'x' });
    await storeOldHistory('p1', [{ files: project('speed 1') }, { files: project('only copy') }]);

    const history = await historyOf('p1');
    const insert = history.insert.bind(history);

    vi.spyOn(history, 'insert').mockImplementationOnce(insert).mockRejectedValueOnce(new Error('disk full'));
    await moveBrowserCopies(db, 'p1', { ...where, openHistory: async () => history });

    expect(await keys('projectSnapshots')).toEqual(['snp_p1_001']);
    await stays('p1');

    await moveBrowserCopies(db, 'p1', where);

    const moved = await historyOf('p1');

    expect(await keys('projectSnapshots')).toEqual([]);
    expect(await Promise.all((await moved.list()).map(({ id }) => textAt(moved, id, 'src/kart.ts')))).toEqual([
      'speed 1',
      'only copy',
    ]);
  });
});

it('moves the open project first, and one that fails does not stop the others', async () => {
  for (const id of ['p1', 'p2', 'p3']) {
    await giveFolder(id, { 'src/kart.ts': id });
    await storeOldHistory(id, [{ files: project(id) }]);
  }

  const order: string[] = [];

  await moveBrowserCopies(db, 'p2', {
    findFolder: async (id) => {
      order.push(id);

      if (id === 'p1') {
        throw new Error('drive is gone');
      }

      return where.findFolder(id);
    },
    openHistory: where.openHistory,
  });

  expect(order).toEqual(['p2', 'p1', 'p3']);
  expect(await keys('projectState')).toEqual(['p1']);
});

it('has one checkpoint in memory at a time: together they are what killed the tab', async () => {
  await giveFolder('p1', { 'src/kart.ts': 'x' });
  await storeOldHistory(
    'p1',
    Array.from({ length: 6 }, (_, i) => ({ files: project(`speed ${i}`) })),
  );

  const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');
  const indexGetAll = vi.spyOn(IDBIndex.prototype, 'getAll');

  await moveBrowserCopies(db, 'p1', where);

  expect(TextWorker.mostOpen).toBe(1);
  expect(indexGetAll).not.toHaveBeenCalled();
  expect(getAll.mock.contexts.map((store) => (store as IDBObjectStore).name)).not.toContain('projectSnapshots');
});

it('waits until the project has been installed, which needs the memory too', async () => {
  await giveFolder('p1', { 'src/kart.ts': 'x' });
  await storeOldHistory('p1', [{ files: project('speed 1') }]);

  let installed!: () => void;
  const moving = moveBrowserCopies(db, 'p1', {
    ...where,
    ready: new Promise<void>((resolve) => (installed = resolve)),
  });

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await keys('projectSnapshots')).toHaveLength(1);
  installed();
  await moving;
  expect(await keys('projectSnapshots')).toHaveLength(0);
});

it('does not let an undo wait for the install', async () => {
  const never = new Promise<void>(() => undefined);

  await giveFolder('p1', { 'src/kart.ts': 'x' });
  await storeOldHistory('p1', [{ files: project('speed 1') }]);
  void moveBrowserCopies(db, 'p1', { ...where, ready: never });
  await browserCopiesMoved('p1');
  expect(await keys('projectSnapshots')).toHaveLength(0);

  void moveBrowserCopies(db, 'p2', { ...where, ready: never });
  await browserCopiesMoved('p2');
});

it('keeps no more than the history does', async () => {
  await giveFolder('p1', { 'src/kart.ts': 'x' });
  await storeOldHistory(
    'p1',
    Array.from({ length: saving.undoHistoryVersions + 3 }, (_, i) => ({ files: project(`${i}`) })),
  );
  await moveBrowserCopies(db, 'p1', where);

  const seqs = (await (await historyOf('p1')).list()).map(({ seq }) => seq);

  expect(seqs).toHaveLength(saving.undoHistoryVersions);
  expect(seqs[0]).toBe(3);
});

it('lets a reader wait until the older checkpoints of the open project are there', async () => {
  await giveFolder('p1', { 'src/kart.ts': 'x' });
  await storeOldHistory('p1', [{ files: project('speed 1') }]);

  const moving = moveBrowserCopies(db, 'p1', where);

  await browserCopiesMoved('p1');
  expect(await (await historyOf('p1')).list()).toHaveLength(1);
  await moving;
  await expect(browserCopiesMoved('p1')).resolves.toBeUndefined();
});

describe('a project that is only in this browser', () => {
  it('can still be read, with where its history stands', async () => {
    await storeOldHistory('p1', [{ files: project('a') }, { files: project('b'), messageId: 'msg_1' }], {
      syncedSeq: 0,
    });

    expect((await readProjectCopy(db, 'p1'))?.files).toEqual(project('b'));
    expect(await readProjectCopyState(db, 'p1')).toEqual({ nextSeq: 2, localSeq: 1, syncedSeq: 0, messageId: 'msg_1' });
    expect(await readProjectCopyState(db, 'other')).toBeUndefined();
  });

  it('is removed from the browser when the user deletes it, and no other project is', async () => {
    await storeOldHistory('p1', [{ files: project('a') }]);
    await storeOldHistory('p2', [{ files: project('b') }]);
    await deleteBrowserCopies(db, 'p1');

    expect(await keys('projectSnapshots')).toEqual(['snp_p2_100']);
    expect(await keys('projectState')).toEqual(['p2']);
  });
});
