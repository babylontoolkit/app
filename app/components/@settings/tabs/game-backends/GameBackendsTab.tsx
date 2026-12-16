/**
 * Settings → Game Backends (supabase-game-backend T6 step 8, D60).
 *
 * Backends are set up inside each project, so this tab only lists the projects that have one and links to them.
 * It has no controls: a second place to set up a backend would be a second source of truth.
 */
import { useEffect, useState } from 'react';
import { PlanNotice } from '~/components/game-backend/PlanNotice';
import { fetchBackendProjects } from '~/lib/game-backend/backend-api';
import type { BackendProjectsAnswer } from '~/lib/game-backend/project-settings';
import { listLocalProjects } from '~/lib/local-project';
import { MISSING_PROJECT_NAME } from '~/components/game-backend/sections/SupabaseSection';

/** The tab's lead text. */
export const GAME_BACKENDS_TAB_TEXT =
  'Backends are set up inside each project. Open a project and press Backend beside Media.';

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
            <p className="text-sm text-bolt-elements-textSecondary">None of your projects has a backend yet.</p>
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
                    <span className="text-xs text-bolt-elements-textSecondary">Supabase {project.supabaseRef}</span>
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
