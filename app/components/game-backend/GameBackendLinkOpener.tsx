/**
 * Opens a project at a Game Backend section from a link (supabase-game-backend T6, D60).
 *
 * `/?openProject=<projectId>&backend=<section>` — from Settings, the plan notice or anywhere else — opens that
 * project from this computer's projects folder and lands on the section. The address is cleaned first, so a
 * reload never opens the project again. A project that is not on this computer says where to open it.
 */
import { useStore } from '@nanostores/react';
import { useEffect, useRef } from 'react';
import { toast } from 'react-toastify';
import type { BackendSectionId } from '~/lib/game-backend/project-settings';
import { BUILDER_PATH, openProjectFromLink } from '~/lib/local-project/open-project';
import { localViewerStore } from '~/lib/persistence/local-owner';
import { BACKEND_ADDRESS_PARAMETER, OPEN_PROJECT_ADDRESS_PARAMETER } from './BackendPanelHost';
import { isBackendSectionId } from './sections';

/** The toast for a project that is not in this computer's projects folder. */
export const NOT_ON_THIS_COMPUTER_TEXT = 'Open this project on the computer where it is saved.';

/**
 * Takes `openProject` and `backend` from the address and removes both.
 * @returns The project and section, or `null` when the address names no project.
 */
export function takeProjectLinkFromAddress(): { projectId: string; section: BackendSectionId } | null {
  const address = new URL(window.location.href);
  const projectId = address.searchParams.get(OPEN_PROJECT_ADDRESS_PARAMETER);

  if (projectId === null) {
    return null;
  }

  const requested = address.searchParams.get(BACKEND_ADDRESS_PARAMETER);

  address.searchParams.delete(OPEN_PROJECT_ADDRESS_PARAMETER);
  address.searchParams.delete(BACKEND_ADDRESS_PARAMETER);
  window.history.replaceState(window.history.state, '', `${address.pathname}${address.search}${address.hash}`);

  return { projectId, section: requested !== null && isBackendSectionId(requested) ? requested : 'overview' };
}

/**
 * Handles the link once, on the builder page only. Renders nothing.
 *
 * The address is cleaned at once, but the project is looked for only after the session has answered: until then
 * this browser cannot say whose projects folder to read, and "could not look yet" must never read as "not here".
 * @returns `null`.
 */
export function GameBackendLinkOpener() {
  const viewer = useStore(localViewerStore);
  const pendingLink = useRef<{ projectId: string; section: BackendSectionId } | null>(null);

  useEffect(() => {
    if (window.location.pathname !== BUILDER_PATH) {
      return;
    }

    const link = takeProjectLinkFromAddress();

    if (link !== null && link.projectId.length > 0) {
      pendingLink.current = link;
    }
  }, []);

  useEffect(() => {
    const link = pendingLink.current;

    if (link === null || viewer.status === 'unknown') {
      return;
    }

    pendingLink.current = null;
    void openProjectFromLink(link.projectId, link.section).then((outcome) => {
      if (outcome === 'not_on_this_computer') {
        toast.info(NOT_ON_THIS_COMPUTER_TEXT);
      }
    });
  }, [viewer]);

  return null;
}
