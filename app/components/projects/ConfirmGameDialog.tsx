/**
 * Asks before a published game goes away (SPEC §4.8): its owner takes it offline, or staff remove it. Both are
 * for good, so the dialog names the game, and it stays open with the reason when the server refuses.
 */
import { useState, type ReactNode } from 'react';
import { Notice } from '~/components/share/ShareNotices';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { useReturnFocus } from './use-return-focus';

export interface ConfirmGameDialogProps {
  title: string;

  /** What happens, in words the person deciding can check. */
  children: ReactNode;
  confirmLabel: string;
  busyLabel: string;

  /** Heads the reason when `onConfirm` rejects. */
  failureTitle: string;

  /** Takes the keyboard when the game's own button went away with the game. */
  listHeadingId?: string;

  /** Does it, and closes this dialog. Reject with a sentence to show. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmGameDialog(props: ConfirmGameDialogProps) {
  const { title, children, confirmLabel, busyLabel, failureTitle, listHeadingId, onConfirm, onClose } = props;
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  useReturnFocus(listHeadingId);

  const close = (): void => {
    if (!isBusy) {
      onClose();
    }
  };

  const confirm = async (): Promise<void> => {
    setIsBusy(true);
    setProblem(undefined);

    try {
      await onConfirm();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
      setIsBusy(false);
    }
  };

  return (
    <DialogRoot open onOpenChange={(open) => !open && close()}>
      <Dialog className="!max-w-lg !w-[90vw]" showCloseButton={false} onBackdrop={close}>
        <div className="p-6 flex flex-col gap-4 max-h-[88vh] overflow-y-auto">
          <div>
            <DialogTitle className="break-words">{title}</DialogTitle>
            <DialogDescription className="break-words">{children}</DialogDescription>
          </div>
          {problem && (
            <Notice tone="error" title={failureTitle}>
              <span>{problem}</span>
            </Notice>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogButton type="secondary" onClick={close} disabled={isBusy}>
              Cancel
            </DialogButton>
            <DialogButton type="danger" onClick={() => void confirm()} disabled={isBusy}>
              {isBusy ? busyLabel : confirmLabel}
            </DialogButton>
          </div>
        </div>
      </Dialog>
    </DialogRoot>
  );
}
