/**
 * The first undo point of an IMPORTED project (SPEC §4.5.4d, §4.12, §4.13a).
 *
 * The project's folder is what carries an import across the page load that ends it; this is the state the user
 * can go back to afterwards. Both import doors (a repository and a folder) take it here.
 *
 * The photo is of the WORKSPACE, never of the map an import wrote: a folder import adds files to a workspace it may
 * not own the whole of, and a checkpoint is restored as the whole truth, so what it lacks would be deleted.
 *
 * A failure is shown (`spec/fail-loud.md`): the user is told that this import cannot be gone back to.
 */
import { toast } from 'react-toastify';
import { createCheckpoint, photographProject } from '~/lib/persistence/checkpoints';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ImportCheckpoint');

export interface ImportCheckpointInput {
  projectId: string;

  /** The folder or repository being imported — names the §4.12 history row and the warning. */
  name: string;
}

/** LOUD: the log line for us, the toast for the one person who can still act on it. */
function reportFailure(name: string, detail: string, error?: unknown): void {
  const message = `Could not checkpoint the imported project ${name}: ${detail}`;

  if (error === undefined) {
    logger.error(message);
  } else {
    logger.error(message, error);
  }

  toast.warn(
    `Could not save an undo point for ${name}: ${detail}. Your files are imported, but you will not be able to ` +
      'go back to this version of them.',
  );
}

/**
 * Keep an imported project as the version the user can go back to.
 *
 * Best-effort by contract: never throws, and returns whether a checkpoint was actually written. The
 * files are already correct on disk, so a caller must not fail an import over this — it must not
 * SWALLOW it either, which is what `reportFailure` is for.
 */
export async function checkpointImportedProject(input: ImportCheckpointInput): Promise<boolean> {
  // No `waitForWrites`: this door wrote the bytes itself and awaited every write, so no action is left to settle.
  const outcome = await photographProject(input.projectId);

  if (outcome.kind !== 'ok') {
    reportFailure(input.name, `${outcome.reason} — ${outcome.detail} (${outcome.attempts} attempt(s))`);
    return false;
  }

  try {
    await createCheckpoint({ projectId: input.projectId, photo: outcome.files, label: `Imported ${input.name}` });
  } catch (error) {
    reportFailure(input.name, error instanceof Error ? error.message : String(error), error);

    return false;
  }

  return true;
}
