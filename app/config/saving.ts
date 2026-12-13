/** Timing of the projects folder on the user's computer (SPEC §4.5.4d). Config, so an operator can tune it. */
export const saving = {
  /**
   * How long the projects-folder gate may show "Checking your account…" before it says that the account cannot
   * be reached and offers *Cancel*. It never opens the workspace: without the account there is no folder.
   */
  folderGateCheckCeilingMs: 8_000,
} as const;
