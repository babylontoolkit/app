/**
 * Settings → Game Backends (supabase-game-backend T6 step 8, D60; opened without the project since 2026-12-24).
 *
 * The list of the developer's games, and each one's Game Services in this window. Opening one reads and writes only
 * the game's settings file in its folder: the project is not opened, so nothing is loaded, installed or started. The
 * sections are the panel's own (`BackendPanelContent`), so a backend is still set up in one place only.
 */
import { useStore } from '@nanostores/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackendPanelContent } from '~/components/game-backend/GameBackendPanel';
import { PlanNotice } from '~/components/game-backend/PlanNotice';
import {
  PANEL_CARD,
  PANEL_PRIMARY_BUTTON,
  PANEL_SECONDARY_BUTTON,
  PANEL_TEXT,
} from '~/components/game-backend/sections';
import { MISSING_PROJECT_NAME } from '~/components/game-backend/sections/SupabaseSection';
import { fetchBackendProjects } from '~/lib/game-backend/backend-api';
import { readGameServicesProjects, type GameServicesProject } from '~/lib/game-backend/game-services-projects';
import type { BackendPlanSummary } from '~/lib/game-backend/project-settings';
import {
  chooseProjectsFolder,
  describeLocalProject,
  grantFolderAccess,
  localProjectState,
  refreshLocalFolderState,
} from '~/lib/local-project';
import type { LocalProjectView } from '~/lib/local-project/status';
import { backendPanelStore, closeBackendPanel, openBackendPanelInSettings } from '~/lib/stores/game-backend-panel';

/** The tab's lead text. */
export const GAME_BACKENDS_TAB_TEXT =
  'Choose a game to set up or change its online services. The project does not have to be open.';

/** What the list says for a project that has no Game Backend and uses CODEWRX Player Services alone. */
export const PLAYER_SERVICES_ONLY_TEXT = 'CODEWRX sign-in and simple leaderboard';

/** What the list says for a project that has no backend yet. */
export const NOT_SET_UP_TEXT = 'No backend yet';

/** What the list says for a project whose folder is not in this computer's projects folder. */
export const ON_ANOTHER_COMPUTER_TEXT = 'Open it on the computer where it is saved';

/** What the tab says when no project of the developer uses online services. */
export const NO_ONLINE_PROJECTS_TEXT =
  'None of your projects uses online services yet. A project is listed once "enabled" is true in its src/config/game-backend.json.';

/**
 * What a project's row says about where its online services run.
 * @param project - The project.
 * @returns The Supabase project of its Game Backend, or what it has instead.
 */
function servicesTextOf(project: GameServicesProject): string {
  if (project.name === null) {
    return ON_ANOTHER_COMPUTER_TEXT;
  }

  if (project.supabaseRef !== null) {
    return `Supabase ${project.supabaseRef}`;
  }

  return project.isPlayerServicesOnly ? PLAYER_SERVICES_ONLY_TEXT : NOT_SET_UP_TEXT;
}

/**
 * The link that opens a project at its Game Backend overview.
 * @param projectId - The project id.
 * @returns The same-site address.
 */
export function backendProjectLink(projectId: string): string {
  return `/?openProject=${encodeURIComponent(projectId)}&backend=overview`;
}

/** What the tab shows. */
type TabState =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'ready'; projects: GameServicesProject[]; plan: BackendPlanSummary };

/**
 * One reading of the list.
 * @returns What the tab shows. Never throws.
 */
async function readTabState(): Promise<TabState> {
  try {
    const answer = await fetchBackendProjects();

    if (!answer.ok) {
      return { kind: 'failed' };
    }

    const { projects, plan } = answer.value;

    return { kind: 'ready', projects: await readGameServicesProjects(projects), plan };
  } catch {
    return { kind: 'failed' };
  }
}

/**
 * Reads the developer's games, and again once the projects folder is open. The newest reading wins.
 * @param isFolderOpen - Whether this session may read the projects folder.
 * @returns The tab state and a function that reads them again.
 */
function useGameServicesProjects(isFolderOpen: boolean): [TabState, () => Promise<void>] {
  const [state, setState] = useState<TabState>({ kind: 'loading' });
  const latestReading = useRef(0);

  const reload = useCallback(async () => {
    latestReading.current += 1;

    const reading = latestReading.current;
    const nextState = await readTabState();

    if (reading === latestReading.current) {
      setState(nextState);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, isFolderOpen]);

  return [state, reload];
}

/**
 * Asks for the projects folder when this session may not read it yet; the browser wants a click for that.
 * @param props - What the folder's state says.
 * @returns The card.
 */
function ProjectsFolderCard({ view }: { view: LocalProjectView }) {
  const isReconnect = view.action === 'reconnect';

  const openFolder = isReconnect ? grantFolderAccess : chooseProjectsFolder;

  return (
    <div className={`${PANEL_CARD} flex flex-wrap items-center gap-3`}>
      <p className={`${PANEL_TEXT} flex-1`}>{view.detail}</p>
      <button type="button" className={PANEL_PRIMARY_BUTTON} onClick={() => void openFolder()}>
        {isReconnect ? view.headline : 'Choose folder'}
      </button>
    </div>
  );
}

/**
 * One game of the list. A game that is not on this computer cannot be opened: its settings file is elsewhere.
 * @param props - The project.
 * @returns The row.
 */
function ProjectRow({ project }: { project: GameServicesProject }) {
  return (
    <button
      type="button"
      disabled={project.name === null}
      onClick={() => openBackendPanelInSettings(project.projectId)}
      className="flex w-full items-center gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3 text-left text-sm text-bolt-elements-textPrimary enabled:hover:bg-bolt-elements-background-depth-3 disabled:opacity-60"
    >
      <span className="i-ph:cloud text-lg" aria-hidden="true" />
      <span className="flex-1 truncate">{project.name ?? MISSING_PROJECT_NAME}</span>
      <span className="text-xs text-bolt-elements-textSecondary">{servicesTextOf(project)}</span>
      {project.name !== null && <span className="i-ph:arrow-right" aria-hidden="true" />}
    </button>
  );
}

/**
 * One game's Game Services, inside the Settings window.
 * @param props - The project and `onBack`, which returns to the list.
 * @returns The view.
 */
function ProjectServices({ project, onBack }: { project: GameServicesProject; onBack: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={PANEL_SECONDARY_BUTTON} onClick={onBack}>
          <span className="i-ph:arrow-left" aria-hidden="true" />
          All games
        </button>
        <h2 className="flex-1 truncate text-base font-semibold text-bolt-elements-textPrimary">{project.name}</h2>
        <a className={PANEL_SECONDARY_BUTTON} href={backendProjectLink(project.projectId)}>
          Open project
        </a>
      </div>
      <BackendPanelContent projectId={project.projectId} projectName={project.name ?? undefined} />
    </div>
  );
}

/**
 * The tab.
 * @returns The tab body.
 */
export default function GameBackendsTab() {
  const panel = useStore(backendPanelStore);
  const folderState = useStore(localProjectState);
  const folderView = describeLocalProject(folderState);
  const [state, reload] = useGameServicesProjects(folderState.kind === 'connected');

  // Until the folder is open nobody can say which games are on this computer, so none is listed.
  const isFolderClosed = folderView.action === 'choose' || folderView.action === 'reconnect';
  const projects = state.kind === 'ready' ? state.projects : [];
  const openProject =
    panel?.place === 'settings' ? projects.find((project) => project.projectId === panel.projectId) : undefined;

  useEffect(() => {
    // The account and the remembered folder may not have been read yet on a page without a project.
    void refreshLocalFolderState();

    return () => {
      if (backendPanelStore.get()?.place === 'settings') {
        closeBackendPanel();
      }
    };
  }, []);

  if (openProject) {
    const returnToList = () => {
      closeBackendPanel();
      void reload();
    };

    return <ProjectServices key={openProject.projectId} project={openProject} onBack={returnToList} />;
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-bolt-elements-textSecondary">{GAME_BACKENDS_TAB_TEXT}</p>
      {isFolderClosed && <ProjectsFolderCard view={folderView} />}

      {state.kind === 'loading' && <p className="text-sm text-bolt-elements-textSecondary">Reading your projects…</p>}

      {state.kind === 'failed' && (
        <p className="text-sm text-bolt-elements-textSecondary">Your projects with a backend could not be read.</p>
      )}

      {state.kind === 'ready' && (
        <>
          <PlanNotice plan={state.plan} />
          {!isFolderClosed && projects.length === 0 && (
            <p className="text-sm text-bolt-elements-textSecondary">{NO_ONLINE_PROJECTS_TEXT}</p>
          )}
          {!isFolderClosed && projects.length > 0 && (
            <ul className="flex flex-col gap-2">
              {projects.map((project) => (
                <li key={project.projectId}>
                  <ProjectRow project={project} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
