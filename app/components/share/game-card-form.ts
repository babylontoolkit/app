/** The card as the Share dialog edits it, and what of it has to be sent (SPEC §4.8). Pure. */
import type { GameCardFields } from '~/lib/share/published-games-client';
import type { PublishedGameCard } from '~/types/published-game';

export interface CardDraft {
  title: string;
  description: string;
  repositoryUrl: string;

  /** Listed, or asking to be. */
  inGallery: boolean;
}

export function newCardDraft(projectName: string | undefined): CardDraft {
  return { title: projectName ?? '', description: '', repositoryUrl: '', inGallery: false };
}

export function draftOfGame(game: PublishedGameCard): CardDraft {
  return {
    title: game.title,
    description: game.description ?? '',
    repositoryUrl: game.repositoryUrl ?? '',
    inGallery: game.galleryStatus === 'pending' || game.galleryStatus === 'approved',
  };
}

/** The whole card of a new game. */
export function cardOfNewGame(draft: CardDraft): GameCardFields {
  return {
    title: draft.title.trim(),
    description: draft.description.trim(),
    repositoryUrl: draft.repositoryUrl.trim() || null,
    submitToGallery: draft.inGallery,
  };
}

/** Only what differs from the game, so an update never resets what the user did not touch. */
export function changedCard(draft: CardDraft, game: PublishedGameCard): GameCardFields {
  const saved = draftOfGame(game);
  const next = cardOfNewGame(draft);

  return {
    ...(next.title !== saved.title ? { title: next.title } : {}),
    ...(next.description !== saved.description ? { description: next.description } : {}),
    ...(next.repositoryUrl !== (saved.repositoryUrl || null) ? { repositoryUrl: next.repositoryUrl } : {}),
    ...(draft.inGallery !== saved.inGallery ? { submitToGallery: draft.inGallery } : {}),
  };
}
