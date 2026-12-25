/**
 * Reads one old checkpoint out of the browser (`browser-copies.ts`), in a worker that ends with it.
 *
 * A checkpoint is one row that holds a whole project, more than a gigabyte in memory for a large game, and a tab is slow
 * to give that back. Measured with nine checkpoints of a 480 MB game: 6.8 GB when the tab reads them one after another,
 * 3 GB with a worker for each. The tab gets the hashes, and the bytes of the few versions that the project lost.
 */
import { toProjectRelativePath } from '~/lib/common/sandbox-paths';
import type { FileVersion, ProjectSource } from '~/lib/local-project/undo-history';
import type { BrowserCopy } from './browser-copies';

/** One old checkpoint, open for reading. */
export interface OpenCopy {
  checkpoint: Omit<BrowserCopy, 'files' | 'projectId'>;
  source: ProjectSource;
  close(): void;
}

type Question = { database: string; id: string } | { file: string };
type Answer = { value: unknown } | { error: string };

interface CopyContents {
  checkpoint: OpenCopy['checkpoint'];
  versions: Record<string, FileVersion>;
  folders: string[];
}

/**
 * The worker's own code.
 *
 * 🔴 It is sent to the worker as TEXT, so it can use nothing from outside this function: no import, no constant. The app's
 * pages refuse a worker FILE that lacks their embedder header, and accept a worker made from text the page has.
 */
function copyWorker(): void {
  let files: BrowserCopy['files'] = {};

  const bytesOf = (key: string): Uint8Array => {
    const dirent = files[key];

    if (dirent?.type !== 'file') {
      throw new Error(`${key} is not a file in this checkpoint`);
    }

    if (!dirent.isBinary) {
      return new TextEncoder().encode(dirent.content);
    }

    const binary = atob(dirent.content);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
  };

  const resultOf = <Value>(request: IDBRequest<Value>) =>
    new Promise<Value>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

  const open = async (database: string, id: string) => {
    const db = await resultOf(indexedDB.open(database));
    const row = await resultOf<BrowserCopy | undefined>(
      db.transaction('projectSnapshots', 'readonly').objectStore('projectSnapshots').get(id),
    );

    db.close();

    if (!row) {
      return undefined;
    }

    const { files: rowFiles, projectId: _projectId, ...checkpoint } = row;
    const versions: Record<string, FileVersion> = {};
    const folders: string[] = [];

    files = rowFiles;

    for (const [key, dirent] of Object.entries(files)) {
      if (dirent?.type === 'folder') {
        folders.push(key);
      } else if (dirent) {
        const bytes = bytesOf(key);
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

        versions[key] = {
          hash: [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
          size: bytes.byteLength,
        };
      }
    }

    return { checkpoint, versions, folders };
  };

  self.onmessage = async ({ data }: MessageEvent<Question>) => {
    try {
      self.postMessage({ value: 'file' in data ? bytesOf(data.file) : await open(data.database, data.id) });
    } catch (error) {
      self.postMessage({ error: String((error as Error)?.message ?? error) });
    }
  };
}

/** @returns `undefined` when the checkpoint is gone. `close` it when done: until then the worker holds all of it. */
export async function openBrowserCopy(db: IDBDatabase, id: string): Promise<OpenCopy | undefined> {
  const code = URL.createObjectURL(new Blob([`(${copyWorker})()`], { type: 'text/javascript' }));
  const worker = new Worker(code);
  const close = () => {
    worker.terminate();
    URL.revokeObjectURL(code);
  };

  /** One question at a time: an answer does not say which question it belongs to. */
  const ask = <Value>(question: Question) =>
    new Promise<Value>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Answer>) =>
        'error' in data ? reject(new Error(data.error)) : resolve(data.value as Value);
      worker.onerror = (event) => reject(new Error(event.message || 'The checkpoint could not be read'));
      worker.postMessage(question);
    });

  try {
    const contents = await ask<CopyContents | undefined>({ database: db.name, id });

    if (!contents) {
      close();
      return undefined;
    }

    const keys = new Map(Object.keys(contents.versions).map((key) => [toProjectRelativePath(key), key]));

    return {
      checkpoint: contents.checkpoint,
      source: {
        files: [...keys.keys()],
        folders: contents.folders.map(toProjectRelativePath).filter(Boolean),
        versions: Object.fromEntries([...keys].map(([rel, key]) => [rel, contents.versions[key]])),
        read: (rel) => ask<Uint8Array>({ file: keys.get(rel) ?? rel }),
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
