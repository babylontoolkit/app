/** Timing and limits of the projects folder on the user's computer (SPEC §4.5.4d). Config, so an operator can tune it. */
export const saving = {
  /**
   * How long the projects-folder gate may show "Checking your account…" before it says that the account cannot
   * be reached and offers *Cancel*. It never opens the workspace: without the account there is no folder.
   */
  folderGateCheckCeilingMs: 8_000,

  /**
   * How far back "undo this change" goes: this many versions of a project, and at most this much disk space for the
   * files only those versions still need. The oldest version goes first.
   */
  undoHistoryVersions: 20,
  undoHistoryMaxBytes: 500 * 1024 * 1024,
} as const;
