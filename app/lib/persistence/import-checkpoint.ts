/**
 * The first undo point of an IMPORTED project (SPEC §4.5.4d, §4.12, §4.13a).
 *
 * The project's folder is what carries an import across the page load that ends it; this is the state the user
 * can go back to afterwards. Both import doors (a repository and a folder) take it here.
 *
 * ## The two shapes, and why the map is optional
 *
 * A clone holds the whole tree in memory before it writes a byte, so it hands that map straight in: it
 * IS the project. A folder import ADDS files to a workspace it does not necessarily own the whole of
 * (`openImportWorkspace` hands back the ALREADY-BOOTED project when an import is started from inside
 * one), so its own map is not the whole truth — and a checkpoint that is not the whole truth is a
 * DELETION, because a local checkpoint is restored with `protectNothing` ("this map is everything the
 * project has", `restore-plan.ts`). With no map the STORE is serialized instead, which is the whole
 * truth by construction whichever workspace the import landed in.
 *
 * 🔴 That serialize is STRICT, and it runs through the shared policy rather than a bare call
 * (`checkpoint-run.ts`): a lax `serializeFiles` silently OMITS binaries it could not read, so going back to
 * a lax checkpoint would delete `havok.wasm`. Better no checkpoint than a poisoned one. The policy also
 * time-boxes each attempt (a dead sandbox connection HANGS rather than erroring) and spaces retries (reads
 * racing the tail of the write queue).
 *
 * A failure is shown (`spec/fail-loud.md`): the user is told that this import cannot be gone back to.
 */
import { toast } from 'react-toastify';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { runCheckpointSerialize } from '~/lib/persistence/checkpoint-run';
import { createLocalSnapshot } from '~/lib/persistence/local-snapshots';
import { db } from '~/lib/persistence/useChatHistory';
import { workbenchStore } from '~/lib/stores/workbench';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ImportCheckpoint');

export interface ImportCheckpointInput {
  projectId: string;

  /** The folder or repository being imported — names the §4.12 history row and the warning. */
  name: string;

  /**
   * The whole project, when the caller already holds it (a clone's server-returned tree).
   *
   * Omit it when the caller wrote into a workspace it is not authoritative about — see the header.
   */
  files?: SerializedFileMap;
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
  const database = db;

  if (!database) {
    reportFailure(input.name, 'this browser has no local database');
    return false;
  }

  let files = input.files;

  if (!files) {
    /*
     * No `waitForWrites`: this door wrote the bytes itself and awaited every write, so there is no
     * action queue to settle. Asking for one would make the import wait on a runner it never used.
     */
    const outcome = await runCheckpointSerialize({
      serialize: () => workbenchStore.serializeFiles({ strict: true }),
    });

    if (outcome.kind !== 'ok') {
      reportFailure(input.name, `${outcome.reason} — ${outcome.detail} (${outcome.attempts} attempt(s))`);
      return false;
    }

    files = outcome.files;
  }

  try {
    await createLocalSnapshot(database, {
      projectId: input.projectId,
      files,
      label: `Imported ${input.name}`,
    });
  } catch (error) {
    // `QuotaExceededError` on a 5–10MB map is a real outcome here, not an exceptional one (`local-snapshots.ts`).
    reportFailure(input.name, error instanceof Error ? error.message : String(error), error);

    return false;
  }

  return true;
}
