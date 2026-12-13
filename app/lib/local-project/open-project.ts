/**
 * Opening a project or one of its chats from the dashboard or the sidebar (SPEC §4.1, §4.5.6).
 *
 * The click that opens it is also the gesture the browser needs before it may read the folder again, so a
 * project picked from the remembered list opens the folder first and the project right after.
 */
import { setPendingOpenProject } from '~/lib/persistence/pending-remix';
import { grantFolderAccess, localProjectState } from './index';
import { confirmOwnProject, type ActionRefusal } from './project-actions';

/** `latest` continues the newest chat, `fresh` starts a new one; anything else is the id of a chat. */
export type ChatToOpen = 'latest' | 'fresh' | (string & {});

/** Where the builder takes over an opened project. */
export const BUILDER_PATH = '/';

/**
 * Check the project and hand it to the builder. USER GESTURE: it may ask for access to the folder.
 * @returns Where to go, or why the project cannot be opened.
 */
export async function prepareToOpenProject(
  folderName: string,
  chat: ChatToOpen,
): Promise<{ status: 'done'; path: string; projectId: string } | ActionRefusal> {
  if (localProjectState.get().kind === 'needs-permission' && !(await grantFolderAccess())) {
    return {
      status: 'refused',
      reason: 'folder-closed',
      message: 'Your projects folder was not opened. Allow access to it to open this project.',
    };
  }

  const confirmed = await confirmOwnProject(folderName);

  if (confirmed.status === 'done') {
    setPendingOpenProject(confirmed.projectId, chat);

    return { ...confirmed, path: BUILDER_PATH };
  }

  return confirmed;
}

/**
 * Go to the builder with a real page load, never an in-page navigation. A tab has one sandbox for its whole
 * life and the stores are built on it, so a second project opened in the same page would run on top of the
 * files of the first. The sandbox cannot answer which project it holds on the runtimes that start on their own.
 */
export function goToBuilder(path: string): void {
  window.location.href = path;
}
