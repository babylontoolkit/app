/**
 * The checkpoints of the open project: taking one, and going back to one (SPEC §4.12).
 *
 * They are kept in the project's own folder (`local-project/undo-history.ts`); nothing of the project is kept in the
 * browser. This is the only door to them for the rest of the app.
 */
import { bytesToBase64, fileEntryFromBuffer, type SerializedFileMap } from '~/lib/binary/binary-files';
import { openUndoHistory } from '~/lib/local-project';
import type { Checkpoint, CheckpointDetails, ProjectPhoto } from '~/lib/local-project/undo-history';
import { workbenchStore } from '~/lib/stores/workbench';
import { browserCopiesMoved } from './browser-copies';
import { runCheckpointSerialize, type CheckpointOutcome, type CheckpointRunOptions } from './checkpoint-run';

export type { Checkpoint, ProjectPhoto };

/**
 * The label on the checkpoint taken when a project is CREATED, before any build turn (§4.4a).
 *
 * 🔴 **This checkpoint is the project's baseline and it exists on purpose — do not let it become
 * incidental again.** Creation clones the pinned starter, scaffolds the §4.4b class, installs and
 * serves, and contacts no model; the first build is a turn the USER sends. So there is a real moment,
 * before a single credit of generation is spent, where the project is a known-good stock starter. That
 * is the one state a user can always be returned to.
 *
 * `checkpointProject` writes the conversation and the files together, so an optimisation that made creation save
 * only the chat would remove this baseline with nothing failing.
 *
 * A constant rather than a literal because two places must agree about it forever: the writer and the
 * test that proves the writer still runs. A re-typed string is how the two drift.
 */
export const CREATION_CHECKPOINT_LABEL = 'Project created';

/**
 * Take a photo of the open project for a checkpoint, with the retries of `checkpoint-run.ts`.
 * @returns A named failure instead of an incomplete photo: undoing to one would delete the files it lacks.
 */
export function photographProject(
  projectId: string,
  options: Pick<CheckpointRunOptions<ProjectPhoto>, 'waitForWrites'> = {},
): Promise<CheckpointOutcome<ProjectPhoto>> {
  return runCheckpointSerialize({
    ...options,
    serialize: async () => {
      const [history, project] = await Promise.all([openUndoHistory(projectId), workbenchStore.openForReading()]);

      return history.photograph(project);
    },
  });
}

/** Add a checkpoint from a photo, and stand the project on it. */
export async function createCheckpoint({
  projectId,
  photo,
  unlessUnchanged,
  ...details
}: CheckpointDetails & { projectId: string; photo: ProjectPhoto; unlessUnchanged?: boolean }): Promise<Checkpoint> {
  return (await openUndoHistory(projectId)).add(photo, details, { unlessUnchanged });
}

/** Rewrite the newest top-up in place. `false` = it may not be rewritten, and nothing was. See `UndoHistory.amend`. */
export async function amendCheckpoint(input: {
  projectId: string;
  checkpointId: string;
  photo: ProjectPhoto;
}): Promise<boolean> {
  return (await openUndoHistory(input.projectId)).amend(input.checkpointId, input.photo);
}

/** Every checkpoint of the project, OLDEST FIRST — the order `selectRestoreTarget` requires. */
export async function listCheckpoints(projectId: string): Promise<Checkpoint[]> {
  await browserCopiesMoved(projectId);

  return (await openUndoHistory(projectId)).list();
}

/** The checkpoint the project stands on. */
export async function readCurrentCheckpoint(
  projectId: string,
): Promise<(Checkpoint & { isNewest: boolean }) | undefined> {
  return (await openUndoHistory(projectId)).current();
}

/** Record that the repository has the current checkpoint. Only after a save landed, or it says so when it does not. */
export async function markSynced(projectId: string): Promise<void> {
  await (await openUndoHistory(projectId)).markSynced();
}

/** The checkpoint is not in the history any more. */
export class CheckpointGoneError extends Error {
  constructor() {
    super('That checkpoint is no longer available.');
    this.name = 'CheckpointGoneError';
  }
}

/**
 * Put the project's files back as they were at a checkpoint. What is there now is checkpointed first, so the undo can
 * be undone; without that nothing is changed.
 *
 * Only what differs is written, and a file the checkpoint does not have is deleted.
 * @returns The files that could NOT be put back, because another program changed them while the project was closed. They
 *   are left as they are.
 */
export async function restoreCheckpoint(projectId: string, checkpointId: string): Promise<{ missing: string[] }> {
  const history = await openUndoHistory(projectId);
  const target = await history.read(checkpointId);

  if (!target) {
    throw new CheckpointGoneError();
  }

  const now = await photographProject(projectId);

  if (now.kind !== 'ok') {
    throw new Error(`Your current files could not be kept first, so nothing was changed (${now.detail}).`);
  }

  await history.add(now.files, { label: 'Before restore' }, { unlessUnchanged: true, keep: checkpointId });

  const files: SerializedFileMap = Object.fromEntries(target.folders.map((folder) => [folder, { type: 'folder' }]));
  const missing: string[] = [];

  for (const [rel, version] of Object.entries(target.files)) {
    if (now.files.files[rel]?.hash === version.hash) {
      continue;
    }

    const bytes = await history.readVersion(rel, version);

    if (bytes) {
      files[rel] = toSerializedFile(bytes);
    } else {
      missing.push(rel);
    }
  }

  if (Object.keys(files).length === 0) {
    await includeUnchangedFile(files, target);
  }

  // `files` holds only what changed, so what the checkpoint has besides is not a file to delete.
  await workbenchStore.restoreFiles(files, { protect: (rel) => rel in target.files });
  await history.standOn(checkpointId);

  return { missing };
}

/** `restoreFiles` takes an empty map for a failed read and deletes nothing, also when deleting is all there is to do. */
async function includeUnchangedFile(files: SerializedFileMap, target: ProjectPhoto): Promise<void> {
  const [smallest] = Object.entries(target.files).sort(([, left], [, right]) => left.size - right.size);

  if (smallest) {
    const project = await workbenchStore.openForReading();

    files[smallest[0]] = toSerializedFile(await project.read(smallest[0]));
  }
}

function toSerializedFile(bytes: Uint8Array): NonNullable<SerializedFileMap[string]> {
  const entry = fileEntryFromBuffer(bytes);

  return entry.isBinary ? { ...entry, content: bytesToBase64(bytes) } : entry;
}
