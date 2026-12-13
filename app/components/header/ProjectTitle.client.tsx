/**
 * The top bar's title — the PROJECT's name, and whether the project is on the user's disk (SPEC §4.5.4d,
 * §4.5.5, §4.5.6).
 *
 * 🔴 It names the PROJECT, not the chat. A project holds MANY chats (§4.5.6, "New chat, same game"), each of
 * them named on its own row in the sidebar. The one always-visible slot in the chrome names the thing they are
 * all about, so the title does not change when a new conversation is started on the same game.
 *
 * The name is a fact of the project's folder (`projectFacts`). Nothing here asks the server.
 *
 * The pencil renames the PROJECT, because a control must edit the thing it sits next to.
 */
import { useCallback, useEffect, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { TooltipProvider } from '@radix-ui/react-tooltip';
import WithTooltip from '~/components/ui/Tooltip';
import { localProjectState, projectFacts, refreshProjectFacts, type LocalProjectState } from '~/lib/local-project';
import { refreshProjectLibrary } from '~/lib/local-project/project-library';
import { projectId as projectIdStore } from '~/lib/persistence';
import { MAX_PROJECT_NAME_LENGTH, renameProject } from '~/lib/persistence/projects';
import { describeFolderSave, type FolderSaveView } from '~/lib/persistence/save-status';
import { useFolderSaveFacts } from '~/lib/persistence/useFolderSave';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ProjectTitle');

/** Why an open project has no name to show. */
interface MissingName {
  label: string;
  explanation: string;
}

const FOLDER_CLOSED: MissingName = {
  label: 'Project folder not open',
  explanation: "The name is kept in the project's folder. Connect your projects folder to see it.",
};

const DETAILS_UNREADABLE: MissingName = {
  label: 'Project unavailable',
  explanation: "The project's details could not be read from its folder, so it cannot be renamed or linked.",
};

/**
 * 🔴 "Not loaded YET" and "could not be loaded" are different, and the bar must say which: a blank title was
 * once the only symptom of a project that had failed to load. `undefined` = still loading, render nothing.
 */
function describeMissingName(folder: LocalProjectState): MissingName | undefined {
  if (folder.kind === 'unknown') {
    return undefined;
  }

  if (folder.kind !== 'connected') {
    return FOLDER_CLOSED;
  }

  return folder.project ? DETAILS_UNREADABLE : undefined;
}

export function ProjectTitle() {
  const activeProjectId = useStore(projectIdStore);
  const facts = useStore(projectFacts);
  const folder = useStore(localProjectState);

  useEffect(() => {
    // The dashboard can rename a project while this page is open in another tab.
    refreshProjectFacts().catch((error) => logger.warn("Could not read the project's details again", error));
  }, [activeProjectId]);

  if (!activeProjectId) {
    return null;
  }

  if (facts?.projectId === activeProjectId && facts.name) {
    return <ProjectName key={activeProjectId} projectId={activeProjectId} name={facts.name} />;
  }

  const missing = describeMissingName(folder);

  if (!missing) {
    return null;
  }

  // No pencil: a rename writes to the folder that could not be read.
  return (
    <TooltipProvider>
      <WithTooltip tooltip={missing.explanation}>
        <span className="truncate text-bolt-elements-textTertiary italic">{missing.label}</span>
      </WithTooltip>
    </TooltipProvider>
  );
}

/** The name, its saved mark and its pencil; or the field, while it is being changed. */
function ProjectName({ projectId, name }: { projectId: string; name: string }) {
  const [isEditing, setIsEditing] = useState(false);

  // What was just typed, shown until the folder has it: the surface being typed into must not lag a disk write.
  const [unwrittenName, setUnwrittenName] = useState<string>();

  const rename = useCallback(
    async (typed: string) => {
      const next = typed.trim().slice(0, MAX_PROJECT_NAME_LENGTH);

      setIsEditing(false);

      // An empty name is a no-op, not a rename: it would leave a row in the dashboard with nothing to click.
      if (!next || next === name) {
        return;
      }

      setUnwrittenName(next);

      try {
        await renameProject(projectId, next);
        refreshProjectLibrary().catch((error) => logger.warn('Could not refresh the list of projects', error));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not rename this project.');
      } finally {
        setUnwrittenName(undefined);
      }
    },
    [name, projectId],
  );

  if (isEditing) {
    return <ProjectNameForm initialName={name} onSubmit={rename} onCancel={() => setIsEditing(false)} />;
  }

  return (
    <div className="flex items-center min-w-0">
      <span className="truncate">{unwrittenName ?? name}</span>
      <TooltipProvider>
        <FolderSavedMark />
        <WithTooltip tooltip="Rename project">
          <button
            type="button"
            aria-label="Rename project"
            className="ml-2 shrink-0 i-ph:pencil-fill scale-110 hover:text-bolt-elements-item-contentAccent"
            onClick={() => setIsEditing(true)}
          />
        </WithTooltip>
      </TooltipProvider>
    </div>
  );
}

const SAVED_MARK_ICON: Record<Exclude<FolderSaveView['status'], 'unknown'>, string> = {
  saved: 'i-ph:check-circle text-bolt-elements-textTertiary',
  saving: 'i-ph:circle-notch animate-spin text-bolt-elements-textTertiary',
  failed: 'i-ph:warning-circle-fill text-red-400',
};

/** Is the project on the user's disk? One icon of a fixed size, so a save never moves the header. */
function FolderSavedMark() {
  const view = describeFolderSave(useFolderSaveFacts());

  if (view.status === 'unknown') {
    return null;
  }

  return (
    <WithTooltip tooltip={view.detail}>
      <span role="status" aria-label={view.label} className="ml-2 shrink-0 inline-flex w-4 h-4">
        <span className={`w-4 h-4 ${SAVED_MARK_ICON[view.status]}`} />
      </span>
    </WithTooltip>
  );
}

const NAME_FIELD_MIN_CHARACTERS = 12;
const NAME_FIELD_MAX_CHARACTERS = 48;

interface ProjectNameFormProps {
  initialName: string;
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}

function ProjectNameForm({ initialName, onSubmit, onCancel }: ProjectNameFormProps) {
  const [draft, setDraft] = useState(initialName);
  const widthInCharacters = Math.min(Math.max(draft.length + 2, NAME_FIELD_MIN_CHARACTERS), NAME_FIELD_MAX_CHARACTERS);

  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    void onSubmit(draft);
  };

  return (
    <form onSubmit={submit} className="flex items-center gap-2">
      <input
        type="text"
        aria-label="Project name"
        className="bg-bolt-elements-background-depth-1 text-bolt-elements-textPrimary rounded px-2 min-w-0"
        autoFocus
        value={draft}
        maxLength={MAX_PROJECT_NAME_LENGTH}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={submit}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            // Abandon, do not save — Escape is the one gesture that must never write.
            onCancel();
          }
        }}
        style={{ width: `${widthInCharacters}ch` }}
      />
      {/* The field's `onBlur` already submits when the tick is pressed; preventing the blur keeps it to one. */}
      <TooltipProvider>
        <WithTooltip tooltip="Save name">
          <div className="flex items-center p-2 rounded-md bg-bolt-elements-item-backgroundAccent">
            <button
              type="submit"
              aria-label="Save name"
              className="i-ph:check-bold scale-110 hover:text-bolt-elements-item-contentAccent"
              onMouseDown={(event) => event.preventDefault()}
            />
          </div>
        </WithTooltip>
      </TooltipProvider>
    </form>
  );
}
