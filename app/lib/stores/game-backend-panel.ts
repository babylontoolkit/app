/**
 * Which project's Game Backend panel is open, and at which section (supabase-game-backend T6, D60).
 *
 * The panel belongs to the open project: the ⋯ project menu's **Backend** row opens it, sections move between
 * each other through `openBackendPanel`, and a link into a project that is not open yet leaves its section in
 * `pendingBackendSectionStore` for `BackendPanelHost` to pick up once the project is open.
 */
import { atom } from 'nanostores';
import type { BackendSectionId } from '~/lib/game-backend/project-settings';

/** Marks the control the focus goes back to when the panel closes: the ⋯ project menu's button. */
export const BACKEND_RETURN_FOCUS_ATTRIBUTE = 'data-backend-return-focus';

/** The open panel: the project it shows and the section in front, or `null` when closed. */
export const backendPanelStore = atom<{ projectId: string; section: BackendSectionId } | null>(null);

/** A section a link asked for before its project was open; `BackendPanelHost` opens it and clears it. */
export const pendingBackendSectionStore = atom<BackendSectionId | null>(null);

/**
 * Opens a project's panel, or moves an open one to another section.
 * @param projectId - The open project's id.
 * @param section - The section to show. Default: Overview.
 */
export function openBackendPanel(projectId: string, section: BackendSectionId = 'overview'): void {
  backendPanelStore.set({ projectId, section });
}

/** Closes the panel. */
export function closeBackendPanel(): void {
  backendPanelStore.set(null);
}
