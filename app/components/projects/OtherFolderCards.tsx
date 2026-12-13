/** The dashboard's cards for what is not an open-and-go project: claimable, unreadable, and remembered ones. */
import type { ClaimReason, LibraryItem } from '~/lib/local-project/project-library';
import type { RememberedProject } from '~/lib/local-project/remembered-projects';
import { classNames } from '~/utils/classNames';
import { CARD_FRAME, CARD_MAIN_BUTTON } from './control-styles';

const CLAIM_EXPLANATIONS: Record<ClaimReason, string> = {
  'no-marker': 'A web project in your projects folder that is not set up here yet.',
  'duplicate-id': 'A copy of another project in your projects folder.',
  'other-account': 'This project is from another account. You can use it as a project of your own.',
};

export interface ClaimableFolderCardProps {
  folder: Extract<LibraryItem, { kind: 'claimable' }>;

  /** The projects folder it is in. */
  parentFolderName: string;
  busy: boolean;

  /** Why the last try did not work. */
  error?: string;
  onUse: () => void;
}

/** A folder offered with *Use this project*. Its files stay as they are. */
export function ClaimableFolderCard({ folder, parentFolderName, busy, error, onUse }: ClaimableFolderCardProps) {
  return (
    <article className={classNames(CARD_FRAME, 'border-dashed')} aria-busy={busy}>
      <div className="p-4 flex-1 min-w-0">
        <h3 className="text-lg font-medium text-bolt-elements-textPrimary truncate" title={folder.name}>
          {folder.name}
        </h3>
        <FolderLine parentFolderName={parentFolderName} folderName={folder.folderName} />
        <p className="mt-2 text-sm text-bolt-elements-textSecondary">{CLAIM_EXPLANATIONS[folder.reason]}</p>
        {error && (
          <p className="mt-2 text-sm text-bolt-elements-icon-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="flex border-t border-bolt-elements-borderColor text-sm">
        <button
          type="button"
          disabled={busy}
          onClick={onUse}
          className={classNames(CARD_MAIN_BUTTON, 'disabled:opacity-60')}
          aria-label={`Use this project: ${folder.name}`}
        >
          <span className={busy ? 'i-svg-spinners:90-ring-with-bg' : 'i-ph:folder-plus'} aria-hidden="true" />
          {busy ? 'Setting up…' : 'Use this project'}
        </button>
      </div>
    </article>
  );
}

/** A project whose folder cannot be read. Nothing is offered that could change it. */
export function UnreadableFolderCard({ folder }: { folder: Extract<LibraryItem, { kind: 'unreadable' }> }) {
  return (
    <article className={CARD_FRAME}>
      <div className="p-4 flex-1 min-w-0">
        <h3 className="text-lg font-medium text-bolt-elements-textPrimary truncate" title={folder.folderName}>
          {folder.folderName}
        </h3>
        <p className="mt-2 text-sm text-amber-600 dark:text-amber-400">
          This folder could not be read, so it cannot be opened. Its files are still on your computer.
        </p>
        <p className="mt-2 text-xs text-bolt-elements-textTertiary break-words">{folder.message}</p>
      </div>
    </article>
  );
}

/** A project from the last visit, shown until the folder is open. Opening it opens the folder first. */
export function RememberedProjectCard({
  project,
  parentFolderName,
  busy,
  onOpen,
}: {
  project: RememberedProject;
  parentFolderName: string;
  busy: boolean;
  onOpen: () => void;
}) {
  return (
    <article className={CARD_FRAME} aria-busy={busy}>
      <div className="p-4 flex-1 min-w-0">
        <h3 className="text-lg font-medium text-bolt-elements-textPrimary truncate" title={project.name}>
          {project.name}
        </h3>
        <FolderLine parentFolderName={parentFolderName} folderName={project.folderName} />
      </div>
      <div className="flex border-t border-bolt-elements-borderColor text-sm">
        <button
          type="button"
          disabled={busy}
          onClick={onOpen}
          className={classNames(CARD_MAIN_BUTTON, 'disabled:opacity-60')}
          aria-label={`Open ${project.name}`}
        >
          <span className="i-ph:arrow-square-out" aria-hidden="true" /> Open
        </button>
      </div>
    </article>
  );
}

function FolderLine({ parentFolderName, folderName }: { parentFolderName: string; folderName: string }) {
  return (
    <div
      className="mt-1 flex items-center gap-1 text-xs text-bolt-elements-textTertiary"
      title={`${parentFolderName}/${folderName}`}
    >
      <span className="i-ph:folder-simple shrink-0" aria-hidden="true" />
      <span className="truncate">{folderName}</span>
    </div>
  );
}
