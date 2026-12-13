/**
 * A published game as the app and the server both see it (SPEC §4.8).
 *
 * The client may not import `.server/**`, so the shape lives on the public side of the seam, like
 * `~/types/share`.
 */

/** `none` = online but not listed; `pending` = waiting for review; only staff set the other two. */
export type GalleryStatus = 'none' | 'pending' | 'approved' | 'rejected';

/** Everything the platform keeps about a published game, beside its build files. */
export interface PublishedGame {
  shareId: string;
  userId: string;
  title: string;
  description?: string;

  /** The readable half of the public host name. Decoration: not unique, and free to change. */
  slug?: string;
  soloLaunch: boolean;

  /** A public GitHub or GitLab address. Present means the game can be remixed. */
  repositoryUrl?: string;
  galleryStatus: GalleryStatus;

  /** Bytes of the stored build. 0 on a game published before builds were measured. */
  buildBytes: number;

  /** The first publish. `updatedAt` is the last new build or card change. */
  publishedAt: string;
  updatedAt: string;

  /** Set when staff took the game down. Its files are gone and it cannot be published again. */
  removedAt?: string;
}

/** A game as its owner's browser gets it: without the account id, with the public link the server made. */
export type PublishedGameCard = Omit<PublishedGame, 'userId'> & { url: string };

/** What anyone may know about a game that can be remixed. Never who made it. */
export interface RemixableGame {
  shareId: string;
  title: string;
  description?: string;

  /** Where the copy comes from: the public address saved on the game. */
  repositoryUrl: string;
}

/** `GET /api/published-games`. */
export interface PublishedGamesResponse {
  /** The caller's own games, newest first, including any that staff took down (`removedAt`). */
  games: PublishedGameCard[];

  /** The largest build that can be published, in MB (`BUILD_MAX_MB`). */
  maxBuildMb: number;
}

/** Longest title and description a game card takes. */
export const MAX_GAME_TITLE_LENGTH = 120;
export const MAX_GAME_DESCRIPTION_LENGTH = 500;
