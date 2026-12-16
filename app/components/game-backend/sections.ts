/**
 * The sections of the Game Backend panel (supabase-game-backend D61, T6).
 *
 * All nine are listed from the first panel on; a section whose component has not arrived yet renders
 * `NotReadySection` (see `section-components.tsx`), so a later task adds one line there and nothing here.
 */
import type { BackendSectionId } from '~/lib/game-backend/project-settings';

export type { BackendSectionId } from '~/lib/game-backend/project-settings';

/** One section: its id, its label in the side list and the phone menu, and its UnoCSS icon. */
export interface BackendSection {
  id: BackendSectionId;
  label: string;
  icon: string;
}

/** Every section of the panel, in the order the side list shows them. */
export const BACKEND_SECTIONS: readonly BackendSection[] = [
  { id: 'overview', label: 'Overview', icon: 'i-ph:gauge' },
  { id: 'supabase', label: 'Supabase', icon: 'i-ph:database' },
  { id: 'sign-in', label: 'Sign-in', icon: 'i-ph:sign-in' },
  { id: 'who-can-play', label: 'Who can play', icon: 'i-ph:users-three' },
  { id: 'players', label: 'Players', icon: 'i-ph:user-list' },
  { id: 'leaderboards', label: 'Leaderboards', icon: 'i-ph:ranking' },
  { id: 'shop', label: 'Shop', icon: 'i-ph:storefront' },
  { id: 'game-server', label: 'Game server', icon: 'i-ph:hard-drives' },
  { id: 'use-in-game', label: 'Use it in your game', icon: 'i-ph:code' },
];

/**
 * Whether a value names a panel section, e.g. the `backend=` parameter of an address.
 * @param value - The value to check.
 * @returns `true` for one of the nine section ids.
 */
export function isBackendSectionId(value: unknown): value is BackendSectionId {
  return BACKEND_SECTIONS.some((section) => section.id === value);
}

/**
 * The label of a section.
 * @param id - The section id.
 * @returns Its label.
 */
export function sectionLabel(id: BackendSectionId): string {
  return BACKEND_SECTIONS.find((section) => section.id === id)?.label ?? id;
}

/** The panel's main action button. */
export const PANEL_PRIMARY_BUTTON =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-50 ' +
  'bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text ' +
  'hover:bg-bolt-elements-button-primary-backgroundHover';

/** The panel's other buttons. */
export const PANEL_SECONDARY_BUTTON =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-50 ' +
  'bg-bolt-elements-button-secondary-background text-bolt-elements-button-secondary-text ' +
  'hover:bg-bolt-elements-button-secondary-backgroundHover';

/** A button that deletes or disconnects: said in words, coloured as a warning too. */
export const PANEL_DANGER_BUTTON =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-50 ' +
  'border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10';

/** A text field of the panel. */
export const PANEL_INPUT =
  'w-full rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-2.5 py-1.5 ' +
  'text-sm text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary ' +
  'focus:outline-none focus:ring-2 focus:ring-bolt-elements-borderColorActive read-only:opacity-70';

/** A card that groups one part of a section. */
export const PANEL_CARD = 'rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-4';

/** A section's heading. */
export const PANEL_HEADING = 'text-base font-semibold text-bolt-elements-textPrimary';

/** Body text of a section. */
export const PANEL_TEXT = 'text-sm text-bolt-elements-textSecondary';
