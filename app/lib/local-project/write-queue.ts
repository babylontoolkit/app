/**
 * One project's writes to its `.btk/` folder, one after another (SPEC §4.5.4d).
 *
 * Every save reads before it writes (the saved message count, the current `project.json`), so two saves
 * running side by side would each decide on what the other is about to replace.
 *
 * ⚠️ **The queue is per TAB.** Two tabs on one project are covered by the simplest rule that loses nothing
 * that matters: every write re-reads the file immediately before changing it, so `project.json` keeps
 * the other tab's fields, and a chat save that would shorten the conversation is refused. Two tabs
 * changing the SAME field or the same chat within milliseconds: the last one wins, and since a file is
 * swapped in whole, it is never half of each.
 */
import type { ProjectFolder } from './fsa-store';

/** Folder name → the end of its queue. A promise here never rejects. */
const queueEnds = new Map<string, Promise<void>>();

/**
 * Run `work` once every earlier write of this project has finished, whether it succeeded or failed.
 *
 * Keyed by folder NAME: names are unique inside the projects folder, while two callers hold different handle objects
 * for the same folder. Lower-cased, because macOS and Windows treat both spellings as one folder.
 * @returns What `work` returns. Its failure reaches this caller only, never the next one in the queue.
 */
export function queueProjectWrite<Result>(folder: ProjectFolder, work: () => Promise<Result>): Promise<Result> {
  const key = folder.name.toLowerCase();
  const result = (queueEnds.get(key) ?? Promise.resolve()).then(work);

  const end = result.then(
    () => undefined,
    () => undefined,
  );

  queueEnds.set(key, end);

  void end.then(() => {
    if (queueEnds.get(key) === end) {
      queueEnds.delete(key);
    }
  });

  return result;
}
