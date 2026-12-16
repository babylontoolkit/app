/**
 * Hosts the open project's Game Backend panel (supabase-game-backend T6, D60).
 *
 * The panel is opened from the ⋯ project menu's **Backend** row (`OverflowMenu`), not from a toolbar button: the
 * top bar was getting crowded (owner, 2026-12-15). This host stays mounted in the header while a project is open,
 * so the panel, the address and the links into it work whatever opened it. When the project opens, a section
 * asked for by the address (`?backend=<section>`, removed straight away) or left by `openProjectFromLink` opens
 * the panel there.
 */
import { useStore } from '@nanostores/react';
import { useEffect, useRef } from 'react';
import { projectId as projectIdStore } from '~/lib/persistence';
import {
  BACKEND_RETURN_FOCUS_ATTRIBUTE,
  backendPanelStore,
  openBackendPanel,
  pendingBackendSectionStore,
} from '~/lib/stores/game-backend-panel';
import type { BackendSectionId } from '~/lib/game-backend/project-settings';
import { GameBackendPanel } from './GameBackendPanel';
import { isBackendSectionId } from './sections';

/** The address parameter that names a section to open. */
export const BACKEND_ADDRESS_PARAMETER = 'backend';

/** The address parameter `GameBackendLinkOpener` handles; while it is there, that opener owns the address. */
export const OPEN_PROJECT_ADDRESS_PARAMETER = 'openProject';

/**
 * Takes the section the address asks for and removes it from the address.
 * @returns The section, or `null` when the address names none (or names a project to open first).
 */
export function takeSectionFromAddress(): BackendSectionId | null {
  const address = new URL(window.location.href);

  if (address.searchParams.has(OPEN_PROJECT_ADDRESS_PARAMETER)) {
    return null;
  }

  const requested = address.searchParams.get(BACKEND_ADDRESS_PARAMETER);

  if (requested === null) {
    return null;
  }

  address.searchParams.delete(BACKEND_ADDRESS_PARAMETER);
  window.history.replaceState(window.history.state, '', `${address.pathname}${address.search}${address.hash}`);

  return isBackendSectionId(requested) ? requested : null;
}

/**
 * Takes the section `openProjectFromLink` left for the project being opened.
 * @returns The section, or `null`.
 */
function takePendingSection(): BackendSectionId | null {
  const pending = pendingBackendSectionStore.get();

  if (pending !== null) {
    pendingBackendSectionStore.set(null);
  }

  return pending;
}

/**
 * The panel, while it is open for the open project.
 * @returns The panel, or `null` when it is closed or no project is open.
 */
export function BackendPanelHost() {
  const activeProjectId = useStore(projectIdStore);
  const panel = useStore(backendPanelStore);
  const wasOpen = useRef(false);
  const isOpen = panel !== null && panel.projectId === activeProjectId;

  useEffect(() => {
    if (!activeProjectId) {
      return;
    }

    const fromAddress = takeSectionFromAddress();
    const pending = takePendingSection();
    const section = fromAddress ?? pending;

    if (section !== null) {
      openBackendPanel(activeProjectId, section);
    }
  }, [activeProjectId]);

  // A panel left open for another project (the project changed under it) is closed, never shown here.
  useEffect(() => {
    if (panel !== null && panel.projectId !== activeProjectId) {
      backendPanelStore.set(null);
    }
  }, [panel, activeProjectId]);

  // Closing gives the focus back to the ⋯ project menu, where the panel is opened from.
  useEffect(() => {
    if (wasOpen.current && !isOpen) {
      document.querySelector<HTMLElement>(`[${BACKEND_RETURN_FOCUS_ATTRIBUTE}]`)?.focus();
    }

    wasOpen.current = isOpen;
  }, [isOpen]);

  if (!activeProjectId || !isOpen) {
    return null;
  }

  return <GameBackendPanel projectId={activeProjectId} />;
}
