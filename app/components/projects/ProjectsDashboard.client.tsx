/**
 * "Your Projects" — the projects folder as a grid (SPEC §4.1 Dashboard, §4.5.4d).
 *
 * A project is a folder on this computer, so this page is a view of that folder and holds no list of its
 * own: `project-library.ts` reads it, `project-actions.ts` changes it, and every action ends in another
 * reading. The server is asked one thing, which of the projects belong to this account.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { saving } from '~/config/saving';
import { useGameRegistry } from '~/lib/hooks/useGameRegistry';
import { chooseProjectsFolder, grantFolderAccess } from '~/lib/local-project';
import { goToBuilder, prepareToOpenProject, type ChatToOpen } from '~/lib/local-project/open-project';
import {
  BACKEND_LINK_FAILED_MESSAGE,
  deleteProjectFolder,
  duplicateProject,
  inspectProjectForDelete,
  renameProjectFolder,
  useThisProject as claimProject,
  type DeletePreview,
} from '~/lib/local-project/project-actions';
import {
  projectLibrary,
  refreshProjectLibrary,
  watchProjectLibrary,
  type LibraryItem,
  type ProjectLibraryState,
} from '~/lib/local-project/project-library';
import { classNames } from '~/utils/classNames';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './control-styles';
import { DeleteProjectDialog, type DeleteProblem } from './DeleteProjectDialog';
import { ClaimableFolderCard, RememberedProjectCard, UnreadableFolderCard } from './OtherFolderCards';
import { ProjectCard } from './ProjectCard';
import { fetchBackendProjects } from '~/lib/game-backend/backend-api';
import { chooseDuplicateBackend } from '~/components/game-backend/DuplicateBackendDialog';
import { ProjectsFolderPanel } from './ProjectsFolderPanel';
import { UnsupportedBrowserNotice } from './UnsupportedBrowserNotice';

const GRID = 'mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5';
const HEADING_ID = 'your-projects';

export function ProjectsDashboard() {
  const library = useStore(projectLibrary);

  useEffect(() => watchProjectLibrary(), []);

  if (library.status === 'unsupported') {
    return (
      <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-20">
        <UnsupportedBrowserNotice goal="create and open projects" />
      </main>
    );
  }

  return (
    <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-10">
      <DashboardHeader library={library} />
      <LibraryView library={library} />
    </main>
  );
}

function DashboardHeader({ library }: { library: ProjectLibraryState }) {
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    await refreshProjectLibrary({ askAgain: true });
    setRefreshing(false);
  };

  return (
    <div className="flex items-center justify-between gap-4 flex-wrap">
      <div>
        <div className="flex items-center gap-2">
          <h1
            id={HEADING_ID}
            tabIndex={-1}
            className="text-2xl font-semibold text-bolt-elements-textPrimary outline-none"
          >
            Your Projects
          </h1>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="flex items-center rounded-md p-1.5 text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-2 transition-colors disabled:opacity-60"
            title="Read the projects folder again"
            aria-label="Read the projects folder again"
          >
            <span className={classNames('i-ph:arrows-clockwise h-4 w-4', { 'animate-spin': refreshing })} />
          </button>
        </div>
        <p className="text-bolt-elements-textSecondary mt-1">
          {library.status === 'ready' ? (
            <>
              Every project in <span className="text-bolt-elements-textPrimary">{library.folderName}</span> on this
              computer.
            </>
          ) : (
            'Every project is a folder on this computer.'
          )}
        </p>
      </div>
      <a href="/" className={PRIMARY_BUTTON}>
        <span className="i-ph:plus-circle" aria-hidden="true" /> New Project
      </a>
    </div>
  );
}

function LibraryView({ library }: { library: ProjectLibraryState }) {
  switch (library.status) {
    case 'signed-out':
      return <p className="mt-16 text-center text-bolt-elements-textSecondary">Sign in to see your projects.</p>;
    case 'no-folder':
      return (
        <ProjectsFolderPanel
          title="Where should your projects live?"
          detail="Choose a folder on this computer. Every project gets its own folder in it, as real files you can open in any editor."
          buttonLabel="Choose a folder"
          onOpen={chooseProjectsFolder}
        />
      );
    case 'locked':
      return <LockedLibrary library={library} />;
    case 'ready':
      return <ProjectGrid folderName={library.folderName} items={library.items} />;
    case 'failed':
      return (
        <div className="mt-16 text-center" role="alert">
          <p className="text-bolt-elements-textSecondary">{library.message}</p>
          <div className="mt-4 flex justify-center gap-2">
            <button type="button" onClick={() => void refreshProjectLibrary()} className={PRIMARY_BUTTON}>
              Try again
            </button>
            <button type="button" onClick={() => void chooseProjectsFolder()} className={SECONDARY_BUTTON}>
              Use a different folder…
            </button>
          </div>
        </div>
      );
    default:
      return <CheckingAccount />;
  }
}

/** Shown while the session loads. A session that never answers must not spin forever. */
function CheckingAccount() {
  const [isSlow, setIsSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), saving.folderGateCheckCeilingMs);

    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      className="mt-16 flex items-center justify-center text-bolt-elements-textSecondary gap-2"
      role="status"
      aria-live="polite"
    >
      <span className="i-svg-spinners:90-ring-with-bg" aria-hidden="true" />
      {isSlow ? 'We cannot reach your account yet. Check your connection.' : 'Looking for your projects…'}
    </div>
  );
}

/** Opens a project in the builder, or reports why it cannot. */
function useOpenProject(): (folderName: string, chat: ChatToOpen) => Promise<string | undefined> {
  return useCallback(async (folderName, chat) => {
    const result = await prepareToOpenProject(folderName, chat);

    if (result.status === 'refused') {
      return result.message;
    }

    goToBuilder(result.path);

    return undefined;
  }, []);
}

function LockedLibrary({ library }: { library: Extract<ProjectLibraryState, { status: 'locked' }> }) {
  const { folderName, remembered } = library;
  const openProject = useOpenProject();
  const [busyFolder, setBusyFolder] = useState<string>();

  const open = async (projectFolder: string): Promise<void> => {
    setBusyFolder(projectFolder);

    const problem = await openProject(projectFolder, 'latest');

    setBusyFolder(undefined);

    if (problem) {
      toast.error(problem);
    }
  };

  return (
    <>
      <ProjectsFolderPanel
        title={`Your projects are in ${folderName}`}
        detail={
          remembered.length > 0
            ? 'Your browser needs one click before it may read that folder again. Until then, this is the list from your last visit.'
            : 'Your browser needs one click before it may read that folder again.'
        }
        buttonLabel="Open my projects folder"
        onOpen={grantFolderAccess}
      />
      {remembered.length > 0 && (
        <div className={GRID}>
          {remembered.map((project) => (
            <RememberedProjectCard
              key={project.folderName}
              project={project}
              parentFolderName={folderName}
              busy={busyFolder === project.folderName}
              onOpen={() => void open(project.folderName)}
            />
          ))}
        </div>
      )}
    </>
  );
}

function ProjectGrid({ folderName: parentFolderName, items }: { folderName: string; items: LibraryItem[] }) {
  const { entries } = useGameRegistry();
  const openProject = useOpenProject();
  const [busyFolders, setBusyFolders] = useState<ReadonlySet<string>>(new Set());
  const [claimErrors, setClaimErrors] = useState<Record<string, string | undefined>>({});
  const [confirming, setConfirming] = useState<DeletePreview>();

  /** This tab still runs a deleted project; only a page load lets go of it. */
  const mustLeaveProject = useRef(false);

  /** The projects with a Game Backend, asked once when the grid opens (supabase-game-backend T6). */
  const [backendProjectIds, setBackendProjectIds] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let isCurrent = true;

    void fetchBackendProjects().then((answer) => {
      if (isCurrent && answer.ok) {
        setBackendProjectIds(new Set(answer.value.projects.map((project) => project.projectId)));
      }
    });

    return () => {
      isCurrent = false;
    };
  }, []);

  /** templateId → friendly game-type title ("gm_racing_v1" → "Arcade Racing"). */
  const templateTitles = useMemo(() => new Map(entries.map((entry) => [entry.id, entry.title])), [entries]);

  /** Dim one card while its action runs. */
  const whileBusy = async <Result,>(folder: string, work: () => Promise<Result>): Promise<Result> => {
    setBusyFolders((current) => new Set(current).add(folder));

    try {
      return await work();
    } finally {
      setBusyFolders((current) => new Set([...current].filter((candidate) => candidate !== folder)));
    }
  };

  const open = async (folder: string, chat: ChatToOpen): Promise<void> => {
    const problem = await whileBusy(folder, () => openProject(folder, chat));

    if (problem) {
      toast.error(problem);
    }
  };

  const claim = async (folder: string): Promise<void> => {
    setClaimErrors((current) => ({ ...current, [folder]: undefined }));

    const problem = await whileBusy(folder, async () => {
      const result = await claimProject(folder);

      return result.status === 'done' ? openProject(folder, 'latest') : result.message;
    });

    setClaimErrors((current) => ({ ...current, [folder]: problem }));
  };

  const duplicate = async (folder: string, projectName: string): Promise<void> => {
    const backendChoice = await chooseDuplicateBackend(folder, projectName);

    if (!backendChoice) {
      return;
    }

    const result = await whileBusy(folder, () => duplicateProject(folder, backendChoice));

    if (result.status !== 'done') {
      toast.error(result.message);
      return;
    }

    toast.success(`Copied to ${result.folderName}`);

    if (result.backendLinkFailed) {
      toast.warning(BACKEND_LINK_FAILED_MESSAGE);
    }
  };

  const rename = async (folder: string, name: string): Promise<void> => {
    const result = await whileBusy(folder, () => renameProjectFolder(folder, name));

    if (result.status !== 'done') {
      toast.error(result.message);
    }
  };

  const askToDelete = async (folder: string): Promise<void> => {
    const result = await whileBusy(folder, () => inspectProjectForDelete(folder));

    if (result.status === 'done') {
      setConfirming(result.preview);
    } else {
      toast.error(result.message);
    }
  };

  const closeDelete = (): void => {
    setConfirming(undefined);

    if (mustLeaveProject.current) {
      window.location.href = '/dashboard';
    }
  };

  const confirmDelete = async (
    preview: DeletePreview,
    options: { takeOffline: boolean },
  ): Promise<DeleteProblem | undefined> => {
    const result = await deleteProjectFolder({ preview, ...options });

    mustLeaveProject.current = 'wasOpen' in result && result.wasOpen;

    if (result.status !== 'done') {
      return { message: result.message, isFinal: result.status === 'partly-done' };
    }

    toast.success(`${preview.name} was deleted`);
    closeDelete();

    return undefined;
  };

  return (
    <>
      {items.length === 0 && (
        <p className="mt-16 text-center text-bolt-elements-textSecondary">
          No projects yet. Click <span className="text-bolt-elements-textPrimary">New Project</span> to build your first
          game, or copy a web project into <span className="text-bolt-elements-textPrimary">{parentFolderName}</span>.
        </p>
      )}
      <div className={GRID}>
        {items.map((item) => {
          const { folderName } = item;
          const busy = busyFolders.has(folderName);

          switch (item.kind) {
            case 'project':
              return (
                <ProjectCard
                  key={folderName}
                  project={item}
                  parentFolderName={parentFolderName}
                  templateTitle={templateTitles.get(item.entry.data.templateId)}
                  busy={busy}
                  hasBackend={backendProjectIds.has(item.entry.data.projectId)}
                  onOpen={() => void open(folderName, 'latest')}
                  onNewChat={() => void open(folderName, 'fresh')}
                  onDuplicate={() => void duplicate(folderName, item.entry.data.name)}
                  onRename={(name) => void rename(folderName, name)}
                  onDelete={() => void askToDelete(folderName)}
                />
              );
            case 'claimable':
              return (
                <ClaimableFolderCard
                  key={folderName}
                  folder={item}
                  parentFolderName={parentFolderName}
                  busy={busy}
                  error={claimErrors[folderName]}
                  onUse={() => void claim(folderName)}
                />
              );
            default:
              return <UnreadableFolderCard key={folderName} folder={item} />;
          }
        })}
      </div>
      {confirming && (
        <DeleteProjectDialog
          key={confirming.folderName}
          preview={confirming}
          parentFolderName={parentFolderName}
          listHeadingId={HEADING_ID}
          onConfirm={(options) => confirmDelete(confirming, options)}
          onClose={closeDelete}
        />
      )}
    </>
  );
}

export default ProjectsDashboard;
