/**
 * Add files that arrive AFTER a checkpoint to this browser's undo history (SPEC §4.12, §4.16).
 *
 * `checkpointProject` writes the undo point when a generation finishes — the right moment for code, and the
 * wrong one for everything that lands later: a render arrives about 25 seconds after its turn ended, and an
 * editor save or a file made in the tree can come minutes later. Each is already in the project folder on
 * disk (the mirror writes every change). But an undo point is restored as the WHOLE truth
 * (`protectNothing`), so going back to one without the late file would delete it.
 *
 * The undo point gets a new `seq`, because `unsavedWork` is `localSeq > syncedSeq` (`mount-source.ts`) and
 * a late file really is not in the repository yet. The history stays short by rewriting the previous
 * top-up (`amendLocalSnapshot`).
 *
 * Every write is the whole project, so a burst becomes one write, and `planTopUp` waits while a stream is
 * live: serializing in the middle of a generation is what froze the tab.
 */
import { streamingState } from '~/lib/stores/streaming';
import { isRestoreInFlight } from '~/lib/stores/restore-flag';
import { workbenchStore } from '~/lib/stores/workbench';
import { projectId as projectIdStore, db, unsavedWork } from '~/lib/persistence/useChatHistory';
import {
  amendLocalSnapshot,
  createLocalSnapshot,
  getCurrentLocalSnapshotId,
  listLocalSnapshots,
} from '~/lib/persistence/local-snapshots';
import { runCheckpointSerialize } from '~/lib/persistence/checkpoint-run';
import { planTopUp, type TopUpCurrentSnapshot } from '~/lib/persistence/top-up-plan';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('saved-copies-refresh');

/**
 * Long enough to absorb a batch of renders (or a burst of editor saves) landing together, short enough
 * that a crash moments later is unlikely to fall inside it.
 */
const COALESCE_MS = 4_000;

/**
 * The §4.12 history copy for a top-up. A SMALL FIXED SET, never the caller's `reason` string — that is a
 * log line ("media med_abc123", "editor save"), and putting it here would put internal identifiers in the
 * version list the user reads.
 */
const TOP_UP_LABEL = 'Unsaved changes';

let timer: ReturnType<typeof setTimeout> | undefined;

/** What `planTopUp` needs to know about the checkpoint the project is pointing at — metadata only. */
async function readCurrentSnapshotFacts(
  database: IDBDatabase,
  projectId: string,
): Promise<TopUpCurrentSnapshot | undefined> {
  /*
   * Summaries, NOT `readCurrentLocalSnapshot`. That reads the whole `files` map — every byte of the
   * project, base64 — to answer four questions about metadata. On a project with a few GLBs that is
   * megabytes of structured-clone work, on a timer, for a decision that may well be "skip".
   */
  const [summaries, currentId] = await Promise.all([
    listLocalSnapshots(database, projectId),
    getCurrentLocalSnapshotId(database, projectId),
  ]);

  const current = summaries.find((s) => s.id === currentId);

  if (!current) {
    return undefined;
  }

  // Oldest-first (`listLocalSnapshots`' contract), so the newest is the last element.
  const newest = summaries[summaries.length - 1];

  return {
    id: current.id,
    seq: current.seq,
    messageId: current.messageId,
    kind: current.kind,
    isNewest: current.id === newest?.id,
    isCurrent: true,
  };
}

/** Write the late files into the undo history. Best effort; never throws to the caller. */
async function push(reason: string): Promise<void> {
  const pid = projectIdStore.get();
  const database = db;

  /*
   * The cheap gates first, so a turn we are going to skip or defer never pays for an IndexedDB read —
   * let alone a project-sized strict serialize. `planTopUp` re-asserts all of them below; this is an
   * ordering optimisation, not a second copy of the rules (the decision lives in one place, and the call
   * below is the authoritative one).
   */
  const preflight = planTopUp({
    hasProject: Boolean(pid),
    hasDb: Boolean(database),
    streaming: streamingState.get(),
    restoreInFlight: isRestoreInFlight(),
  });

  if (preflight.action === 'defer') {
    refreshSavedCopiesSoon(reason);
    return;
  }

  if (preflight.action === 'skip') {
    logger.debug(`Top-up skipped (${preflight.reason}) for ${reason}`);
    return;
  }

  try {
    const current = await readCurrentSnapshotFacts(database!, pid!);

    const plan = planTopUp({
      hasProject: true,
      hasDb: true,
      streaming: streamingState.get(),
      restoreInFlight: isRestoreInFlight(),
      current,
    });

    if (plan.action === 'defer') {
      refreshSavedCopiesSoon(reason);
      return;
    }

    if (plan.action === 'skip') {
      logger.debug(`Top-up skipped (${plan.reason}) for ${reason}`);
      return;
    }

    /*
     * 🔴 STRICT, and the same policy the real checkpoint uses rather than a second timeout/retry rule of
     * this module's own invention (`checkpoint-run.ts`: a dead sandbox connection HANGS rather than
     * erroring, so an unbounded serialize simply never settles).
     *
     * Strict is not caution here, it is the difference between a top-up and a deletion: a lax
     * `serializeFiles` OMITS binaries it could not read, and this map is restored as the whole truth
     * under `protectNothing` — so a lax top-up would arrange for `havok.wasm` to be deleted on the next
     * reload. That is the very defect this module exists to fix, wearing the fix's clothes.
     *
     * No `waitForWrites`: a top-up only ever runs post-stream (see `defer` above), so there is no
     * action queue to settle — and asking for one would make a media delivery wait on a runner that
     * finished minutes ago.
     */
    const outcome = await runCheckpointSerialize({
      serialize: () => workbenchStore.serializeFiles({ strict: true }),
    });

    /*
     * 🔴 RE-CHECK AFTER THE SERIALIZE, because the serialize is the long part.
     *
     * The gates above ran before a whole-project strict read — seconds on a real project, with retries.
     * A restore that STARTS inside that window makes the map we are holding a photograph of a tree
     * mid-rewrite: half the old project, half the new one. Written as a checkpoint, that is precisely
     * the torn state a later `protectNothing` restore adopts as the whole truth. Discard it and let the
     * next trigger take a clean one — a top-up is best-effort, and the cheap failure here is doing
     * nothing.
     */
    if (isRestoreInFlight()) {
      logger.debug(`Top-up discarded (restore started during serialize) for ${reason}`);
      return;
    }

    if (outcome.kind !== 'ok') {
      /*
       * The undo history is left exactly as it was. Writing a map with files missing would delete them on
       * the next undo; writing nothing costs one window, because the next edit schedules another try.
       */
      logger.warn(
        `Top-up serialize failed for ${pid} (${reason}): ${outcome.reason} — ${outcome.detail} ` +
          `(${outcome.attempts} attempt(s)); the existing checkpoint is untouched`,
      );

      return;
    }

    /*
     * Rewrite the previous top-up rather than adding another one — otherwise a long editing session pushes
     * twenty auto-saves through the twenty-slot history and evicts every generation checkpoint undo reaches
     * for. A refusal means the row moved out from under us (a generation landed, or the user pressed undo);
     * appending is always safe, so we fall back to it.
     */
    const isAmended =
      plan.action === 'amend' &&
      (await amendLocalSnapshot(database!, { snapshotId: plan.snapshotId, files: outcome.files }));

    if (!isAmended) {
      await createLocalSnapshot(database!, {
        projectId: pid!,
        files: outcome.files,
        messageId: plan.messageId,
        label: TOP_UP_LABEL,
        kind: 'top-up',
      });
    }

    // A late file is not in the repository yet, and the header must say so in this session too.
    unsavedWork.set(true);
    logger.info(`Undo history topped up for ${pid} (${reason})`);
  } catch (error) {
    // A full browser is the usual cause. The files themselves are on disk, so this is logged, not shown.
    logger.warn(`Undo top-up failed for ${pid} (${reason}): ${(error as Error)?.message}`);
  }
}

/**
 * Ask for the late files to be added to the undo history. Coalesces bursts into one write.
 *
 * Fire-and-forget on purpose: callers are delivery and save paths whose own success must not depend on
 * ours.
 */
export function refreshSavedCopiesSoon(reason: string): void {
  if (timer) {
    clearTimeout(timer);
  }

  timer = setTimeout(() => {
    timer = undefined;
    void push(reason);
  }, COALESCE_MS);
}
