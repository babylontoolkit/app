/** The card as the Share dialog edits it, and what of it has to be sent (SPEC §4.8). Pure. */
import type { GameCardFields } from '~/lib/share/published-games-client';
import type { PublishedGameCard } from '~/types/published-game';

/** What the Share window and the edit window hold while the user types. */
export interface CardDraft {
  title: string;
  description: string;
  repositoryUrl: string;

  /** Public in our Gallery (`true`), or Private (`false`, the first choice of a new game — D15). */
  isPublic: boolean;
}

/**
 * The card of a game that was never shared: Private, titled after the project when it has a name.
 * @param projectName - The project's name, suggested as the title.
 * @returns A fresh draft.
 */
export function newCardDraft(projectName: string | undefined): CardDraft {
  return { title: projectName ?? '', description: '', repositoryUrl: '', isPublic: false };
}

/**
 * The card of a shared game as it is now. Its Public or Private choice is the one its developer last made:
 * only `none` is Private (D17).
 * @param game - The shared game.
 * @returns The draft the form starts from.
 */
export function draftOfGame(game: PublishedGameCard): CardDraft {
  return {
    title: game.title,
    description: game.description ?? '',
    repositoryUrl: game.repositoryUrl ?? '',
    isPublic: game.galleryStatus !== 'none',
  };
}

/**
 * The whole card of a new game.
 * @param draft - What the user wrote.
 * @returns Every field, `submitToGallery` included.
 */
export function cardOfNewGame(draft: CardDraft): GameCardFields {
  return {
    title: draft.title.trim(),
    description: draft.description.trim(),
    repositoryUrl: draft.repositoryUrl.trim() || null,
    submitToGallery: draft.isPublic,
  };
}

/**
 * Only what differs from the game, so an edit never resets what the user did not touch.
 * @param draft - What the user wrote.
 * @param game - The shared game.
 * @returns The changed fields; empty when nothing changed.
 */
export function changedCard(draft: CardDraft, game: PublishedGameCard): GameCardFields {
  const saved = draftOfGame(game);
  const next = cardOfNewGame(draft);

  return {
    ...(next.title !== saved.title ? { title: next.title } : {}),
    ...(next.description !== saved.description ? { description: next.description } : {}),
    ...(next.repositoryUrl !== (saved.repositoryUrl || null) ? { repositoryUrl: next.repositoryUrl } : {}),
    ...(draft.isPublic !== saved.isPublic ? { submitToGallery: draft.isPublic } : {}),
  };
}

/**
 * The card sent with a new version: what changed, and always the Public or Private choice, because a new build
 * without it is shared as Private.
 * @param draft - What the user wrote.
 * @param game - The shared game the build replaces.
 * @returns The changed fields with `submitToGallery`.
 */
export function cardOfNewVersion(draft: CardDraft, game: PublishedGameCard): GameCardFields {
  return { ...changedCard(draft, game), submitToGallery: draft.isPublic };
}
