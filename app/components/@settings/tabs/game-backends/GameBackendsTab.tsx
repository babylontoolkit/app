/**
 * Settings → Game Backends (supabase-game-backend T6 step 8, D60).
 *
 * Backends are set up inside each project, so this tab only lists the projects that have one and links to them.
 * It has no controls: a second place to set up a backend would be a second source of truth. A project with no
 * Game Backend whose game players signed in to with CODEWRX sign-in is listed too (codewrx-player-services T8).
 */
import { useEffect, useState } from 'react';
import { PlanNotice } from '~/components/game-backend/PlanNotice';
import { fetchBackendProjects } from '~/lib/game-backend/backend-api';
import type { BackendProjectEntry, BackendProjectsAnswer } from '~/lib/game-backend/project-settings';
import { listLocalProjects } from '~/lib/local-project';
import { MISSING_PROJECT_NAME } from '~/components/game-backend/sections/SupabaseSection';

/** The tab's lead text. */
export const GAME_BACKENDS_TAB_TEXT =
  'Backends are set up inside each project. Open a project and press Backend beside Media.';

/** What the list says for a project that has no Game Backend and uses CODEWRX Player Services alone. */
export const PLAYER_SERVICES_ONLY_TEXT = 'CODEWRX sign-in and simple leaderboard';

/** What the tab says when no project of the developer uses a Game Backend or Player Services. */
export const NO_ONLINE_PROJECTS_TEXT = 'None of your projects uses online services yet.';

/**
 * What a project's row says about where its online services run.
 * @param project - The project's entry.
 * @returns The Supabase project of its Game Backend, or that it uses CODEWRX Player Services alone.
 */
function servicesTextOf(project: BackendProjectEntry): string {
  return project.playerServicesOnly ? PLAYER_SERVICES_ONLY_TEXT : `Supabase ${project.supabaseRef}`;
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
  | { kind: 'ready'; answer: BackendProjectsAnswer; names: ReadonlyMap<string, string> };

/**
 * Reads the projects with a backend and their names from this computer's projects folder.
 * @returns The tab state.
 */
function useBackendProjects(): TabState {
  const [state, setState] = useState<TabState>({ kind: 'loading' });

  useEffect(() => {
    let isCurrent = true;

    void (async () => {
      const answer = await fetchBackendProjects();

      if (!answer.ok) {
        if (isCurrent) {
          setState({ kind: 'failed' });
        }

        return;
      }

      const entries = (await listLocalProjects().catch(() => null)) ?? [];
      const names = new Map<string, string>();

      for (const entry of entries) {
        if (entry.kind === 'project') {
          names.set(entry.data.projectId, entry.data.name);
        }
      }

      if (isCurrent) {
        setState({ kind: 'ready', answer: answer.value, names });
      }
    })();

    return () => {
      isCurrent = false;
    };
  }, []);

  return state;
}

/**
 * The tab.
 * @returns The tab body.
 */
export default function GameBackendsTab() {
  const state = useBackendProjects();

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-bolt-elements-textSecondary">{GAME_BACKENDS_TAB_TEXT}</p>

      {state.kind === 'loading' && <p className="text-sm text-bolt-elements-textSecondary">Reading your projects…</p>}

      {state.kind === 'failed' && (
        <p className="text-sm text-bolt-elements-textSecondary">Your projects with a backend could not be read.</p>
      )}

      {state.kind === 'ready' && (
        <>
          <PlanNotice plan={state.answer.plan} />
          {state.answer.projects.length === 0 ? (
            <p className="text-sm text-bolt-elements-textSecondary">{NO_ONLINE_PROJECTS_TEXT}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {state.answer.projects.map((project) => (
                <li key={project.projectId}>
                  <a
                    href={backendProjectLink(project.projectId)}
                    className="flex items-center gap-3 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-4 py-3 text-sm text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-3"
                  >
                    <span className="i-ph:cloud text-lg" aria-hidden="true" />
                    <span className="flex-1 truncate">
                      {state.names.get(project.projectId) ?? MISSING_PROJECT_NAME}
                    </span>
                    <span className="text-xs text-bolt-elements-textSecondary">{servicesTextOf(project)}</span>
                    <span className="i-ph:arrow-right" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
