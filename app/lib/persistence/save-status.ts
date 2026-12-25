/**
 * What we tell the user about where their work lives (SPEC §4.5.4b, §4.5.4d).
 *
 * Pure, and tested exhaustively, because this is the only thing standing between a user and the belief
 * that their game is safe when it is not. `mount-source.ts` decides which copy is real; this decides
 * what the person is told about it.
 *
 * ## Two different facts, two different words
 *
 *   - **Saved** — the project's files and conversations are in the folder on the user's own computer.
 *     That folder is the only copy there is: our servers keep none. So a failed write is always shown,
 *     with a way to try again ({@link describeFolderSave}).
 *   - **Linked / synced** — the project has a repository of the user's, and what is in it matches what is
 *     in front of them ({@link describeSaveStatus}). Optional. Nothing writes to it unless the user asks
 *     (owner decision, 2026-07-23), so "synced" is never claimed, only "linked".
 *
 * ## Language
 *
 * §4.5.4b's plain-language rule applies to every string returned from here: no "push", no "remote", no
 * "repository HEAD". The one exception is the action **"Commit changes"** (owner decision). It writes a
 * specific set of changes at a moment the user chooses, and every softer word ("Sync", "Save") made
 * people believe it happened by itself. `save-status.spec.ts` scopes the exception to `actionLabel`.
 */

import type { SaveState } from './save-queue';
import type { RepoStatus } from './projects';
import type { ChatSaveState } from './chat-folder';
import type { ProjectMirrorStatus } from '~/lib/local-project/status';

export interface SaveStatusFacts {
  /** Where the project is saved, as far as we know. `undefined` = we have not looked yet. */
  repo?: RepoStatus;

  /** Whether this browser holds work that exists nowhere else. */
  unsavedWork: boolean;

  /** What the save queue is doing right now. */
  saveState: SaveState;

  /**
   * The account the user chose in the header picker, used ONLY to name the provider before the project
   * is linked. Once linked, `repo.provider` is authoritative and wins. Without this, an unlinked
   * project's reconnect/save copy always said "GitHub" even when the user had picked GitLab, because
   * `repo.provider` is undefined until the first successful save.
   */
  chosenProvider?: 'github' | 'gitlab';
}

/**
 * How loudly to say it.
 *
 * - `danger`  — a save FAILED. The user must act.
 * - `warning` — not in a repository of the user's, or not all of it.
 * - `busy`    — in flight.
 * - `neutral` — saved, and there is nothing to think about.
 */
export type SaveTone = 'danger' | 'warning' | 'busy' | 'neutral';

export interface SaveStatusView {
  tone: SaveTone;

  /** The badge text. Short enough for a header; complete enough to be read alone. */
  label: string;

  /** The tooltip / secondary line. May name the repo. */
  detail: string;

  /** What the button does, or `none` when there is nothing useful to press. */
  action: 'save' | 'retry' | 'reconnect' | 'none';

  /** The button's text. Empty when `action` is `none`. */
  actionLabel: string;
}

/** `owner/name` → `name`. The owner is the user; showing it in a header badge is noise. */
function shortRepo(repo?: string): string | undefined {
  return repo?.split('/').pop() || repo;
}

export function describeSaveStatus(facts: SaveStatusFacts): SaveStatusView {
  const { repo, unsavedWork, saveState, chosenProvider } = facts;
  const linked = repo?.linked === true;
  const name = shortRepo(repo?.repo);

  /*
   * A linked project's own provider is the truth. Before it is linked there is no provider yet, so we
   * name the account the user picked in the header (`chosenProvider`); only if neither is known do we
   * fall back to GitHub, the default when a deployment has just one provider configured.
   */
  const provider = repo?.provider ?? chosenProvider ?? 'github';
  const where = provider === 'gitlab' ? 'GitLab' : 'GitHub';

  /*
   * A FAILED save outranks everything, including "not linked yet". It is the only state where the
   * platform tried to protect the user's work and did not manage it — §4.5.4b calls for LOUD, and
   * loud means it wins the badge, not that it queues politely behind a status.
   */
  if (saveState.status === 'failed') {
    return saveState.reconnect
      ? {
          tone: 'danger',
          label: 'Not synced',
          detail: `Your ${where} connection expired. Reconnect to sync your work.`,
          action: 'reconnect',
          actionLabel: `Reconnect ${where}`,
        }
      : {
          tone: 'danger',
          label: 'Not synced',
          detail: saveState.message || 'Your last sync did not work. Your work is still here — try again.',
          action: 'retry',
          actionLabel: 'Try again',
        };
  }

  if (saveState.status === 'saving') {
    const { progress } = saveState;
    const sentFiles = progress && progress.total > 0 ? ` ${progress.done} of ${progress.total} files sent.` : '';

    return {
      tone: 'busy',
      label: 'Syncing…',
      detail: (linked && name ? `Syncing to ${name}.` : `Setting up your ${where} repository.`) + sentFiles,
      action: 'none',
      actionLabel: '',
    };
  }

  /*
   * Retrying is `warning`, not `busy`. It is on its way to being fine, but it has already failed once
   * and it may fail for good — dressing that as an ordinary spinner would make the eventual `failed`
   * arrive out of nowhere.
   */
  if (saveState.status === 'retrying') {
    return {
      tone: 'warning',
      label: 'Trying again…',
      detail: saveState.message || 'That sync did not work. Trying again.',
      action: 'none',
      actionLabel: '',
    };
  }

  // Never looked / never linked. The default, and the one that must not be quiet.
  if (!linked) {
    return {
      tone: 'warning',
      label: `Not linked to ${where}`,
      detail:
        `This project is in your projects folder. Link it to your own ${where} account to keep its ` +
        'history and open it on another computer.',
      action: 'save',
      actionLabel: `Link to ${where}`,
    };
  }

  if (unsavedWork) {
    return {
      tone: 'warning',
      label: 'Changes not synced',
      detail: name ? `You have changes that are not in ${name} yet.` : 'You have changes that are not synced yet.',
      action: 'save',
      actionLabel: 'Commit changes',
    };
  }

  /*
   * Linked, with nothing known to be outstanding. Quiet on purpose — and the button stays available
   * rather than disabled: a user who wants to commit on an already-synced project is reassuring
   * themselves, and a disabled button answers that with nothing. Committing again is a no-op push.
   *
   * ⚠️ It says LINKED, not "Synced". Nothing pushes automatically any more, so "synced" would be a
   * claim about the repository's current contents that nothing verified — this state only means we
   * have no *local* changes since the last commit.
   */
  return {
    tone: 'neutral',
    label: `Linked to ${where}`,
    detail: name ? `In your repository, ${name}.` : `In your ${where} account.`,
    action: 'save',
    actionLabel: 'Commit changes',
  };
}

/* --------------------------------------------------------------- the project's folder (§4.5.4d) */

/** What is known about the folder of the open project. */
export interface FolderSaveFacts {
  /** Where this tab's conversations stand on disk. */
  chat: ChatSaveState;

  /** The file writer. Absent while no folder is being written: the project is not open yet, or has none. */
  files?: ProjectMirrorStatus;
}

export interface FolderSaveView {
  /** `unknown` renders nothing: there is no open project to speak about. */
  status: 'unknown' | 'saved' | 'saving' | 'failed';
  label: string;
  detail: string;

  /** Can the user press "Try again"? */
  canRetry: boolean;
}

const UNKNOWN_FOLDER_SAVE: FolderSaveView = { status: 'unknown', label: '', detail: '', canRetry: false };

/**
 * Is the open project on the user's disk? A failure outranks everything, because the folder is the only
 * copy. A file that could not be written is named first: it is the game itself. It stays named until it is written,
 * whatever else was saved meanwhile.
 */
export function describeFolderSave({ chat, files }: FolderSaveFacts): FolderSaveView {
  if (files?.error) {
    return {
      status: 'failed',
      label: 'Not saved',
      detail: describeFailedWrites(files.dirName, files.failed ?? 1, files.error),
      canRetry: true,
    };
  }

  if (chat.status === 'failed') {
    return { status: 'failed', label: 'Not saved', detail: chat.message, canRetry: chat.retrying };
  }

  if (!files) {
    return UNKNOWN_FOLDER_SAVE;
  }

  if (files.pending > 0 || chat.status === 'saving') {
    return { status: 'saving', label: 'Saving…', detail: `Writing to ${files.dirName}.`, canRetry: false };
  }

  return {
    status: 'saved',
    label: 'Saved',
    detail: `Saved in your projects folder, in ${files.dirName}.`,
    canRetry: false,
  };
}

function describeFailedWrites(dirName: string, count: number, error: string): string {
  return count === 1
    ? `A file could not be written to ${dirName}: ${error}`
    : `${count} files could not be written to ${dirName}. The first is ${error}`;
}

/**
 * The beforeunload guard (§4.5.4b): only when closing the tab would LOSE something.
 *
 * A browser shows this as a generic box the user cannot read around, so firing it needlessly trains them
 * to click through it. A conversation that is still being saved is not a reason: what is waiting is
 * written when the page is hidden, and a reply the tab missed comes back when the chat is opened again.
 */
export function shouldWarnBeforeUnload({ chat, files }: FolderSaveFacts): boolean {
  return chat.status === 'failed' || files?.error !== undefined || (files?.pending ?? 0) > 0;
}

/* ------------------------------------------------------------------ branches (§4.13a) */

/**
 * What the Branch menu says, and what it will not let you press.
 *
 * A sibling of {@link describeSaveStatus}, and here for the same reason: **every user-facing string
 * about branches comes from a tested function, never invented in a component.** The two things this
 * buys are the two things the header keeps getting wrong — the git-jargon sweep can only cover words
 * it can reach, and a control that is dead for a reason is only honest if the reason travels with it.
 */
export interface BranchStateFacts {
  /** The project has a complete link tuple (§4.5.4b). Everything here is unavailable without one. */
  linked: boolean;

  /** The branch the project is on. Absent while the status has not loaded. */
  branch?: string;

  /** The repository's default branch, READ from the provider — never guessed. */
  defaultBranch?: string;

  /** Where the code lives, for the copy. */
  provider?: 'github' | 'gitlab';

  /** The commit the platform last agreed with. Absent = linked but never pushed. */
  lastSyncedCommitSha?: string;
}

export interface BranchStateView {
  /**
   * The submenu's trigger, which IS the read-only current-branch row (requirement 75).
   *
   * 🔴 It is not the chip's label. The header row is right-aligned, so a control that grows with
   * unbounded user-chosen text shoves everything left — measured 16px → 486px when the preview booted
   * — and truncating was considered and rejected, because `feature/boost-…` is ambiguous between
   * exactly the branches a user is most likely to confuse.
   */
  triggerLabel: string;

  /** Why the group is unavailable, or `undefined` when it is. Never an empty menu with dead rows. */
  unavailableReason?: string;

  /**
   * May we offer to open a pull request on the provider's site?
   *
   * ⚠️ The FIELD keeps the neutral name; the LABEL says "Open a pull request" (owner, 2026-08-22).
   * Deliberate: GitLab calls the same thing a merge request, so the field describes the capability
   * and the component chooses the word. Renaming this to match one provider's vocabulary would make
   * the GitLab case read as a bug in the code rather than as a choice in the copy.
   */
  canOpenChangeRequest: boolean;

  /** The confirmation body for Discard. Names the branch, and says the change is recoverable. */
  discardWarning: string;

  /**
   * The confirmation body for Delete.
   *
   * ⚠️ It states plainly that the platform cannot bring the branch back. It is the ONE operation in
   * this feature with no undo — a checkpoint is a snapshot of FILES and cannot restore a remote ref —
   * and a destructive dialog that implies the usual safety net is worse than no dialog.
   */
  deleteWarning: string;
}

export function describeBranchState(facts: BranchStateFacts): BranchStateView {
  const where = facts.provider === 'gitlab' ? 'GitLab' : 'GitHub';
  const branch = facts.branch;

  /*
   * The trigger has to say something before the status loads, and "Branch" alone would read as a
   * button rather than as the answer to "which branch am I on?". Naming the unloaded state is honest
   * and momentary.
   */
  const triggerLabel = branch ? `Branch: ${branch}` : 'Branch';

  if (!facts.linked) {
    return {
      triggerLabel: 'Branch',

      /*
       * EXPLAINED AND UNAVAILABLE, never dead items. A greyed row with no reason is indistinguishable
       * from a broken one, and the fix is one action away — so the sentence names it.
       */
      unavailableReason: `Save this project to ${where} first — branches live in your repository.`,
      canOpenChangeRequest: false,
      discardWarning: '',
      deleteWarning: '',
    };
  }

  return {
    triggerLabel,
    canOpenChangeRequest: canOfferChangeRequest(facts),
    discardWarning:
      `This replaces every file in the project with the version saved to ${branch ?? 'your repository'}. ` +
      'Your current files are checkpointed first, so you can undo it.',
    deleteWarning:
      'Deleting a branch happens in your repository, and we cannot bring it back. ' +
      'Any work that is only on that branch is gone.',
  };
}

/**
 * May the "Open a pull request" item be offered?
 *
 * 🔴 Offered only when it can WORK. Both refusals produce an empty compare page on the provider's own
 * site, which reads as our button being broken rather than as the state it actually reflects.
 *
 * ⚠️ Duplicated in shape by `canOpenPullRequest` in `~/lib/git/provider-urls`, which is the one the
 * URL builder uses — and that is deliberate, not drift: this module is client-safe COPY and that one
 * is client-safe LINK BUILDING, and making either import the other drags one concern into the other's
 * bundle for a three-line predicate. They are pinned against each other by a spec that drives both.
 */
function canOfferChangeRequest(facts: BranchStateFacts): boolean {
  if (!facts.branch) {
    return false;
  }

  if (facts.defaultBranch && facts.branch === facts.defaultBranch) {
    return false;
  }

  return Boolean(facts.lastSyncedCommitSha);
}
