/**
 * The gallery as staff see it (SPEC §4.10): what `/api/admin/gallery` sends and takes. The client may not import
 * `.server/**`, so the shapes live here, like `~/types/published-game`.
 */
import type { PublishedGameCard } from '~/types/published-game';

/** One game in the Admin tab. Carries no account id: a review is about the game. */
export interface StaffGame
  extends Pick<
    PublishedGameCard,
    'shareId' | 'url' | 'title' | 'description' | 'repositoryUrl' | 'galleryStatus' | 'publishedAt' | 'removedAt'
  > {
  /** Reports nobody has answered yet. They close when the game is removed. */
  openReports: number;
}

/**
 * - `approve`: list a game its owner submitted.
 * - `reject`: turn a submission down, or take a listed game out of the gallery. The game stays online.
 * - `remove`: take the game down for good, whatever its gallery state.
 */
export const GALLERY_DECISIONS = ['approve', 'reject', 'remove'] as const;

export type GalleryDecision = (typeof GALLERY_DECISIONS)[number];
