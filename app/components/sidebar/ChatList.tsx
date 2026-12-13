/**
 * The sidebar's chats: every conversation in the project folders, newest first (SPEC §4.5.6).
 *
 * The list is the same reading of the projects folder the dashboard shows. It is taken while the sidebar is
 * open and again after every change made here.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { Button } from '~/components/ui/Button';
import { grantFolderAccess } from '~/lib/local-project';
import { deleteProjectChat, readProjectChat, renameProjectChat } from '~/lib/local-project/chat-actions';
import { goToBuilder, prepareToOpenProject } from '~/lib/local-project/open-project';
import { projectLibrary, refreshProjectLibrary, type ProjectLibraryState } from '~/lib/local-project/project-library';
import { chatMetadata, description } from '~/lib/persistence';
import { chatsOfProjects, searchChats, type SidebarChat } from '~/lib/persistence/chat-list';
import { streamingState } from '~/lib/stores/streaming';
import { classNames } from '~/utils/classNames';
import { binDates } from './date-binning';
import { DeleteChatsDialog } from './DeleteChatsDialog';
import { HistoryItem } from './HistoryItem';

const NO_CHATS: SidebarChat[] = [];
const HEADING_ID = 'your-chats';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Offer a chat as a JSON file, in the form *Import chat* reads. */
async function downloadChat(chat: SidebarChat): Promise<void> {
  const { messages } = await readProjectChat(chat);
  const content = JSON.stringify({ messages, description: chat.title, exportDate: new Date().toISOString() }, null, 2);
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const link = document.createElement('a');

  link.href = url;
  link.download = `chat-${chat.chatId}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export function ChatList() {
  const library = useStore(projectLibrary);
  const openChat = useStore(chatMetadata);
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState<SidebarChat[]>();

  const chats = useMemo(() => (library.status === 'ready' ? chatsOfProjects(library.items) : NO_CHATS), [library]);
  const shownChats = useMemo(() => searchChats(chats, query), [chats, query]);
  const selectedChats = chats.filter((chat) => selectedKeys.has(chat.key));
  const allSelected = shownChats.length > 0 && shownChats.every((chat) => selectedKeys.has(chat.key));

  const isActive = (chat: SidebarChat): boolean =>
    chat.chatId === openChat?.serverChatId && chat.projectId === openChat.projectId;

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    await refreshProjectLibrary({ askAgain: true });
    setRefreshing(false);
  };

  const leaveSelectionMode = (): void => {
    setSelectionMode(false);
    setSelectedKeys(new Set());
  };

  const toggleSelected = (key: string): void => {
    setSelectedKeys((current) => {
      const next = new Set(current);

      if (!next.delete(key)) {
        next.add(key);
      }

      return next;
    });
  };

  const toggleAll = (): void => {
    setSelectedKeys((current) => {
      const next = new Set(current);

      for (const { key } of shownChats) {
        if (allSelected) {
          next.delete(key);
        } else {
          next.add(key);
        }
      }

      return next;
    });
  };

  const open = async (chat: SidebarChat): Promise<void> => {
    const result = await prepareToOpenProject(chat.folderName, chat.chatId);

    if (result.status === 'done') {
      goToBuilder(result.path);
    } else {
      toast.error(result.message);
    }
  };

  const rename = async (chat: SidebarChat, title: string): Promise<void> => {
    try {
      await renameProjectChat(chat, title);

      // The open chat saves itself with the title it holds, which would undo the rename.
      if (isActive(chat)) {
        description.set(title);
      }
    } catch (error) {
      toast.error(`The chat could not be renamed: ${messageOf(error)}`);
    }

    await refreshProjectLibrary();
  };

  const exportChat = async (chat: SidebarChat): Promise<void> => {
    try {
      await downloadChat(chat);
    } catch (error) {
      toast.error(`The chat could not be exported: ${messageOf(error)}`);
    }
  };

  const deleteChats = async (chosen: readonly SidebarChat[]): Promise<string | undefined> => {
    if (chosen.some(isActive) && streamingState.get()) {
      return 'The open chat is still being answered. Stop it first, then delete it.';
    }

    const problems: string[] = [];
    let isOpenChatGone = false;

    // One after another: each one settles with the server before its file goes.
    for (const chat of chosen) {
      try {
        await deleteProjectChat(chat);
        isOpenChatGone ||= isActive(chat);
      } catch (error) {
        problems.push(`"${chat.title}" was not deleted: ${messageOf(error)}`);
      }
    }

    if (isOpenChatGone) {
      // Only a page load lets go of the open chat; staying would save it again.
      window.location.href = '/';
      return undefined;
    }

    await refreshProjectLibrary();

    if (problems.length > 0) {
      return problems.join(' ');
    }

    setDeleting(undefined);
    leaveSelectionMode();
    toast.success(chosen.length === 1 ? 'Chat deleted' : `${chosen.length} chats deleted`);

    return undefined;
  };

  return (
    <>
      <div className="px-4 pb-3 space-y-3">
        <div className="relative w-full">
          <div className="absolute left-3 top-1/2 z-1 -translate-y-1/2 pointer-events-none" aria-hidden="true">
            <span className="block i-ph:magnifying-glass h-4 w-4 text-gray-400 dark:text-gray-500" />
          </div>
          <input
            className="w-full bg-gray-50 dark:bg-gray-900 relative pl-9 pr-3 py-2 rounded-lg focus:outline-none focus:ring-1 focus:ring-purple-500/50 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-500 border border-gray-200 dark:border-gray-800"
            type="search"
            placeholder="Search chats..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search chats"
          />
        </div>
        <div className="flex gap-2">
          <a
            href="/"
            className="flex-1 flex gap-2 items-center bg-purple-50 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300 hover:bg-purple-100 dark:hover:bg-purple-500/20 rounded-lg px-4 py-2 transition-colors"
          >
            <span className="inline-block i-ph:plus-circle h-4 w-4" aria-hidden="true" />
            <span className="text-sm font-medium">Start new chat</span>
          </a>
          <button
            type="button"
            onClick={() => (selectionMode ? leaveSelectionMode() : setSelectionMode(true))}
            className={classNames(
              'flex gap-1 items-center rounded-lg px-3 py-2 transition-colors',
              selectionMode
                ? 'bg-purple-600 dark:bg-purple-500 text-white border border-purple-700 dark:border-purple-600'
                : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700',
            )}
            title={selectionMode ? 'Stop selecting' : 'Select chats to delete'}
            aria-label={selectionMode ? 'Stop selecting' : 'Select chats to delete'}
          >
            <span className={selectionMode ? 'i-ph:x h-4 w-4' : 'i-ph:check-square h-4 w-4'} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between text-sm px-4 py-2">
        <div className="flex items-center gap-1.5">
          <div id={HEADING_ID} tabIndex={-1} className="font-medium text-gray-600 dark:text-gray-400 outline-none">
            Your Chats
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="flex items-center rounded-md p-1 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-60"
            title="Refresh the chat list"
            aria-label="Refresh the chat list"
          >
            <span className={classNames('i-ph:arrows-clockwise h-3.5 w-3.5', { 'animate-spin': refreshing })} />
          </button>
        </div>
        {selectionMode && (
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={toggleAll} disabled={shownChats.length === 0}>
              {allSelected ? 'Deselect all' : 'Select all'}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setDeleting(selectedChats)}
              disabled={selectedChats.length === 0}
            >
              Delete selected
            </Button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-auto px-3 pb-3">
        {shownChats.length === 0 && <EmptyChatList library={library} isSearching={chats.length > 0} />}
        {binDates(shownChats).map(({ category, items }) => (
          <div key={category} className="mt-2 first:mt-0 space-y-1">
            <div className="text-xs font-medium text-gray-500 dark:text-gray-400 sticky top-0 z-1 bg-white dark:bg-gray-950 px-4 py-1">
              {category}
            </div>
            <div className="space-y-0.5 pr-1">
              {items.map((chat) => (
                <HistoryItem
                  key={chat.key}
                  chat={chat}
                  isActive={isActive(chat)}
                  onOpen={() => void open(chat)}
                  onRename={(title) => void rename(chat, title)}
                  onExport={() => void exportChat(chat)}
                  onDelete={() => setDeleting([chat])}
                  selectionMode={selectionMode}
                  isSelected={selectedKeys.has(chat.key)}
                  onToggleSelection={() => toggleSelected(chat.key)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      {deleting && (
        <DeleteChatsDialog
          chats={deleting}
          listHeadingId={HEADING_ID}
          onConfirm={() => deleteChats(deleting)}
          onClose={() => setDeleting(undefined)}
        />
      )}
    </>
  );
}

/** Why there is no chat to show, and the one thing to do about it. */
function EmptyChatList({ library, isSearching }: { library: ProjectLibraryState; isSearching: boolean }) {
  switch (library.status) {
    case 'ready':
      return <Note>{isSearching ? 'No matches found' : 'No previous conversations'}</Note>;
    case 'locked':
      return (
        <div className="px-4 space-y-3">
          <Note inset={false}>
            Your chats are in your projects folder. Your browser needs one click before it may read it again.
          </Note>
          <Button variant="outline" size="sm" onClick={() => void grantFolderAccess()}>
            Open my projects folder
          </Button>
        </div>
      );
    case 'no-folder':
      return <Note>Your chats are kept with your projects. Choose a projects folder on the dashboard first.</Note>;
    case 'unsupported':
      return <Note>This browser cannot open projects, so there are no chats to show.</Note>;
    case 'signed-out':
      return <Note>Sign in to see your chats.</Note>;
    case 'failed':
      return <Note>{library.message}</Note>;
    default:
      return <Note>Looking for your chats…</Note>;
  }
}

function Note({ children, inset = true }: { children: ReactNode; inset?: boolean }) {
  return <p className={classNames('text-gray-500 dark:text-gray-400 text-sm', { 'px-4': inset })}>{children}</p>;
}
