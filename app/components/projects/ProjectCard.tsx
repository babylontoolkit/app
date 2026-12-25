/** One project of the projects folder on the dashboard: what it is, where it is, and what can be done with it. */
import { useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { GIT_SYNC_ENABLED } from '~/lib/git/git-sync';
import { platformOrDefault } from '~/lib/registry/platforms';
import type { LibraryItem } from '~/lib/local-project/project-library';
import type { LocalGitLink } from '~/lib/local-project/project-format';
import { MAX_PROJECT_NAME_LENGTH } from '~/lib/persistence/projects';
import type { GamePlatformId } from '~/types/game-registry';
import { classNames } from '~/utils/classNames';
import { CARD_FRAME, CARD_ICON_BUTTON, CARD_MAIN_BUTTON, CHIP } from './control-styles';

export interface ProjectCardActions {
  onOpen: () => void;
  onNewChat: () => void;
  onDuplicate: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}

export interface ProjectCardProps extends ProjectCardActions {
  project: Extract<LibraryItem, { kind: 'project' }>;

  /** The projects folder it is in. */
  parentFolderName: string;

  /** The friendly name of the starter it was made from, when the registry knows it. */
  templateTitle?: string;

  /** An action on this project is running. */
  busy: boolean;

  /** The project has a Game Backend (supabase-game-backend T6). */
  hasBackend?: boolean;
}

export function ProjectCard({
  project,
  parentFolderName,
  templateTitle,
  busy,
  hasBackend = false,
  ...actions
}: ProjectCardProps) {
  const { folderName, entry } = project;
  const { data, chats, unreadableChats } = entry;
  const name = data.name || folderName;
  const [renaming, setRenaming] = useState(false);

  return (
    <article className={classNames(CARD_FRAME, { 'opacity-60 pointer-events-none': busy })} aria-busy={busy}>
      <div className="p-4 flex-1 min-w-0">
        {renaming ? (
          <ProjectNameField
            name={name}
            onDone={(nextName) => {
              setRenaming(false);

              if (nextName && nextName !== name) {
                actions.onRename(nextName);
              }
            }}
          />
        ) : (
          <button
            type="button"
            onClick={actions.onOpen}
            className="block max-w-full text-left text-lg font-medium text-bolt-elements-textPrimary truncate hover:text-accent"
            title={name}
          >
            {name}
          </button>
        )}

        <div className="flex items-center flex-wrap gap-2 mt-2 text-xs text-bolt-elements-textSecondary">
          {templateTitle && (
            <span className={classNames(CHIP, 'bg-bolt-elements-background-depth-3')}>
              <span className="i-ph:game-controller" aria-hidden="true" /> {templateTitle}
            </span>
          )}
          <PlatformBadge platform={data.platform} />
          {data.publishedShareId && (
            <span className={classNames(CHIP, 'bg-green-500/10 text-green-600 dark:text-green-500')}>
              <span className="i-ph:globe-simple" aria-hidden="true" /> Shared
            </span>
          )}
          {GIT_SYNC_ENABLED && data.gitLink && <RepositoryBadge link={data.gitLink} />}
          {hasBackend && (
            <span className={classNames(CHIP, 'bg-bolt-elements-background-depth-3')}>
              <span className="i-ph:cloud" aria-hidden="true" /> Backend
            </span>
          )}
        </div>

        <div className="mt-2 text-xs text-bolt-elements-textTertiary flex items-center flex-wrap gap-x-1.5 gap-y-1">
          <span className="inline-flex items-center gap-1 min-w-0" title={`${parentFolderName}/${folderName}`}>
            <span className="i-ph:folder-simple shrink-0" aria-hidden="true" />
            <span className="truncate">{folderName}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span>{formatUpdated(entry.modifiedAt)}</span>
          <span aria-hidden="true">·</span>
          <span>{describeChatCount(chats.length)}</span>
        </div>

        {unreadableChats && unreadableChats.length > 0 && (
          <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
            {unreadableChats.length === 1
              ? 'One chat could not be read. Its file is still in the project folder.'
              : `${unreadableChats.length} chats could not be read. Their files are still in the project folder.`}
          </p>
        )}
      </div>

      <div className="flex border-t border-bolt-elements-borderColor text-sm">
        <button type="button" onClick={actions.onOpen} className={CARD_MAIN_BUTTON} aria-label={`Open ${name}`}>
          <span className="i-ph:arrow-square-out" aria-hidden="true" /> Open
        </button>
        <CardAction icon="i-ph:chat-teardrop-dots" label={`New chat in ${name}`} onClick={actions.onNewChat} />
        <CardAction icon="i-ph:copy" label={`Duplicate ${name}`} onClick={actions.onDuplicate} />
        <CardAction icon="i-ph:pencil-simple" label={`Rename ${name}`} onClick={() => setRenaming(true)} />
        <CardAction
          icon="i-ph:trash"
          label={`Delete ${name}`}
          onClick={actions.onDelete}
          className="hover:text-red-500"
        />
      </div>
    </article>
  );
}

interface CardActionProps {
  icon: string;

  /** The tooltip and the accessible name. */
  label: string;
  onClick: () => void;
  className?: string;
}

function CardAction({ icon, label, onClick, className }: CardActionProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={classNames(CARD_ICON_BUTTON, className)}
      title={label}
      aria-label={label}
    >
      <span className={icon} aria-hidden="true" />
    </button>
  );
}

/** Edits the name in place. Enter or leaving the field keeps it, Escape does not (`undefined`). */
function ProjectNameField({ name, onDone }: { name: string; onDone: (name: string | undefined) => void }) {
  const [value, setValue] = useState(name);

  return (
    <input
      autoFocus
      aria-label={`New name for ${name}`}
      maxLength={MAX_PROJECT_NAME_LENGTH}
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
      className="w-full bg-bolt-elements-background-depth-1 text-bolt-elements-textPrimary rounded-md px-2 py-1 text-sm border border-bolt-elements-borderColor focus:outline-none focus:ring-2 focus:ring-accent-500"
    />
  );
}

/** The game platform a project is built on; absent (an older project) reads as BabylonJS. */
function PlatformBadge({ platform }: { platform?: GamePlatformId }) {
  const platformRow = platformOrDefault(platform);

  return (
    <span
      data-platform-badge={platformRow.id}
      className={classNames(
        CHIP,
        'border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 text-bolt-elements-textSecondary',
      )}
      title="Game platform"
    >
      <span className="i-ph:cube" aria-hidden="true" /> {platformRow.label}
    </span>
  );
}

function RepositoryBadge({ link }: { link: LocalGitLink }) {
  const isGitLab = link.provider === 'gitlab';

  return (
    <span
      className={classNames(CHIP, 'bg-bolt-elements-background-depth-3')}
      title={`Linked to ${isGitLab ? 'GitLab' : 'GitHub'}, branch ${link.branch}`}
    >
      <span
        className={classNames('shrink-0', isGitLab ? 'i-ph:gitlab-logo-simple' : 'i-ph:github-logo')}
        aria-hidden="true"
      />
      <span className="truncate">{link.repository}</span>
    </span>
  );
}

function describeChatCount(count: number): string {
  if (count === 0) {
    return 'No chats yet';
  }

  return count === 1 ? '1 chat' : `${count} chats`;
}

/** A project without a readable date reports 0. */
function formatUpdated(modifiedAt: number): string {
  return modifiedAt > 0 ? formatDistanceToNow(modifiedAt, { addSuffix: true }) : 'Date unknown';
}
