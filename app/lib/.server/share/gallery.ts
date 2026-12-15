/**
 * The gallery: what the public may see of it, what a developer sees of their own games, and what staff may do
 * with it (SPEC §4.8, §4.10, §5). The public list is approved games only, so a private game is never listed for
 * anyone but its owner.
 *
 * Read from the published games only, never from `projects`: a game has no project on our side.
 *
 * The public list is unauthenticated, so `toEntry` is an allow-list, not a redaction. It builds a fresh object
 * with the public fields, because "delete the private ones" is one forgotten field away from leaking an account
 * id.
 */
import { keepAlive } from '~/lib/.server/runtime/keep-alive';
import { SHARE_ID_LENGTH, shareIdFromHost } from '~/lib/share-host';
import type { GalleryDecision, StaffGame } from '~/types/gallery';
import type { GalleryStatus, PublishedGame } from '~/types/published-game';
import { removeGameByStaff } from './publish';
import { getPublishedGameStore } from './published-games';
import { listOpenReports, type PlayReport } from './reports';
import { resolveShareDomain, shareUrl } from './serve';

export interface GalleryEntry {
  /** The public key. Never the project id or the owner. */
  shareId: string;

  /** Where to play it, made here because a browser cannot see the share domain. */
  url: string;
  title: string;
  description?: string;
  publishedAt: string;

  /** The game has a public repository, so `/remix/<shareId>` works. */
  canRemix: boolean;
}

/**
 * One of a developer's own games, for *Your games* in the Gallery (T1 7a). The public entry plus its state, and
 * nothing else: only its owner ever receives it.
 */
export interface OwnGalleryEntry extends GalleryEntry {
  /** Where it stands in our Gallery. `none` is Private (D17). */
  galleryStatus: GalleryStatus;
}

export interface GalleryQuery {
  /** The most games to return. */
  limit: number;

  /** Only games that can be remixed. */
  remixableOnly?: boolean;
}

/** How many approved games the filter looks through: the newest `limit` may hold few that can be remixed. */
const MAX_FILTERED_GAMES = 1000;

function toEntry(game: PublishedGame, context?: unknown): GalleryEntry {
  return {
    shareId: game.shareId,
    url: shareUrl({ shareId: game.shareId, shareSlug: game.slug, soloLaunch: game.soloLaunch }, context),
    title: game.title,
    description: game.description,
    publishedAt: game.publishedAt,
    canRemix: Boolean(game.repositoryUrl),
  };
}

/**
 * The second allow-list, beside {@link toEntry}: the same public fields and the game's state.
 * @param game - One of the caller's own games.
 * @param context - The request's context.
 * @returns The entry for its owner.
 */
function toOwnEntry(game: PublishedGame, context?: unknown): OwnGalleryEntry {
  return { ...toEntry(game, context), galleryStatus: game.galleryStatus };
}

/**
 * A developer's own games that are online, newest first, Private ones included (D15). Never call it with an id
 * the request did not prove: it is how a private game reaches the page, and only its owner may see it listed.
 * @param userId - The signed-in caller.
 * @param context - The request's context.
 * @returns Their games that are still online, staff-removed ones left out.
 */
export async function listOwnGames(userId: string, context?: unknown): Promise<OwnGalleryEntry[]> {
  const owned = await getPublishedGameStore(context).listByOwner(userId);

  return owned.filter((game) => !game.removedAt).map((game) => toOwnEntry(game, context));
}

/** The approved games that are still online, newest first. */
export async function listGallery(query: GalleryQuery, context?: unknown): Promise<GalleryEntry[]> {
  const { limit, remixableOnly = false } = query;
  const approved = await getPublishedGameStore(context).listApproved(remixableOnly ? MAX_FILTERED_GAMES : limit);

  return approved
    .map((game) => toEntry(game, context))
    .filter((entry) => entry.canRemix || !remixableOnly)
    .slice(0, limit);
}

/* ------------------------------------------------------------------------------------------- staff */

/** Enough to count the reports of every game on screen. */
const MAX_COUNTED_REPORTS = 1000;

function toStaffGame(game: PublishedGame, reports: PlayReport[], context?: unknown): StaffGame {
  return {
    shareId: game.shareId,
    url: shareUrl({ shareId: game.shareId, shareSlug: game.slug, soloLaunch: game.soloLaunch }, context),
    title: game.title,
    description: game.description,
    repositoryUrl: game.repositoryUrl,
    galleryStatus: game.galleryStatus,
    publishedAt: game.publishedAt,
    removedAt: game.removedAt,
    openReports: reports.filter((report) => report.shareId === game.shareId).length,
  };
}

/** The games waiting for a gallery review. */
export async function listSubmissions(limit: number, context?: unknown): Promise<StaffGame[]> {
  const [submissions, reports] = await Promise.all([
    getPublishedGameStore(context).listSubmissions(limit),
    listOpenReports(context, MAX_COUNTED_REPORTS),
  ]);

  return submissions.map((game) => toStaffGame(game, reports, context));
}

/** The game part of `/app/<id>/…` and `/remix/<id>`, whatever host the address is on. */
const SHARE_PATH = /\/(?:app|remix)\/([a-z0-9]+)(?:[/?#]|$)/i;

/** The host of a pasted link, with or without its protocol. */
const LINK_HOST = /^(?:https?:\/\/)?([^/?#\s]+)/i;

/**
 * Read a share id out of what a person pasted: the id itself, a game's public link, or its remix link.
 * @returns A well-formed id, or `undefined`. The game may still not exist.
 */
export function shareIdFromText(text: string, context?: unknown): string | undefined {
  const pasted = text.trim();
  const host = LINK_HOST.exec(pasted)?.[1];
  const shareId = SHARE_PATH.exec(pasted)?.[1] ?? shareIdFromHost(host, resolveShareDomain(context)) ?? pasted;
  const isWellFormed = shareId.length === SHARE_ID_LENGTH && /^[a-z0-9]+$/i.test(shareId);

  return isWellFormed ? shareId.toLowerCase() : undefined;
}

/** Any published game, by its link or share id, staff-removed ones included. `null` when there is none. */
export async function findGameForStaff(text: string, context?: unknown): Promise<StaffGame | null> {
  const shareId = shareIdFromText(text, context);
  const game = shareId && (await getPublishedGameStore(context).get(shareId));

  return game ? toStaffGame(game, await listOpenReports(context, MAX_COUNTED_REPORTS), context) : null;
}

/** A staff decision that does not fit the game as it is now. Nothing was changed. */
export class GalleryDecisionError extends Error {
  readonly isRetryable = false;

  constructor(
    message: string,
    readonly statusCode: 404 | 409,
  ) {
    super(message);
    this.name = 'GalleryDecisionError';
  }
}

/** Why a listing decision cannot be carried out, or `undefined` when it can. */
function refuseDecision(game: PublishedGame, decision: Exclude<GalleryDecision, 'remove'>): string | undefined {
  if (game.removedAt) {
    return 'This game was already removed.';
  }

  // Only the owner asks for a listing. The question may have been withdrawn since the page was opened.
  if (decision === 'approve' && game.galleryStatus !== 'pending') {
    return 'This game is not waiting for a review, so it cannot be added to the gallery.';
  }

  if (decision === 'reject' && game.galleryStatus !== 'pending' && game.galleryStatus !== 'approved') {
    return 'This game is not in the gallery.';
  }

  return undefined;
}

/** Carry a decision out. `null` when the game is gone. */
async function applyDecision(
  shareId: string,
  decision: GalleryDecision,
  context?: unknown,
): Promise<PublishedGame | null> {
  if (decision === 'remove') {
    // Kept alive past a closed tab: a removal that stops half way would leave files behind.
    return keepAlive(context, removeGameByStaff(shareId, context), 'remove a game');
  }

  return getPublishedGameStore(context).setGalleryStatus(shareId, decision === 'approve' ? 'approved' : 'rejected');
}

/**
 * Act on a published game as staff. The caller checks that this is an admin.
 * @throws {GalleryDecisionError} When the game is gone, or its state has changed since staff saw it.
 */
export async function decideOnGame(shareId: string, decision: GalleryDecision, context?: unknown): Promise<StaffGame> {
  const game = await getPublishedGameStore(context).get(shareId);
  const refusal = game && decision !== 'remove' ? refuseDecision(game, decision) : undefined;

  if (refusal) {
    throw new GalleryDecisionError(refusal, 409);
  }

  const changed = game && (await applyDecision(shareId, decision, context));

  if (!changed) {
    throw new GalleryDecisionError('That game does not exist any more.', 404);
  }

  return toStaffGame(changed, await listOpenReports(context, MAX_COUNTED_REPORTS), context);
}
