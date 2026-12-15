/**
 * The Share dialog (SPEC §4.8).
 *
 * Sharing posts the game to our Gallery, as Public or Private (Private first), and gives it a public link on
 * codewrx.games that anyone can play (D15). Here the user writes the game's card, builds, and gets the link;
 * later they change the card, share a new version, or take the game offline. Deploying to their own hosting is
 * the Deploy button's job.
 *
 * It says what leaves the computer and nothing else does: the finished game and its card. The server makes the
 * public link, and this dialog shows it as it came; a link built here would be wrong on every deployed server
 * (the share domain is a server setting, SPEC §2.5 rule 2).
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { PublishedGameError, takePublishedGameOffline, updatePublishedGame } from '~/lib/share/published-games-client';
import type { PublishedGameCard } from '~/types/published-game';
import type { ChecklistFinding } from '~/types/share';
import {
  cardOfNewGame,
  cardOfNewVersion,
  changedCard,
  draftOfGame,
  newCardDraft,
  type CardDraft,
} from './game-card-form';
import { GameCardFields } from './GameCardFields';
import { loadProjectGame, rememberProjectGame, type ProjectGame, type ProjectGameLink } from './project-game';
import { FailureNotice, FindingsNotice, Notice, type ShareFailure } from './ShareNotices';
import { readProjectRemixRepository, useShareGame, type ShareOutcome } from './useShareGame';

interface ShareDialogProps {
  projectId: string;
  isOpen: boolean;
  onClose: () => void;

  /** Suggested as the title when the project's folder has no name for it. */
  defaultTitle?: string;
}

/** What a new game's Share window says sharing is (D15). */
const SHARE_EXPLANATION =
  'Sharing gives your game a public link on codewrx.games that anyone can play, and adds it to our Gallery of ' +
  'games made with codewrx. Want it on your own website instead? Use Deploy.';

/** The toast after a share went through. */
const SHARED_TOAST = 'Your game is shared.';

/**
 * The sentence of an error, or a plain fallback.
 * @param error - Whatever was thrown.
 * @returns A sentence to show.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export function ShareDialog({ projectId, isOpen, onClose, defaultTitle }: ShareDialogProps) {
  const [projectGame, setProjectGame] = useState<ProjectGame | undefined>();
  const [loadError, setLoadError] = useState<string | undefined>();

  const load = useCallback(() => {
    setLoadError(undefined);
    setProjectGame(undefined);
    loadProjectGame(projectId).then(setProjectGame, (error) => setLoadError(messageOf(error)));
  }, [projectId]);

  useEffect(load, [load]);

  return (
    <DialogRoot open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog className="!max-w-lg !w-[90vw]" onClose={onClose}>
        <div className="p-6 flex flex-col gap-4 max-h-[88vh] overflow-y-auto">
          {projectGame ? (
            <LoadedShareDialog
              projectId={projectId}
              projectGame={projectGame}
              defaultTitle={defaultTitle}
              onTakenOffline={load}
              onClose={onClose}
            />
          ) : (
            <>
              <DialogTitle>Share your game</DialogTitle>
              <DialogDescription>{loadError ?? 'Looking up your shared games…'}</DialogDescription>
              {loadError && (
                <div className="flex justify-end">
                  <DialogButton type="primary" onClick={load}>
                    Try again
                  </DialogButton>
                </div>
              )}
            </>
          )}
        </div>
      </Dialog>
    </DialogRoot>
  );
}

interface LoadedShareDialogProps {
  projectId: string;
  projectGame: ProjectGame;
  defaultTitle?: string;

  /** The game is gone: look everything up again. */
  onTakenOffline: () => void;
  onClose: () => void;
}

function LoadedShareDialog({ projectId, projectGame, defaultTitle, onTakenOffline, onClose }: LoadedShareDialogProps) {
  const { games, maxBuildMb, linkedRepositoryUrl } = projectGame;
  const suggestedTitle = projectGame.projectName ?? defaultTitle;
  const [link, setLink] = useState<ProjectGameLink>(projectGame.link);

  /** The game to update when the folder names none. */
  const [chosenGame, setChosenGame] = useState<PublishedGameCard | undefined>();
  const game = link.kind === 'live' ? link.game : chosenGame;

  const [draft, setDraft] = useState<CardDraft>(() =>
    withRemixSetting(game ? draftOfGame(game) : newCardDraft(suggestedTitle)),
  );
  const { isPublishing, publish } = useShareGame();
  const [isSaving, setIsSaving] = useState(false);
  const [findings, setFindings] = useState<ChecklistFinding[]>([]);
  const [awaitsAcknowledgement, setAwaitsAcknowledgement] = useState(false);
  const [titleError, setTitleError] = useState<string | undefined>();
  const [repositoryError, setRepositoryError] = useState<string | undefined>();
  const [failure, setFailure] = useState<ShareFailure | undefined>();
  const [linkProblem, setLinkProblem] = useState<string | undefined>();
  const [badgeProblem, setBadgeProblem] = useState<string | undefined>();
  const isBusy = isPublishing || isSaving;

  const changeDraft = (change: Partial<CardDraft>) => {
    setDraft((current) => ({ ...current, ...change }));

    if ('repositoryUrl' in change) {
      setRepositoryError(undefined);
    }

    if ('title' in change) {
      setTitleError(undefined);
    }
  };

  const chooseGame = (shareId: string) => {
    const chosen = games.find((candidate) => candidate.shareId === shareId);

    setChosenGame(chosen);
    setDraft(withRemixSetting(chosen ? draftOfGame(chosen) : newCardDraft(suggestedTitle)));
    clearMessages();
  };

  /** Before every attempt: an old error above a running build reads as this one failing. */
  const clearMessages = () => {
    setFailure(undefined);
    setTitleError(undefined);
    setRepositoryError(undefined);
    setFindings([]);
    setAwaitsAcknowledgement(false);
  };

  const showGame = (published: PublishedGameCard) => {
    setLink({ kind: 'live', game: published });
    setChosenGame(undefined);
    setDraft(draftOfGame(published));
  };

  const showOutcome = (outcome: ShareOutcome) => {
    switch (outcome.status) {
      case 'published': {
        showGame(outcome.game);
        setLinkProblem(outcome.linkProblem);
        setBadgeProblem(outcome.badgeProblem);
        toast.success(SHARED_TOAST);
        break;
      }
      case 'blocked':
      case 'needs-acknowledgement': {
        setFindings(outcome.findings);
        setAwaitsAcknowledgement(outcome.status === 'needs-acknowledgement');
        break;
      }
      case 'repository-refused': {
        setRepositoryError(outcome.message);
        break;
      }
      case 'error': {
        const title = outcome.buildFailed ? "Your game didn't build, so it wasn't shared" : "Your game wasn't shared";

        setFailure({ title, message: outcome.message, detail: outcome.detail });
        toast.error(outcome.message);
        break;
      }
    }
  };

  /** Clear the old messages and say whether the card can be sent. */
  const prepareCard = (): boolean => {
    clearMessages();

    if (draft.title.trim() === '') {
      setTitleError('Give your game a title.');

      return false;
    }

    return true;
  };

  const doPublish = async () => {
    const acknowledgeWarnings = awaitsAcknowledgement;

    if (!prepareCard()) {
      return;
    }

    const card = game ? cardOfNewVersion(draft, game) : cardOfNewGame(draft);

    showOutcome(await publish({ projectId, card, game, maxBuildMb, acknowledgeWarnings }));
  };

  const changeGame = async (failureTitle: string, change: () => Promise<void>) => {
    clearMessages();
    setIsSaving(true);

    try {
      await change();
    } catch (error) {
      if (error instanceof PublishedGameError && error.field === 'repositoryUrl') {
        setRepositoryError(error.message);
      } else {
        setFailure({ title: failureTitle, message: messageOf(error) });
      }
    } finally {
      setIsSaving(false);
    }
  };

  const saveCard = async (published: PublishedGameCard) => {
    if (!prepareCard()) {
      return;
    }

    await changeGame('The details were not saved', async () => {
      showGame(await updatePublishedGame(published.shareId, changedCard(draft, published)));
      toast.success('Saved.');
    });
  };

  const takeOffline = (published: PublishedGameCard) =>
    changeGame('Your game is still online', async () => {
      await takePublishedGameOffline(published.shareId);
      toast.success('Your game is offline.');

      // A folder that still names the game only leads to the "no longer online" note, so this may fail quietly.
      await rememberProjectGame(projectId, undefined).catch(() => undefined);
      onTakenOffline();
    });

  const saveLink = async (published: PublishedGameCard) => {
    try {
      await rememberProjectGame(projectId, published.shareId);
      setLinkProblem(undefined);
    } catch (error) {
      setLinkProblem(messageOf(error));
    }
  };

  if (link.kind === 'removed') {
    return <RemovedGame title={link.game.title} onClose={onClose} />;
  }

  const liveGame = link.kind === 'live' ? link.game : undefined;
  const messages = (
    <>
      <FindingsNotice findings={findings} />
      {failure && <FailureNotice {...failure} />}
    </>
  );
  const fields = (
    <GameCardFields
      draft={draft}
      onChange={changeDraft}
      titleError={titleError}
      repositoryError={repositoryError}
      linkedRepositoryUrl={linkedRepositoryUrl}
      galleryStatus={game?.galleryStatus}
      disabled={isBusy}
    />
  );
  const uploadNote = (
    <>
      {badgeProblem && (
        <Notice tone="warning" title="Your game's badge was not updated">
          <span>{badgeProblem}</span>
        </Notice>
      )}
      <p className="text-xs text-bolt-elements-textSecondary">
        We upload the finished game (up to {maxBuildMb} MB) and these details. Your project files and chats stay on your
        computer.
      </p>
      <GalleryRulesNote />
    </>
  );

  if (liveGame) {
    const hasChanges = Object.keys(changedCard(draft, liveGame)).length > 0;

    return (
      <>
        <div>
          <DialogTitle>Your game is shared</DialogTitle>
          <DialogDescription>
            Anyone with the link can play it.{' '}
            {liveGame.repositoryUrl ? 'They can remix it too.' : 'Nobody can remix it.'}
          </DialogDescription>
        </div>
        <GameLink url={liveGame.url} />
        {linkProblem && (
          <Notice tone="warning" title="Your project does not remember this game yet">
            <span>
              {linkProblem} Until it is saved, sharing this project again would make a second game with another link.
            </span>
            <DialogButton type="secondary" onClick={() => saveLink(liveGame)}>
              Save it again
            </DialogButton>
          </Notice>
        )}
        {fields}
        {messages}
        {uploadNote}
        <div className="flex flex-wrap justify-between items-center gap-2">
          <TakeOfflineButton onConfirm={() => takeOffline(liveGame)} disabled={isBusy} />
          <div className="ml-auto flex flex-wrap gap-2">
            {hasChanges && (
              <DialogButton type="secondary" onClick={() => saveCard(liveGame)} disabled={isBusy}>
                {isSaving ? 'Saving…' : 'Save details only'}
              </DialogButton>
            )}
            <DialogButton type="primary" onClick={doPublish} disabled={isBusy}>
              {publishLabel({ isPublishing, awaitsAcknowledgement, isUpdate: true })}
            </DialogButton>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div>
        <DialogTitle>Share your game</DialogTitle>
        <DialogDescription>{SHARE_EXPLANATION}</DialogDescription>
      </div>
      <LinkNotice link={link} canChoose={games.length > 0} />
      {games.length > 0 && (
        <GamePicker games={games} chosen={chosenGame?.shareId} onChoose={chooseGame} disabled={isBusy} />
      )}
      {fields}
      {messages}
      {uploadNote}
      <div className="flex justify-end gap-2">
        <DialogButton type="secondary" onClick={onClose}>
          Cancel
        </DialogButton>
        <DialogButton type="primary" onClick={doPublish} disabled={isBusy}>
          {publishLabel({ isPublishing, awaitsAcknowledgement, isUpdate: Boolean(chosenGame) })}
        </DialogButton>
      </div>
    </>
  );
}

/**
 * The words of the Share button for the dialog's state.
 * @param state - Whether a share is running, warnings wait for an answer, and a shared game is updated.
 * @returns The button's label.
 */
function publishLabel(state: { isPublishing: boolean; awaitsAcknowledgement: boolean; isUpdate: boolean }): string {
  if (state.isPublishing) {
    return 'Sharing your game…';
  }

  if (state.awaitsAcknowledgement) {
    return 'Share anyway';
  }

  return state.isUpdate ? 'Share a new version' : 'Share';
}

/**
 * A draft whose empty repository field is filled from the game's own `REMIX_REPOSITORY_URL` (D16).
 * @param draft - The draft as the game or the project gives it.
 * @returns The same draft, or one with the address the game's badge already uses.
 */
function withRemixSetting(draft: CardDraft): CardDraft {
  if (draft.repositoryUrl.trim() !== '') {
    return draft;
  }

  const remixRepositoryUrl = readProjectRemixRepository();

  return remixRepositoryUrl ? { ...draft, repositoryUrl: remixRepositoryUrl } : draft;
}

/** Above the buttons: public games are reviewed, and we may remove any game (D15). */
function GalleryRulesNote() {
  return (
    <p className="text-xs text-bolt-elements-textSecondary">
      Our team reviews public games before the Gallery lists them. We may remove any game that breaks{' '}
      <a
        href="/terms"
        target="_blank"
        rel="noreferrer"
        className="text-purple-600 underline hover:no-underline dark:text-purple-400"
      >
        our rules
      </a>
      .
    </p>
  );
}

function RemovedGame({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <>
      <div>
        <DialogTitle>This game was taken down</DialogTitle>
        <DialogDescription>
          Our team took &ldquo;{title}&rdquo; offline, so this project cannot be shared again. Your project itself is
          untouched.
        </DialogDescription>
      </div>
      <div className="flex justify-end">
        <DialogButton type="secondary" onClick={onClose}>
          Close
        </DialogButton>
      </div>
    </>
  );
}

/** What the user should know before sharing a project whose game we could not match. */
function LinkNotice({ link, canChoose }: { link: ProjectGameLink; canChoose: boolean }) {
  if (link.kind === 'missing') {
    return (
      <Notice tone="warning" title="The game this project was shared as is not online">
        <span>
          It was taken offline, or it belongs to another account. Share it as a new game
          {canChoose ? ', or pick one of your games below' : ''}.
        </span>
      </Notice>
    );
  }

  if (link.kind === 'folder-closed') {
    return (
      <Notice tone="warning" title="Your projects folder is not open">
        <span>
          We cannot tell if this project was shared before. Open the folder first, or you may end up with two games.
        </span>
      </Notice>
    );
  }

  return null;
}

const NEW_GAME = '';

interface GamePickerProps {
  games: PublishedGameCard[];
  chosen?: string;
  onChoose: (shareId: string) => void;
  disabled?: boolean;
}

function GamePicker({ games, chosen, onChoose, disabled }: GamePickerProps) {
  return (
    <label className="flex flex-col gap-1 text-sm text-bolt-elements-textSecondary">
      Share it as
      <select
        className="px-3 py-2 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary"
        value={chosen ?? NEW_GAME}
        onChange={(event) => onChoose(event.target.value)}
        disabled={disabled}
      >
        <option value={NEW_GAME}>A new game</option>
        <optgroup label="Update one of my shared games">
          {games.map((game) => (
            <option key={game.shareId} value={game.shareId}>
              {game.title} ({new Date(game.publishedAt).toLocaleDateString()})
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
}

function GameLink({ url }: { url: string }) {
  const copyLink = () => {
    // Relative in local development; resolved here, never concatenated.
    const absolute = new URL(url, window.location.origin).toString();

    navigator.clipboard.writeText(absolute).then(
      () => toast.success('Link copied.'),
      () => toast.error('The link could not be copied. Select it and copy it yourself.'),
    );
  };

  return (
    <div className="flex items-center gap-2 rounded-lg border border-bolt-elements-borderColor px-3 py-2 bg-bolt-elements-background-depth-2">
      <span className="text-sm text-bolt-elements-textPrimary truncate flex-1">{url}</span>
      <button
        type="button"
        className="i-ph:copy text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
        onClick={copyLink}
        title="Copy link"
        aria-label="Copy link"
      />
      <a
        className="i-ph:arrow-square-out text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
        href={url}
        target="_blank"
        rel="noreferrer"
        title="Open"
        aria-label="Open the game"
      />
    </div>
  );
}

/** Asks once more: the link is not given out again, so everyone who has it loses the game. */
function TakeOfflineButton({ onConfirm, disabled }: { onConfirm: () => void; disabled?: boolean }) {
  const [isAsking, setIsAsking] = useState(false);

  if (!isAsking) {
    return (
      <DialogButton type="danger" onClick={() => setIsAsking(true)} disabled={disabled}>
        Take offline
      </DialogButton>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1 text-xs text-bolt-elements-textSecondary">
      <span>This link will never work again.</span>
      <DialogButton type="danger" onClick={onConfirm} disabled={disabled}>
        Take it offline
      </DialogButton>
      <DialogButton type="secondary" onClick={() => setIsAsking(false)} disabled={disabled}>
        Keep it
      </DialogButton>
    </div>
  );
}
