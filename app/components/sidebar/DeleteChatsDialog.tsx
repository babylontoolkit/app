/** Asks before chats are deleted, one or a selection. It stays open and says why when that does not work. */
import { useState } from 'react';
import { useReturnFocus } from '~/components/projects/use-return-focus';
import { Dialog, DialogButton, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import type { SidebarChat } from '~/lib/persistence/chat-list';

export interface DeleteChatsDialogProps {
  chats: readonly SidebarChat[];

  /** Takes the keyboard when the dialog closes and the chat's row is gone. */
  listHeadingId: string;

  /** Resolves with what went wrong, or with nothing once every chat is deleted. */
  onConfirm: () => Promise<string | undefined>;
  onClose: () => void;
}

export function DeleteChatsDialog({ chats, listHeadingId, onConfirm, onClose }: DeleteChatsDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();
  const isSingle = chats.length === 1;

  useReturnFocus(listHeadingId);

  const close = (): void => {
    if (!deleting) {
      onClose();
    }
  };

  const confirm = async (): Promise<void> => {
    setDeleting(true);
    setError(await onConfirm());
    setDeleting(false);
  };

  return (
    <DialogRoot open onOpenChange={(open) => !open && close()}>
      <Dialog onClose={close} onBackdrop={close}>
        <div className="p-6 bg-white dark:bg-gray-950 rounded-t-lg">
          <DialogTitle className="pr-8 text-gray-900 dark:text-white">
            {isSingle ? 'Delete this chat?' : `Delete ${chats.length} chats?`}
          </DialogTitle>
          <div className="mt-2 space-y-3 text-sm text-gray-600 dark:text-gray-400">
            <ul className="max-h-40 overflow-auto rounded-md border border-gray-200 bg-gray-50 px-3 py-2 space-y-1 dark:border-gray-800 dark:bg-gray-900">
              {chats.map((chat) => (
                <li key={chat.key} className="truncate">
                  <span className="text-gray-900 dark:text-white">{chat.title}</span> in {chat.projectName}
                </li>
              ))}
            </ul>
            <p>
              {isSingle ? 'The conversation is' : 'The conversations are'} deleted from the project folder and cannot be
              brought back. The game itself is not changed.
            </p>
            {error && (
              <p className="text-red-600 dark:text-red-400" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-3 px-6 py-4 bg-gray-50 dark:bg-gray-900 border-t border-gray-100 dark:border-gray-800 rounded-b-lg">
          <DialogButton type="secondary" onClick={close} disabled={deleting}>
            Cancel
          </DialogButton>
          <DialogButton type="danger" onClick={() => void confirm()} disabled={deleting}>
            {deleting ? 'Deleting…' : 'Delete'}
          </DialogButton>
        </div>
      </Dialog>
    </DialogRoot>
  );
}
