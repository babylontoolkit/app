/**
 * Asks before a project folder is deleted (SPEC §4.1). It names the exact folder, because what goes is on the
 * user's own disk and does not come back, and it stays open with the reason when the delete is refused.
 */
import { useState } from 'react';
import { Checkbox } from '~/components/ui/Checkbox';
import { Dialog, DialogButton, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import type { DeletePreview } from '~/lib/local-project/project-actions';
import { useReturnFocus } from './use-return-focus';

export interface DeleteProjectDialogProps {
  preview: DeletePreview;

  /** The folder the user picked, so the path shown is the one in their file manager. */
  parentFolderName: string;

  /** Takes the keyboard when the dialog closes and the project's card is gone. */
  listHeadingId: string;

  /** Resolves with what to show when the project is not (completely) deleted. */
  onConfirm: (options: { takeOffline: boolean }) => Promise<DeleteProblem | undefined>;
  onClose: () => void;
}

export interface DeleteProblem {
  message: string;

  /** The project is gone and the message says what is left of it, so trying again is pointless. */
  isFinal: boolean;
}

const OFFLINE_CHECKBOX_ID = 'delete-take-game-offline';

export function DeleteProjectDialog({
  preview,
  parentFolderName,
  listHeadingId,
  onConfirm,
  onClose,
}: DeleteProjectDialogProps) {
  const { name, folderName, hasGit, shareId } = preview;
  const [takeOffline, setTakeOffline] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [problem, setProblem] = useState<DeleteProblem>();

  useReturnFocus(listHeadingId);

  const close = (): void => {
    if (!deleting) {
      onClose();
    }
  };

  const confirm = async (): Promise<void> => {
    setDeleting(true);
    setProblem(undefined);

    const nextProblem = await onConfirm({ takeOffline });

    // Without a problem the caller closes this dialog.
    if (nextProblem) {
      setProblem(nextProblem);
      setDeleting(false);
    }
  };

  return (
    <DialogRoot open onOpenChange={(open) => !open && close()}>
      <Dialog onClose={close} onBackdrop={close}>
        <div className="p-6 bg-white dark:bg-gray-950 rounded-t-lg">
          <DialogTitle className="pr-8 text-gray-900 dark:text-white">
            {problem?.isFinal ? 'Deleted, but not everything' : 'Delete this project?'}
          </DialogTitle>
          <div className="mt-2 space-y-3 text-sm text-gray-600 dark:text-gray-400">
            {!problem?.isFinal && (
              <>
                <p>
                  <span className="font-medium text-gray-900 dark:text-white">{name}</span> and everything in its folder
                  will be deleted from this computer, chats included. It does not go to the Trash and cannot be undone.
                </p>
                <p className="flex items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 font-mono text-xs text-gray-900 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100">
                  <span className="i-ph:folder-simple shrink-0" aria-hidden="true" />
                  <span className="break-all">{`${parentFolderName}/${folderName}`}</span>
                </p>
                {hasGit && (
                  <p className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
                    <span className="i-ph:warning-circle mt-0.5 shrink-0" aria-hidden="true" />
                    This folder contains a Git repository (.git). Anything you have not pushed is lost with it.
                  </p>
                )}
                {shareId && (
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id={OFFLINE_CHECKBOX_ID}
                      className="mt-0.5"
                      checked={takeOffline}
                      disabled={deleting}
                      onCheckedChange={(checked) => setTakeOffline(checked === true)}
                    />
                    <label htmlFor={OFFLINE_CHECKBOX_ID} className="cursor-pointer">
                      <span className="text-gray-900 dark:text-white">Also take the game offline</span>
                      <span className="block text-xs">
                        Leave this off and people can keep playing it at its public link.
                      </span>
                    </label>
                  </div>
                )}
              </>
            )}
            {problem && (
              <p
                className={problem.isFinal ? 'text-gray-900 dark:text-white' : 'text-red-600 dark:text-red-400'}
                role="alert"
              >
                {problem.message}
              </p>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-3 px-6 py-4 bg-gray-50 dark:bg-gray-900 border-t border-gray-100 dark:border-gray-800 rounded-b-lg">
          <DialogButton type="secondary" onClick={close} disabled={deleting}>
            {problem?.isFinal ? 'Close' : 'Cancel'}
          </DialogButton>
          {!problem?.isFinal && (
            <DialogButton type="danger" onClick={() => void confirm()} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete project'}
            </DialogButton>
          )}
        </div>
      </Dialog>
    </DialogRoot>
  );
}
