/**
 * Dropping the browser's own copy of a deleted project (SPEC §4.12): its cached chats, the older
 * copies of its files and the first request it was made with. Its undo history goes with its folder.
 *
 * The persistence modules load only when a project is really deleted, so the project list does not pull them
 * into every page that shows it.
 */
import { exitNewProjectMode } from '~/lib/stores/new-project-mode';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('forget-project');

/** Never throws: what is left behind is a cache nothing lists any more. */
export async function forgetProjectInBrowser(projectId: string): Promise<void> {
  exitNewProjectMode(projectId);

  try {
    const [{ deleteById, getAll, openDatabase }, { deleteBrowserCopies }, { filterOwnedRecords, localViewer }] =
      await Promise.all([
        import('~/lib/persistence/db'),
        import('~/lib/persistence/browser-copies'),
        import('~/lib/persistence/local-owner'),
      ]);
    const db = await openDatabase();

    if (!db) {
      return;
    }

    try {
      const chats = filterOwnedRecords(await getAll(db), localViewer());
      const ownChats = chats.filter((chat) => chat.metadata?.projectId === projectId);

      await Promise.all(ownChats.map((chat) => deleteById(db, chat.id)));
      await deleteBrowserCopies(db, projectId);
    } finally {
      db.close();
    }
  } catch (error) {
    logger.warn(`Could not clear this browser's copy of project ${projectId}: ${(error as Error)?.message}`);
  }
}

/** Drop the browser's cached copy of one deleted chat. Never throws, for the same reason. */
export async function forgetChatInBrowser(chatId: string): Promise<void> {
  try {
    const [{ deleteById, getAll, openDatabase }, { filterOwnedRecords, localViewer }] = await Promise.all([
      import('~/lib/persistence/db'),
      import('~/lib/persistence/local-owner'),
    ]);
    const db = await openDatabase();

    if (!db) {
      return;
    }

    try {
      const chats = filterOwnedRecords(await getAll(db), localViewer());
      const copies = chats.filter((chat) => chat.metadata?.serverChatId === chatId);

      await Promise.all(copies.map((chat) => deleteById(db, chat.id)));
    } finally {
      db.close();
    }
  } catch (error) {
    logger.warn(`Could not clear this browser's copy of chat ${chatId}: ${(error as Error)?.message}`);
  }
}
