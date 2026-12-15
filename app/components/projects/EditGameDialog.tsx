/**
 * Edits a shared game's card from the dashboard, Public or Private in our Gallery included (SPEC §4.8, D15). The
 * build stays as it is.
 */
import { useState } from 'react';
import { useStore } from '@nanostores/react';
import { GameCardFields } from '~/components/share/GameCardFields';
import { FailureNotice } from '~/components/share/ShareNotices';
import { changedCard, draftOfGame, type CardDraft } from '~/components/share/game-card-form';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { PublishedGameError, updatePublishedGame } from '~/lib/share/published-games-client';
import { sessionStore } from '~/lib/stores/session';
import type { PublishedGameCard } from '~/types/published-game';
import { useReturnFocus } from './use-return-focus';

/** Field and form messages of one attempt to save. */
interface SaveProblems {
  title?: string;

  /** Why the server refused the repository address. Shown beside its field. */
  repository?: string;
  form?: string;
}

export interface EditGameDialogProps {
  game: PublishedGameCard;
  onSaved: (game: PublishedGameCard) => void;
  onClose: () => void;
}

function problemsOf(error: unknown): SaveProblems {
  if (error instanceof PublishedGameError && error.field === 'repositoryUrl') {
    return { repository: error.message };
  }

  return { form: error instanceof Error ? error.message : 'Something went wrong. Please try again.' };
}

export function EditGameDialog({ game, onSaved, onClose }: EditGameDialogProps) {
  const { sharingEnabled } = useStore(sessionStore);
  const [draft, setDraft] = useState<CardDraft>(() => draftOfGame(game));
  const [problems, setProblems] = useState<SaveProblems>({});
  const [isSaving, setIsSaving] = useState(false);
  const changes = changedCard(draft, game);
  const hasChanges = Object.keys(changes).length > 0;

  useReturnFocus();

  const close = (): void => {
    if (!isSaving) {
      onClose();
    }
  };

  const changeDraft = (change: Partial<CardDraft>): void => {
    setDraft((current) => ({ ...current, ...change }));
    setProblems((current) => ({
      title: 'title' in change ? undefined : current.title,
      repository: 'repositoryUrl' in change ? undefined : current.repository,
    }));
  };

  const save = async (): Promise<void> => {
    if (draft.title.trim() === '') {
      setProblems({ title: 'Give your game a title.' });

      return;
    }

    setProblems({});
    setIsSaving(true);

    try {
      onSaved(await updatePublishedGame(game.shareId, changes));
    } catch (error) {
      setProblems(problemsOf(error));
      setIsSaving(false);
    }
  };

  // A new address is downloaded once by the server, which takes a while.
  const busyLabel = changes.repositoryUrl ? 'Checking the repository…' : 'Saving…';

  return (
    <DialogRoot open onOpenChange={(open) => !open && close()}>
      <Dialog className="!max-w-lg !w-[90vw]" showCloseButton={false} onBackdrop={close}>
        <div className="p-6 flex flex-col gap-4 max-h-[88vh] overflow-y-auto">
          <div>
            <DialogTitle>Edit game details</DialogTitle>
            {sharingEnabled && (
              <DialogDescription>To share a new version, open its project and press Share.</DialogDescription>
            )}
          </div>
          <GameCardFields
            draft={draft}
            onChange={changeDraft}
            titleError={problems.title}
            repositoryError={problems.repository}
            galleryStatus={game.galleryStatus}
            disabled={isSaving}
          />
          {problems.form && <FailureNotice title="The details were not saved" message={problems.form} />}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogButton type="secondary" onClick={close} disabled={isSaving}>
              Cancel
            </DialogButton>
            <DialogButton type="primary" onClick={() => void save()} disabled={isSaving || !hasChanges}>
              {isSaving ? busyLabel : 'Save details'}
            </DialogButton>
          </div>
        </div>
      </Dialog>
    </DialogRoot>
  );
}
