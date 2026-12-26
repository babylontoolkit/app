/**
 * The Game Backend panel (supabase-game-backend T6, D56, D61): one project's online services, over the running
 * preview.
 *
 * It is an app overlay: no frame loop and no timers. It reads the status once when it opens and again after each
 * change. The workbench under it is never unmounted, so the preview keeps running. It knows one project only —
 * there is no game picker — and every request it makes carries that project's id.
 *
 * `BackendPanelContent` is the panel without its window: Settings → Game Services shows it for a project that is not
 * open, which starts no workspace.
 */
import { useStore } from '@nanostores/react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  fetchBackendStatus,
  readProjectBackendSettings,
  type BackendCallRefusal,
} from '~/lib/game-backend/backend-api';
import type { BackendStatus } from '~/lib/game-backend/project-settings';
import { backendPanelStore, closeBackendPanel, openBackendPanel } from '~/lib/stores/game-backend-panel';
import { classNames } from '~/utils/classNames';
import { NotReadySection, SECTION_COMPONENTS } from './section-components';
import {
  BACKEND_SECTIONS,
  isBackendSectionId,
  PANEL_CARD,
  PANEL_PRIMARY_BUTTON,
  PANEL_TEXT,
  sectionLabel,
} from './sections';
import { SupabaseConnectPanel } from './sections/SupabaseSection';

/** Shown when the route answers 404: another user's project, or one that was deleted (never 403). */
export const NOT_YOURS_TEXT = 'This project is not yours or no longer exists.';

/** Shown when the route answers 401 without a reason: the developer is signed out. */
export const SIGNED_OUT_TEXT = 'Sign in to set up a backend for this game.';

/** Shown for any other failure to read the status. */
const STATUS_FAILED_TEXT = 'The backend could not be read. Try again in a moment.';

/** HTTP status for a missing or foreign project. */
const HTTP_NOT_FOUND = 404;

/** HTTP status for a missing sign-in or missing Supabase access. */
const HTTP_UNAUTHORIZED = 401;

/** The refusal reason that means "connect Supabase first". */
const SUPABASE_ACCESS_REQUIRED = 'supabase_access_required';

/** What the panel body shows. */
type PanelView =
  | { kind: 'loading' }
  | { kind: 'status'; status: BackendStatus }
  | { kind: 'not-yours' }
  | { kind: 'signed-out' }
  | { kind: 'connect-supabase' }
  | { kind: 'failed'; refusal: BackendCallRefusal };

/**
 * Turns a refusal of the status read into what the panel shows.
 * @param refusal - The refusal.
 * @returns The view.
 */
export function viewOfRefusal(refusal: BackendCallRefusal): PanelView {
  if (refusal.httpStatus === HTTP_NOT_FOUND) {
    return { kind: 'not-yours' };
  }

  if (refusal.httpStatus === HTTP_UNAUTHORIZED) {
    return refusal.reason === SUPABASE_ACCESS_REQUIRED ? { kind: 'connect-supabase' } : { kind: 'signed-out' };
  }

  return { kind: 'failed', refusal };
}

/** The props of `GameBackendPanel`. */
export interface GameBackendPanelProps {
  /** The project's id: the only project this panel reads or changes. */
  projectId: string;

  /** The project's name, when it is not the open project. */
  projectName?: string;
}

/**
 * Reads and keeps the project's status.
 * @param projectId - The project id.
 * @returns The view and a function that reads the status again.
 */
function useBackendStatus(projectId: string): [PanelView, () => Promise<void>] {
  const [view, setView] = useState<PanelView>({ kind: 'loading' });

  const reload = useCallback(async () => {
    let gameId: string | null;

    try {
      gameId = (await readProjectBackendSettings(projectId)).gameId;
    } catch (error) {
      // The folder could not be reached. Guessing "no game ID" would offer to set the game up under a new one.
      const message = error instanceof Error ? error.message : STATUS_FAILED_TEXT;

      setView({ kind: 'failed', refusal: { ok: false, httpStatus: 0, reason: null, message, details: {} } });

      return;
    }

    const answer = await fetchBackendStatus(projectId, gameId);

    setView(answer.ok ? { kind: 'status', status: answer.value } : viewOfRefusal(answer));
  }, [projectId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return [view, reload];
}

/**
 * The body of the panel for one view.
 * @param props - The view, the section and the project.
 * @returns The body.
 */
function PanelBody({
  view,
  projectId,
  projectName,
  reload,
}: GameBackendPanelProps & { view: PanelView; reload: () => Promise<void> }) {
  const panel = useStore(backendPanelStore);
  const sectionId = panel?.section ?? 'overview';

  switch (view.kind) {
    case 'loading':
      return (
        <p className={classNames(PANEL_TEXT, 'flex items-center gap-2')} role="status">
          <span className="i-svg-spinners:90-ring-with-bg" aria-hidden="true" />
          Reading this game's backend…
        </p>
      );
    case 'not-yours':
      return <Notice icon="i-ph:lock-simple" text={NOT_YOURS_TEXT} />;
    case 'signed-out':
      return <Notice icon="i-ph:sign-in" text={SIGNED_OUT_TEXT} />;
    case 'connect-supabase':
      return <SupabaseConnectPanel onConnected={() => void reload()} />;
    case 'failed':
      return (
        <div className={classNames(PANEL_CARD, 'flex flex-col gap-3')}>
          <p className={classNames(PANEL_TEXT, 'flex items-center gap-2')} role="alert">
            <span className="i-ph:warning-circle text-lg" aria-hidden="true" />
            {view.refusal.message || STATUS_FAILED_TEXT}
          </p>
          <div>
            <button type="button" className={PANEL_PRIMARY_BUTTON} onClick={() => void reload()}>
              Try again
            </button>
          </div>
        </div>
      );
    case 'status': {
      const Section = SECTION_COMPONENTS[sectionId] ?? NotReadySection;

      return <Section projectId={projectId} projectName={projectName} status={view.status} reloadStatus={reload} />;
    }
  }
}

/**
 * A one-line notice with an icon.
 * @param props - The icon class and the text.
 * @returns The notice.
 */
function Notice({ icon, text }: { icon: string; text: string }) {
  return (
    <div className={PANEL_CARD}>
      <p className={classNames(PANEL_TEXT, 'flex items-center gap-2')} role="alert">
        <span className={classNames(icon, 'text-lg')} aria-hidden="true" />
        {text}
      </p>
    </div>
  );
}

/**
 * The panel's sections and the one in front: a list down the left on wider screens, a select menu on phones.
 * @param props - The project's id and name.
 * @returns The content, without a window around it.
 */
export function BackendPanelContent({ projectId, projectName }: GameBackendPanelProps) {
  const panel = useStore(backendPanelStore);
  const [view, reload] = useBackendStatus(projectId);
  const menuId = useId();
  const sectionId = panel?.section ?? 'overview';

  return (
    <>
      <div className="border-b border-bolt-elements-borderColor px-4 py-2 md:hidden">
        <label htmlFor={menuId} className="sr-only">
          Section
        </label>
        <select
          id={menuId}
          value={sectionId}
          onChange={(event) => {
            if (isBackendSectionId(event.target.value)) {
              openBackendPanel(projectId, event.target.value);
            }
          }}
          className="w-full rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-2 text-sm text-bolt-elements-textPrimary"
        >
          {BACKEND_SECTIONS.map((section) => (
            <option key={section.id} value={section.id}>
              {section.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Game Services sections"
          className="hidden w-56 shrink-0 border-r border-bolt-elements-borderColor p-2 md:block"
        >
          <ul className="flex flex-col gap-0.5">
            {BACKEND_SECTIONS.map((section) => {
              const isCurrent = section.id === sectionId;

              return (
                <li key={section.id}>
                  <button
                    type="button"
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={() => openBackendPanel(projectId, section.id)}
                    className={classNames(
                      'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors',
                      isCurrent
                        ? 'bg-bolt-elements-background-depth-3 font-medium text-bolt-elements-textPrimary'
                        : 'text-bolt-elements-textSecondary hover:bg-bolt-elements-background-depth-2 hover:text-bolt-elements-textPrimary',
                    )}
                  >
                    <span className={classNames(section.icon, 'text-base')} aria-hidden="true" />
                    {section.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <main className="min-w-0 flex-1 overflow-y-auto p-4 md:p-6" aria-label={sectionLabel(sectionId)}>
          <h3 className="mb-4 text-base font-semibold text-bolt-elements-textPrimary">{sectionLabel(sectionId)}</h3>
          <PanelBody view={view} projectId={projectId} projectName={projectName} reload={reload} />
        </main>
      </div>
    </>
  );
}

/**
 * The panel over the workspace; full screen on phones.
 * @param props - The open project's id.
 * @returns The overlay.
 */
export function GameBackendPanel({ projectId, projectName }: GameBackendPanelProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => dialogRef.current?.focus(), []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeBackendPanel();
    }
  };

  return (
    <div className="overlay-centered fixed inset-0 z-max flex items-stretch justify-center bg-black/50 md:items-center md:p-6">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="flex h-full w-full flex-col overflow-hidden bg-bolt-elements-background-depth-1 shadow-2xl outline-none md:h-[85vh] md:max-w-6xl md:rounded-xl md:border md:border-bolt-elements-borderColor"
      >
        <header className="flex items-center justify-between gap-3 border-b border-bolt-elements-borderColor px-4 py-3">
          <h2 id={titleId} className="flex items-center gap-2 text-lg font-semibold text-bolt-elements-textPrimary">
            <span className="i-ph:cloud" aria-hidden="true" />
            Game Services
          </h2>
          <button
            type="button"
            onClick={closeBackendPanel}
            aria-label="Close the Game Services panel"
            className="flex h-8 w-8 items-center justify-center rounded-md text-bolt-elements-textSecondary hover:bg-bolt-elements-background-depth-3 hover:text-bolt-elements-textPrimary"
          >
            <span className="i-ph:x text-lg" aria-hidden="true" />
          </button>
        </header>

        <BackendPanelContent projectId={projectId} projectName={projectName} />
      </div>
    </div>
  );
}
