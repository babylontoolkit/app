/**
 * Whether a project can be kept in a GitHub or GitLab repository from inside the app (SPEC §4.13).
 *
 * 🔴 OFF (owner, 2026-12-23): *"lets not try to recreate the github client and let them use whatever they want for
 * version control."* The project is a real folder on the user's disk, so any Git program works on it. IMPORTING a
 * repository is not part of this and always works.
 *
 * Every surface reads this one constant, and the server refuses too: hiding a button does not close its route.
 * Nothing is deleted, so `true` brings the whole feature back.
 */
export const GIT_SYNC_ENABLED: boolean = false;

/** Said to a tab that still has the old buttons. */
export const GIT_SYNC_DISABLED_REASON =
  'Saving to GitHub or GitLab from here is turned off. Your project is a folder on your computer: use any Git program on it.';
