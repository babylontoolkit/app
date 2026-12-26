/**
 * Which project's Game Backend panel is open, and at which section (supabase-game-backend T6, D60).
 *
 * The panel belongs to the open project: the ⋯ project menu's **Backend** row opens it, sections move between
 * each other through `openBackendPanel`, and a link into a project that is not open yet leaves its section in
 * `pendingBackendSectionStore` for `BackendPanelHost` to pick up once the project is open.
 *
 * Settings → Game Services shows the same panel inside its own window for a project that is not open
 * (`openBackendPanelInSettings`); `BackendPanelHost` leaves that one alone.
 */
import { atom } from 'nanostores';
import type { BackendSectionId } from '~/lib/game-backend/project-settings';

/** Marks the control the focus goes back to when the panel closes: the ⋯ project menu's button. */
export const BACKEND_RETURN_FOCUS_ATTRIBUTE = 'data-backend-return-focus';

/** An open panel. */
export interface OpenBackendPanel {
  /** The project it shows. */
  projectId: string;

  /** The section in front. */
  section: BackendSectionId;

  /** `settings` while it is shown inside the Settings window; absent for the panel over the workspace. */
  place?: 'settings';
}

/** The open panel, or `null` when closed. */
export const backendPanelStore = atom<OpenBackendPanel | null>(null);

/** A section a link asked for before its project was open; `BackendPanelHost` opens it and clears it. */
export const pendingBackendSectionStore = atom<BackendSectionId | null>(null);

/**
 * Opens a project's panel, or moves an open one to another section, wherever it is shown.
 * @param projectId - The project's id.
 * @param section - The section to show. Default: Overview.
 */
export function openBackendPanel(projectId: string, section: BackendSectionId = 'overview'): void {
  const current = backendPanelStore.get();
  const place = current?.projectId === projectId ? current.place : undefined;

  backendPanelStore.set({ projectId, section, ...(place ? { place } : {}) });
}

/**
 * Opens a project's panel at its overview inside the Settings window. The project does not have to be open.
 * @param projectId - The project's id.
 */
export function openBackendPanelInSettings(projectId: string): void {
  backendPanelStore.set({ projectId, section: 'overview', place: 'settings' });
}

/** Closes the panel. */
export function closeBackendPanel(): void {
  backendPanelStore.set(null);
}
