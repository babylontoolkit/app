/**
 * One project action at a time, in every tab (SPEC §4.5.4d).
 *
 * Registering, copying and deleting are each a server call plus work on the disk. Two clicks, or two tabs,
 * running the same one together would leave a second project, or delete under a copy.
 */

/** Folder names this tab is working on, for a browser without the Web Locks API. */
const runningHere = new Set<string>();

/** What `runExclusive` answers when the work is already running somewhere. */
export const ALREADY_RUNNING = Symbol('already running');

function lockName(folderName: string): string {
  // Lower-cased, because macOS and Windows treat both spellings as one folder.
  return `btk-project-folder:${folderName.toLowerCase()}`;
}

/**
 * Run `work` unless another action already holds this project folder, here or in another tab.
 * @returns What `work` returns, or `ALREADY_RUNNING` without having run it.
 */
export async function runExclusive<Result>(
  folderName: string,
  work: () => Promise<Result>,
): Promise<Result | typeof ALREADY_RUNNING> {
  const name = lockName(folderName);

  if (runningHere.has(name)) {
    return ALREADY_RUNNING;
  }

  runningHere.add(name);

  try {
    if (typeof navigator === 'undefined' || !navigator.locks) {
      return await work();
    }

    return await navigator.locks.request(name, { ifAvailable: true }, async (lock) =>
      lock ? work() : ALREADY_RUNNING,
    );
  } finally {
    runningHere.delete(name);
  }
}

/** The end of each queue in this tab, for a browser without the Web Locks API. A promise here never rejects. */
const turns = new Map<string, Promise<unknown>>();

/** Run `work` after every earlier work of the same name, in this tab and the others, has finished. */
export async function runInTurn<Result>(name: string, work: () => Promise<Result>): Promise<Result> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(`btk-${name}`, work);
  }

  const result = (turns.get(name) ?? Promise.resolve()).then(work);

  turns.set(
    name,
    result.catch(() => undefined),
  );

  return result;
}
