/**
 * The component of each Game Backend panel section (supabase-game-backend D61, T6).
 *
 * A section task adds its one line to `SECTION_COMPONENTS`; a section without a line renders `NotReadySection`,
 * so the panel lists all nine sections from the start and no task owns a growing switch.
 */
import type { ComponentType } from 'react';
import type { BackendSectionId, BackendStatus } from '~/lib/game-backend/project-settings';
import { GameServerSection } from './sections/GameServerSection';
import { LeaderboardsSection } from './sections/LeaderboardsSection';
import { OverviewSection } from './sections/OverviewSection';
import { PlayersSection } from './sections/PlayersSection';
import { ShopSection } from './sections/ShopSection';
import { SignInSection } from './sections/SignInSection';
import { SupabaseSection } from './sections/SupabaseSection';
import { UseInGameSection } from './sections/UseInGameSection';
import { WhoCanPlaySection } from './sections/WhoCanPlaySection';
import { PANEL_CARD, PANEL_TEXT } from './sections';

/** What every panel section receives. */
export interface BackendSectionProps {
  projectId: string;

  /** The project's name, when whoever opened the panel knows it; the open project's name is already on hand. */
  projectName?: string;
  status: BackendStatus;

  /** Reads the status again after a change. */
  reloadStatus: () => Promise<void>;
}

/** The component of each section that exists so far (D61); later tasks add their line. */
export const SECTION_COMPONENTS: Partial<Record<BackendSectionId, ComponentType<BackendSectionProps>>> = {
  overview: OverviewSection,
  supabase: SupabaseSection,
  'sign-in': SignInSection,
  'who-can-play': WhoCanPlaySection,
  players: PlayersSection,
  leaderboards: LeaderboardsSection,
  shop: ShopSection,
  'game-server': GameServerSection,
  'use-in-game': UseInGameSection,
};

/** The text of a section whose component has not arrived yet (D61). */
export const NOT_READY_TEXT = 'This part of the panel arrives in a later update.';

/**
 * Shown for a section whose component is not registered yet.
 * @returns The note.
 */
export function NotReadySection() {
  return (
    <div className={PANEL_CARD}>
      <p className={`${PANEL_TEXT} flex items-center gap-2`}>
        <span className="i-ph:hourglass-medium text-lg" aria-hidden="true" />
        {NOT_READY_TEXT}
      </p>
    </div>
  );
}
