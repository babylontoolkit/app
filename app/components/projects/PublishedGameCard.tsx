/** One shared game on its owner's dashboard: where it is online, where it stands in our Gallery, what can be done. */
import { GALLERY_STATE_LABELS } from '~/lib/share/published-games-client';
import type { GalleryStatus, PublishedGameCard as PublishedGame } from '~/types/published-game';
import { classNames } from '~/utils/classNames';
import { CARD_FRAME, CARD_ICON_BUTTON, CARD_MAIN_BUTTON, CHIP } from './control-styles';

export interface PublishedGameCardProps {
  game: PublishedGame;
  onCopyLink: () => void;
  onEdit: () => void;
  onTakeOffline: () => void;
}

/** The colour of each Gallery state's chip. A private game says so, instead of showing nothing (T1 detail 7). */
const GALLERY_CHIP_TONES: Record<GalleryStatus, string> = {
  none: 'bg-bolt-elements-background-depth-3',
  pending: 'bg-yellow-500/10 text-yellow-700 dark:text-yellow-400',
  approved: 'bg-green-500/10 text-green-700 dark:text-green-400',
  rejected: 'bg-bolt-elements-background-depth-3',
};

export function PublishedGameCard({ game, onCopyLink, onEdit, onTakeOffline }: PublishedGameCardProps) {
  const { title, url, description, publishedAt } = game;

  return (
    <article className={CARD_FRAME}>
      <div className="p-4 flex-1 min-w-0">
        <h3 className="text-lg font-medium text-bolt-elements-textPrimary truncate" title={title}>
          {title}
        </h3>
        {description && <p className="mt-1 text-sm text-bolt-elements-textSecondary line-clamp-2">{description}</p>}
        <GameChips game={game} />
        <p className="mt-2 text-xs text-bolt-elements-textTertiary">
          Shared {new Date(publishedAt).toLocaleDateString()}
        </p>
        {!game.removedAt && (
          <p className="mt-1 flex items-center gap-1 text-xs text-bolt-elements-textSecondary">
            <span className="i-ph:link-simple shrink-0" aria-hidden="true" />
            <span className="truncate" title={url}>
              {url.replace(/^https?:\/\//, '')}
            </span>
          </p>
        )}
      </div>
      {game.removedAt ? (
        <p className="border-t border-bolt-elements-borderColor px-4 py-2.5 text-sm text-bolt-elements-textSecondary">
          Our team took this game down. It cannot be changed or shared again.
        </p>
      ) : (
        <div className="flex border-t border-bolt-elements-borderColor text-sm">
          <a href={url} target="_blank" rel="noreferrer" className={CARD_MAIN_BUTTON} aria-label={`Play ${title}`}>
            <span className="i-ph:play" aria-hidden="true" /> Play
          </a>
          <GameAction icon="i-ph:copy" label={`Copy the link of ${title}`} onClick={onCopyLink} />
          <GameAction icon="i-ph:pencil-simple" label={`Edit the details of ${title}`} onClick={onEdit} />
          <GameAction
            icon="i-ph:cloud-slash"
            label={`Take ${title} offline`}
            onClick={onTakeOffline}
            className="hover:text-red-500"
          />
        </div>
      )}
    </article>
  );
}

/** What is true of the game now. A removed one is only that. */
function GameChips({ game }: { game: PublishedGame }) {
  if (game.removedAt) {
    return (
      <p className="mt-2 flex text-xs">
        <span className={classNames(CHIP, 'bg-red-500/10 text-red-600 dark:text-red-400')}>
          <span className="i-ph:prohibit" aria-hidden="true" /> Removed
        </span>
      </p>
    );
  }

  return (
    <p className="mt-2 flex flex-wrap gap-2 text-xs text-bolt-elements-textSecondary">
      <span className={classNames(CHIP, GALLERY_CHIP_TONES[game.galleryStatus])}>
        {game.galleryStatus === 'none' && <span className="i-ph:lock-simple" aria-hidden="true" />}
        {GALLERY_STATE_LABELS[game.galleryStatus]}
      </span>
      {game.repositoryUrl && (
        <span className={classNames(CHIP, 'bg-bolt-elements-background-depth-3')} title={game.repositoryUrl}>
          <span className="i-ph:git-fork" aria-hidden="true" /> Can be remixed
        </span>
      )}
    </p>
  );
}

interface GameActionProps {
  icon: string;

  /** The tooltip and the accessible name. */
  label: string;
  onClick: () => void;
  className?: string;
}

function GameAction({ icon, label, onClick, className }: GameActionProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={classNames(CARD_ICON_BUTTON, 'bg-transparent', className)}
      title={label}
      aria-label={label}
    >
      <span className={icon} aria-hidden="true" />
    </button>
  );
}
