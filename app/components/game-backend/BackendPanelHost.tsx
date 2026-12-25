/**
 * Hosts the open project's Game Backend panel (supabase-game-backend T6, D60).
 *
 * The panel is opened from the ⋯ project menu's **Backend** row (`OverflowMenu`), not from a toolbar button: the
 * top bar was getting crowded (owner, 2026-12-15). This host stays mounted in the header while a project is open,
 * so the panel, the address and the links into it work whatever opened it. When the project opens, a section
 * asked for by the address (`?backend=<section>`, removed straight away) or left by `openProjectFromLink` opens
 * the panel there.
 *
 * Because it is mounted for every open project, it is also where the project's settings file is stamped with the
 * project's own CODEWRX game key (codewrx-player-services T8), whether or not the panel is ever opened.
 *
 * The panel follows the project's gate, `"enabled"` in `src/config/game-backend.json` (game-services-gate D3): while
 * it is off the panel never shows, whatever opened it, and a link into a section shows one toast instead. A panel
 * open when the gate turns off is closed.
 */
import { useStore } from '@nanostores/react';
import { computed } from 'nanostores';
import { useEffect, useRef } from 'react';
import { toast } from 'react-toastify';
import { bootProgress, importTailActive, shouldCoverWorkspace } from '~/lib/stores/boot-progress';
import { workbenchStore } from '~/lib/stores/workbench';
import type { FileMap } from '~/lib/stores/files';
import { projectId as projectIdStore } from '~/lib/persistence';
import {
  BACKEND_RETURN_FOCUS_ATTRIBUTE,
  backendPanelStore,
  openBackendPanel,
  pendingBackendSectionStore,
} from '~/lib/stores/game-backend-panel';
import { gameServicesEnabledInFiles, usePlayerServicesStamp } from '~/lib/game-backend/player-services-stamp';
import type { BackendSectionId } from '~/lib/game-backend/project-settings';
import { GameBackendPanel } from './GameBackendPanel';
import { isBackendSectionId } from './sections';

/** The address parameter that names a section to open. */
export const BACKEND_ADDRESS_PARAMETER = 'backend';

/** The address parameter `GameBackendLinkOpener` handles; while it is there, that opener owns the address. */
export const OPEN_PROJECT_ADDRESS_PARAMETER = 'openProject';

/** Where the gate is set, as the ⋯ menu's disabled Game Services row says it. */
export const GAME_SERVICES_OFF_HINT = 'Off in src/config/game-backend.json';

/** The one toast a link into the panel shows while the gate is off. */
export const GAME_SERVICES_OFF_TOAST =
  'Game services are off for this project ("enabled" in src/config/game-backend.json).';

/** The toast's id, so a link answered twice (React's development double effects) still shows one toast. */
const GAME_SERVICES_OFF_TOAST_ID = 'game-services-off';

/**
 * The open project's gate: `unknown` until its files have arrived (a link waits for the answer), then `on` or `off`.
 */
export type GameServicesGate = 'unknown' | 'on' | 'off';

/**
 * Whether the file map holds anything yet; it stops at the first entry, so a large project costs nothing.
 * @param files - The open project's file map.
 * @returns True once any file or folder has arrived.
 */
function hasAnyEntry(files: FileMap): boolean {
  for (const path in files) {
    if (files[path] !== undefined) {
      return true;
    }
  }

  return false;
}

/**
 * The open project's gate, followed from the workbench's file map. A computed store tells its listeners only when
 * the answer changes, so the menu and the host never draw themselves again for the files an agent writes.
 */
export const gameServicesGateStore = computed(
  [workbenchStore.files, bootProgress, importTailActive],
  (files: FileMap, bootPhase, isImporting): GameServicesGate => {
    if (!hasAnyEntry(files)) {
      return 'unknown';
    }

    if (gameServicesEnabledInFiles(files)) {
      return 'on';
    }

    // A settings file that has not arrived yet reads as off, so "off" is only said once the project has loaded.
    return shouldCoverWorkspace(bootPhase, isImporting) ? 'unknown' : 'off';
  },
);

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
  usePlayerServicesStamp(activeProjectId);

  const gate = useStore(gameServicesGateStore);
  const openPanel = useStore(backendPanelStore);

  // Settings → Game Backends shows its own panel, for any project.
  const panel = openPanel?.place === 'settings' ? null : openPanel;
  const wasOpen = useRef(false);

  /* The section a link asked for, held until the project's files say whether the gate is on. */
  const linkedSection = useRef<BackendSectionId | null>(null);
  const isOpen = panel !== null && panel.projectId === activeProjectId && gate !== 'off';

  useEffect(() => {
    if (!activeProjectId) {
      return;
    }

    const section = takeSectionFromAddress() ?? takePendingSection();

    // Kept when nothing new is asked: React's development double effect finds the address already emptied.
    if (section !== null) {
      linkedSection.current = section;
    }
  }, [activeProjectId]);

  useEffect(() => {
    const section = linkedSection.current;

    if (!activeProjectId || section === null || gate === 'unknown') {
      return;
    }

    linkedSection.current = null;

    if (gate === 'on') {
      openBackendPanel(activeProjectId, section);
      return;
    }

    toast.info(GAME_SERVICES_OFF_TOAST, { toastId: GAME_SERVICES_OFF_TOAST_ID });
  }, [activeProjectId, gate]);

  // A panel left open for another project (the project changed under it), or after the gate turned off, is closed.
  useEffect(() => {
    if (panel !== null && (panel.projectId !== activeProjectId || gate === 'off')) {
      backendPanelStore.set(null);
    }
  }, [panel, activeProjectId, gate]);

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
