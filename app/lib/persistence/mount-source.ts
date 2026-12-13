/**
 * Where do a project's files come from when it is opened? (SPEC §4.5.4b, §4.5.4d, §4.13)
 *
 * Pure, and tested exhaustively, for the same reason `restore-target.ts` is: a wrong answer here silently
 * destroys work. The project's folder on the user's disk is the project. This browser's checkpoints are the
 * undo history, and stand in for the files only when the folder has not been made yet.
 *
 * The linked repository is never a source. Its address is kept in the folder, so a computer that knows the
 * link has the files too. What the repository decides is what the user is TOLD: that there is work it does not
 * have, or that both sides moved and they must choose.
 *
 * ## The facts this decision needs
 *
 * `lastSyncedCommitSha` — the commit the project last agreed with the repo about.
 * `remoteHead`          — where the repo is NOW (null = branch has no commits, undefined = could not ask).
 * `localSeq`/`syncedSeq` — how far this browser has moved since the last save. `localSeq > syncedSeq` means
 * checkpoints happened after it: work the repository does not have.
 */

export interface MountFacts {
  /** False = UNLINKED: the repo is not part of this decision at all. */
  linked: boolean;

  /** The commit this project was last synced to. Undefined = linked but never pushed. */
  lastSyncedCommitSha?: string;

  /**
   * The linked branch's head right now. `null` = the branch has no commits.
   *
   * `undefined` means we could not ask — offline, or the provider errored. That is DIFFERENT from `null` and
   * must stay different: read as "the repo is empty" it would say that nothing is saved.
   */
  remoteHead?: string | null;

  /** Seq of the newest local checkpoint. Undefined = this browser has no copy of the project. */
  localSeq?: number;

  /** Seq of the checkpoint that was current when we last pushed. Undefined = never pushed from here. */
  syncedSeq?: number;

  /** The project has a folder in the user's projects folder, and this tab may read it. */
  hasLocalDir: boolean;
}

/**
 * What the caller should mount.
 *
 * - `disk`  — the project's folder. `divergedFrom` carries the remote head when both sides moved since they
 *   last agreed: the platform NEVER merges (§4.13), so the caller asks, with the folder's files on screen.
 * - `local` — this browser's current checkpoint, because the project has no folder yet.
 * - `empty` — nothing to mount anywhere; a brand-new project before its files exist.
 */
export type MountSource =
  | { source: 'disk'; unsavedWork: boolean; divergedFrom?: string }
  | { source: 'local'; unsavedWork: true }
  | { source: 'empty' };

export function selectMountSource(facts: MountFacts): MountSource {
  // No folder, so no link either: what this browser has is the whole story.
  if (!facts.hasLocalDir) {
    return facts.localSeq === undefined ? { source: 'empty' } : { source: 'local', unsavedWork: true };
  }

  // An unlinked project is "unsaved" in the repository's sense: there is no copy outside this computer.
  if (!facts.linked || facts.remoteHead === null) {
    return { source: 'disk', unsavedWork: true };
  }

  const unsavedWork = facts.localSeq !== undefined && facts.localSeq > (facts.syncedSeq ?? -1);
  const hasRemoteMoved = facts.remoteHead !== undefined && facts.remoteHead !== facts.lastSyncedCommitSha;

  return {
    source: 'disk',
    unsavedWork,
    ...(hasRemoteMoved && unsavedWork ? { divergedFrom: facts.remoteHead } : {}),
  };
}

/**
 * Does the LIVE sandbox filesystem outrank every client-held copy of this project?
 *
 * 🔴 Both wrong answers silently overwrite a user's project, which is why this is a pure function
 * rather than an expression inside the mount — the same reason `selectMountSource`, `restore-plan`
 * and `auto-repair` are pure. Answer `true` when it should be `false` and a stale or foreign disk
 * becomes the project's truth; answer `false` when it should be `true` and a client copy serialized
 * mid-watcher-lag is restored over a healthy sandbox (MEASURED live: the starter's `Home.css` under a
 * generation's `Home.tsx`, reverting a landing page two hours after it was built).
 *
 * Three conditions, each load-bearing:
 *
 *   - **the boot restored a filesystem.** On WebContainer this is always false — the FS is empty every
 *     page load, so the restore IS the project. On a server provider that resumed warm, the disk is
 *     exactly as the last session left it and is NEWER than anything this browser holds.
 *   - **the sandbox does not claim to belong to someone else.** `mismatch` means a sentinel is present
 *     and names ANOTHER project (`readIdentityVerdict`) — a mis-pointed `sandbox_id`, and the only
 *     thing standing between that and one project's files becoming another's truth. `unknown` is NOT a
 *     mismatch: a sandbox predating the sentinel makes no claim, and treating silence as an accusation
 *     would send every warm VM down the restore path this gate exists to avoid.
 *   - **the mount source is one that would OVERWRITE the sandbox with an older copy.** Only this browser's
 *     checkpoint is. The folder is the project itself, and `empty` restores nothing.
 */
export function decideLiveSandboxIsTruth(facts: {
  bootRestoredFilesystem: boolean;
  identity: 'match' | 'mismatch' | 'unknown';
  source: MountSource['source'];
}): boolean {
  if (!facts.bootRestoredFilesystem || facts.identity === 'mismatch') {
    return false;
  }

  return facts.source === 'local';
}
