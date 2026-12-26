/**
 * The projects folder as the dashboard and the sidebar show it (SPEC §4.1, §4.5.4d).
 *
 * One reading, two views: `refreshProjectLibrary` reads the folder, asks the server which of the projects
 * belong to this account, and publishes the result. Nothing polls. It runs when a view opens, when the
 * window gets focus, when the folder or the account changes, and after this app's own actions.
 */
import { atom } from 'nanostores';
import { localViewerStore } from '~/lib/persistence/local-owner';
import { createScopedLogger } from '~/utils/logger';
import { listLocalProjects, localProjectState, type LocalProjectState } from './index';
import { ownerKeyFor } from './handles';
import type { LocalProjectEntry } from './project-format';
import { knownOwnership, type ProjectOwnership } from './project-ownership';
import { askOrRestoreOwnership } from './restore-project';
import { readRememberedProjects, rememberProjects, type RememberedProject } from './remembered-projects';

const logger = createScopedLogger('project-library');

export type ProjectEntry = Extract<LocalProjectEntry, { kind: 'project' }>;

/** Why a folder is offered with *Use this project* instead of being opened. */
export type ClaimReason = 'no-marker' | 'duplicate-id' | 'other-account';

/** One card of the dashboard. A `project` is `confirmed` once the server has said it is this account's. */
export type LibraryItem =
  | { kind: 'project'; folderName: string; entry: ProjectEntry; confirmed: boolean }
  | { kind: 'claimable'; folderName: string; name: string; reason: ClaimReason }
  | { kind: 'unreadable'; folderName: string; message: string };

export type ProjectLibraryState =
  | { status: 'checking' }
  | { status: 'signed-out' }

  /** This browser cannot write to a folder, so it cannot build. */
  | { status: 'unsupported' }

  /** No projects folder has been chosen for this account on this computer. */
  | { status: 'no-folder' }

  /** The browser needs a click before it may read the folder again. */
  | { status: 'locked'; folderName: string; remembered: RememberedProject[] }
  | { status: 'ready'; folderName: string; items: LibraryItem[] }
  | { status: 'failed'; message: string };

export const projectLibrary = atom<ProjectLibraryState>({ status: 'checking' });

/** The newest published run; an older one that finishes late is dropped. */
let latestRun = 0;

/**
 * Read the folder again and publish what is in it. Never prompts and never throws.
 * @param options.askAgain - Ask the server about every project, not only the ones it has not answered yet.
 *   Use it when a view opens: a game may have been published since.
 */
export async function refreshProjectLibrary(options: { askAgain?: boolean } = {}): Promise<void> {
  const run = ++latestRun;

  const publish = (state: ProjectLibraryState): void => {
    if (run === latestRun) {
      projectLibrary.set(state);
    }
  };

  let entries: LocalProjectEntry[] | undefined;

  try {
    entries = await listLocalProjects();
  } catch (error) {
    logger.warn(`Could not read the projects folder: ${(error as Error)?.message}`);
    publish({ status: 'failed', message: describeReadFailure(error) });

    return;
  }

  const folder = localProjectState.get();

  if (!entries || folder.kind !== 'connected') {
    publish(stateWithoutFolder(folder));
    return;
  }

  const projects = entries.filter(isProjectEntry);

  publish({ status: 'ready', folderName: folder.folderName, items: toLibraryItems(entries) });

  const unanswered = projects.filter(({ data }) => options.askAgain || !knownOwnership(data.projectId));

  await Promise.all(unanswered.map(askOrRestoreOwnership));

  if (run !== latestRun) {
    return;
  }

  const items = toLibraryItems(entries);

  publish({ status: 'ready', folderName: folder.folderName, items });
  rememberProjects(items.filter(isOwnProject).map(({ folderName, entry }) => ({ folderName, name: entry.data.name })));
}

function isProjectEntry(entry: LocalProjectEntry): entry is ProjectEntry {
  return entry.kind === 'project';
}

function isOwnProject(item: LibraryItem): item is Extract<LibraryItem, { kind: 'project' }> {
  return item.kind === 'project';
}

function toLibraryItems(entries: readonly LocalProjectEntry[]): LibraryItem[] {
  return entries.map((entry): LibraryItem => {
    const { folderName } = entry;

    switch (entry.kind) {
      case 'project':
        return toProjectItem(entry, knownOwnership(entry.data.projectId));
      case 'unclaimed':
        return { kind: 'claimable', folderName, name: folderName, reason: entry.reason };
      default:
        return { kind: 'unreadable', folderName, message: entry.message };
    }
  });
}

function toProjectItem(entry: ProjectEntry, ownership: ProjectOwnership | undefined): LibraryItem {
  const { folderName } = entry;

  if (ownership?.status === 'not-owned') {
    return { kind: 'claimable', folderName, name: entry.data.name || folderName, reason: 'other-account' };
  }

  return {
    kind: 'project',
    folderName,
    entry,
    confirmed: ownership?.status === 'owned',
  };
}

function stateWithoutFolder(folder: LocalProjectState): ProjectLibraryState {
  switch (folder.kind) {
    case 'unavailable':
      return { status: 'unsupported' };
    case 'signed-out':
      return { status: 'signed-out' };
    case 'unset':
      return { status: 'no-folder' };
    case 'needs-permission':
      return { status: 'locked', folderName: folder.folderName, remembered: readRememberedProjects() };
    default:
      return { status: 'checking' };
  }
}

function describeReadFailure(error: unknown): string {
  if (error instanceof Error && error.name === 'NotFoundError') {
    return 'Your projects folder is not where it was. It may have been moved, renamed or deleted, or its drive may not be connected.';
  }

  return `Your projects folder could not be read: ${error instanceof Error ? error.message : String(error)}`;
}

/* --------------------------------------------------------------------------------- keeping it current */

/** Views showing the list right now. The listeners exist only while there is one. */
let watchers = 0;
let stopListening: (() => void) | undefined;

/** What decides which folder is read: a change of this means another reading. */
function folderIdentity(): string {
  const folder = localProjectState.get();
  const folderName = 'folderName' in folder ? folder.folderName : '';

  return [ownerKeyFor(localViewerStore.get()) ?? '', folder.kind, folderName].join('|');
}

function listenForChanges(): () => void {
  const onFocus = (): void => void refreshProjectLibrary();
  let identity = folderIdentity();

  const onFolderState = (): void => {
    const next = folderIdentity();

    // A refresh writes this state itself, so only a real change may start another one.
    if (next !== identity) {
      identity = next;
      void refreshProjectLibrary();
    }
  };

  window.addEventListener('focus', onFocus);

  const stopFolderState = localProjectState.listen(onFolderState);

  return () => {
    window.removeEventListener('focus', onFocus);
    stopFolderState();
  };
}

/**
 * Keep the list current while a view shows it.
 * @returns Stops it again; call it when the view closes.
 */
export function watchProjectLibrary(): () => void {
  watchers++;
  stopListening ??= listenForChanges();

  void refreshProjectLibrary({ askAgain: true });

  let stopped = false;

  return () => {
    if (stopped) {
      return;
    }

    stopped = true;
    watchers--;

    if (watchers === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}
