/**
 * What the two published-game routes share (SPEC §4.8): the ownership wall, the card a browser may send and
 * receive, and the refusals it gets.
 */
import { json } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { NotFoundError } from '~/lib/.server/projects/ownership';
import type { AuthUser } from '~/lib/.server/supabase/auth';
import {
  MAX_GAME_DESCRIPTION_LENGTH,
  MAX_GAME_TITLE_LENGTH,
  type PublishedGame,
  type PublishedGameCard,
} from '~/types/published-game';
import { GameRemovedError, UnsafeBuildPathError, type GameCardInput } from './publish';
import { getPublishedGameStore } from './published-games';
import { checkRepositoryAddress, RepositoryRefusedError } from './repository-check';
import { shareUrl } from './serve';

/** A card field the caller sent that cannot be used. Nothing was changed. */
export class InvalidCardError extends Error {
  readonly statusCode = 400;
  readonly isRetryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'InvalidCardError';
  }
}

/**
 * Turn a share id from the caller into a game they own, or throw.
 *
 * Somebody else's game is a 404 with the same words as a missing one, like `requireOwnedProject`. A game
 * staff removed is returned: check `removedAt`.
 */
export async function requireOwnedGame(user: AuthUser, shareId: string, context?: unknown): Promise<PublishedGame> {
  const game = await getPublishedGameStore(context).get(shareId);

  if (!game || game.userId !== user.id) {
    throw new NotFoundError('That game does not exist.');
  }

  return game;
}

/** A game for its owner's browser, with its public link. The link is only ever made here, on the server. */
export function toGameCard(game: PublishedGame, context?: unknown): PublishedGameCard {
  const { userId: _userId, ...card } = game;

  return {
    ...card,
    url: shareUrl({ shareId: game.shareId, shareSlug: game.slug, soloLaunch: game.soloLaunch }, context),
  };
}

/** A text field of the card: absent stays absent, anything but text is refused. */
function optionalText(value: unknown, field: string, maxLength: number): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== 'string') {
    throw new InvalidCardError(`The ${field} must be text.`);
  }

  const text = value.trim();

  if (text.length > maxLength) {
    throw new InvalidCardError(`The ${field} can be at most ${maxLength} characters.`);
  }

  return text;
}

/**
 * Read the card out of a request body. Every other field of the body is ignored. No repository is contacted
 * here: `checkCardRepository` does that, after everything cheaper has passed.
 */
export function readCard(body: Record<string, unknown>): GameCardInput {
  const { repositoryUrl } = body;

  if (repositoryUrl !== undefined && repositoryUrl !== null && typeof repositoryUrl !== 'string') {
    throw new InvalidCardError('The repository address must be text.');
  }

  return {
    title: optionalText(body.title, 'title', MAX_GAME_TITLE_LENGTH),
    description: optionalText(body.description, 'description', MAX_GAME_DESCRIPTION_LENGTH),
    submitToGallery: typeof body.submitToGallery === 'boolean' ? body.submitToGallery : undefined,

    // An emptied field clears the address, like `null`.
    repositoryUrl: typeof repositoryUrl === 'string' ? repositoryUrl.trim() || null : repositoryUrl,
  };
}

/**
 * Replace a typed repository address with the checked one.
 * @throws {RepositoryRefusedError} Nothing has been changed when this throws.
 */
export async function checkCardRepository(
  input: { card: GameCardInput; userId: string; game?: PublishedGame },
  context?: unknown,
): Promise<GameCardInput> {
  const { card, userId, game } = input;

  if (!card.repositoryUrl) {
    return card;
  }

  const address = { userId, address: card.repositoryUrl, savedAddress: game?.repositoryUrl };

  return { ...card, repositoryUrl: await checkRepositoryAddress(address, context) };
}

/** Error responses for the game routes. A refused repository names the field it belongs beside. */
export function gameErrorResponse(error: unknown): Response {
  if (error instanceof RepositoryRefusedError) {
    const { statusCode, isRetryable, reason, message } = error;

    return json({ error: true, field: 'repositoryUrl', reason, message, isRetryable }, { status: statusCode });
  }

  if (error instanceof GameRemovedError || error instanceof InvalidCardError || error instanceof UnsafeBuildPathError) {
    return json({ error: true, message: error.message, isRetryable: false }, { status: error.statusCode });
  }

  return errorResponse(error);
}
