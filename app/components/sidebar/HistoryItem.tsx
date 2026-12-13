/** One chat in the sidebar: open, rename, export and delete it. */
import { useState, type MouseEvent } from 'react';
import { Checkbox } from '~/components/ui/Checkbox';
import WithTooltip from '~/components/ui/Tooltip';
import { MAX_CHAT_TITLE_LENGTH } from '~/lib/local-project/chat-actions';
import type { SidebarChat } from '~/lib/persistence/chat-list';
import { classNames } from '~/utils/classNames';

export interface HistoryItemProps {
  chat: SidebarChat;

  /** This chat is the one open in this tab. */
  isActive: boolean;
  onOpen: () => void;
  onRename: (title: string) => void;
  onExport: () => void;
  onDelete: () => void;

  /** Rows are being picked for a bulk delete. */
  selectionMode: boolean;
  isSelected: boolean;
  onToggleSelection: () => void;
}

/** A click that asks for a new tab or window is the browser's, not ours. */
function opensElsewhere(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

export function HistoryItem({
  chat,
  isActive,
  onOpen,
  onRename,
  onExport,
  onDelete,
  selectionMode,
  isSelected,
  onToggleSelection,
}: HistoryItemProps) {
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <ChatTitleField
        title={chat.title}
        onDone={(title) => {
          setEditing(false);

          if (title && title !== chat.title) {
            onRename(title);
          }
        }}
      />
    );
  }

  const label = (
    <WithTooltip tooltip={chat.title}>
      <span className="block min-w-0">
        <span className="block truncate">{chat.title}</span>
        <span className="block truncate text-xs text-gray-500 dark:text-gray-500">{chat.projectName}</span>
      </span>
    </WithTooltip>
  );

  return (
    <div
      className={classNames(
        'group relative flex items-center rounded-lg text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-50/80 dark:hover:bg-gray-800/30 transition-colors',
        { 'text-gray-900 dark:text-white bg-gray-50/80 dark:bg-gray-800/30': isActive },
      )}
    >
      {selectionMode ? (
        <label className="flex flex-1 min-w-0 cursor-pointer items-center gap-2 px-3 py-2">
          <Checkbox checked={isSelected} onCheckedChange={onToggleSelection} aria-label={`Select ${chat.title}`} />
          {label}
        </label>
      ) : (
        <>
          <a
            href={`/chat/${chat.chatId}`}
            aria-current={isActive ? 'page' : undefined}
            className="flex-1 min-w-0 rounded-lg px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500"
            onClick={(event) => {
              if (!opensElsewhere(event)) {
                event.preventDefault();
                onOpen();
              }
            }}
          >
            {label}
          </a>
          <div className="flex items-center gap-1 pr-2 w-0 overflow-hidden opacity-0 group-hover:w-auto group-hover:opacity-100 group-focus-within:w-auto group-focus-within:opacity-100 transition-opacity">
            <ChatActionButton label="Export" chatTitle={chat.title} icon="i-ph:download-simple" onClick={onExport} />
            <ChatActionButton
              label="Rename"
              chatTitle={chat.title}
              icon="i-ph:pencil-fill"
              onClick={() => setEditing(true)}
            />
            <ChatActionButton
              label="Delete"
              chatTitle={chat.title}
              icon="i-ph:trash"
              className="hover:text-red-500 dark:hover:text-red-400"
              onClick={onDelete}
            />
          </div>
        </>
      )}
    </div>
  );
}

/** Edits the title in place. Enter or leaving the field keeps it, Escape does not (`undefined`). */
function ChatTitleField({ title, onDone }: { title: string; onDone: (title: string | undefined) => void }) {
  const [value, setValue] = useState(title);

  return (
    <div className="px-3 py-2">
      <input
        type="text"
        autoFocus
        aria-label={`New title for ${title}`}
        maxLength={MAX_CHAT_TITLE_LENGTH}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => onDone(value.trim())}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            onDone(undefined);
          }
        }}
        className="w-full bg-white dark:bg-gray-900 text-gray-900 dark:text-white rounded-md px-3 py-1.5 text-sm border border-gray-200 dark:border-gray-800 focus:outline-none focus:ring-1 focus:ring-purple-500/50"
      />
    </div>
  );
}

interface ChatActionButtonProps {
  label: string;
  chatTitle: string;
  icon: string;
  className?: string;
  onClick: () => void;
}

function ChatActionButton({ label, chatTitle, icon, className, onClick }: ChatActionButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={`${label} ${chatTitle}`}
      className={classNames(
        'flex items-center rounded p-1 text-gray-400 dark:text-gray-500 hover:text-purple-500 dark:hover:text-purple-400 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-purple-500',
        className,
      )}
      onClick={onClick}
    >
      <span className={classNames(icon, 'h-4 w-4')} aria-hidden="true" />
    </button>
  );
}
