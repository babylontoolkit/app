/**
 * The landing page's import button.
 *
 * Importing a chat is not offered here: a chat is kept in the folder of its project, and on this page no project
 * is open. It is in Settings → Data, and adds to the project that is open.
 */
import type { Message } from 'ai';
import { ImportFolderButton } from '~/components/chat/ImportFolderButton';
import { classNames } from '~/utils/classNames';

export function ImportButtons(importChat: ((description: string, messages: Message[]) => Promise<void>) | undefined) {
  return (
    <div className="flex flex-col items-center justify-center w-auto">
      <ImportFolderButton
        importChat={importChat}
        className={classNames(
          'gap-2 bg-bolt-elements-background-depth-1',
          'text-bolt-elements-textPrimary',
          'hover:bg-bolt-elements-background-depth-2',
          'border border-[rgba(0,0,0,0.08)] dark:border-[rgba(255,255,255,0.08)]',
          'h-10 px-4 py-2 min-w-[120px] justify-center',
          'transition-all duration-200 ease-in-out rounded-lg',
        )}
      />
    </div>
  );
}
