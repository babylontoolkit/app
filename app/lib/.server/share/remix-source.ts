/**
 * What a remix starts from: the public record of a game, and the repository saved on it (SPEC §4.8).
 *
 * The address always comes from our own record, never from a link or a browser, and the repository is read as
 * anybody could read it. A visitor's own GitHub or GitLab account is never used: a link from a stranger must
 * not be able to copy a private repository only the visitor can see.
 */
import { readPublicRepository } from '~/lib/.server/git/public-repository';
import { enforceUserRateLimit, type UserRateLimitRule } from '~/lib/.server/security/user-rate-limit';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import type { PublishedGame, RemixableGame } from '~/types/published-game';
import { getPublishedGameStore } from './published-games';
import { RepositoryRefusedError } from './repository-check';

/** Each copy downloads a whole repository through our egress, so it is bounded like an import. */
export const REMIX_RATE_LIMIT: UserRateLimitRule = { windowMs: 60 * 60 * 1000, max: 20 };

/** Why a game cannot be remixed. The page shows `message` as it is. */
export interface RemixUnavailable {
  status: 'unavailable';
  reason: 'unknown' | 'removed' | 'no-repository';
  message: string;
}

/** `game` still holds its owner's id. Only `toRemixableGame` makes something a browser may have. */
export type RemixLookup = { status: 'ready'; game: PublishedGame & { repositoryUrl: string } } | RemixUnavailable;

/** The files of a copy, and the address they came from at its current name. */
export interface RemixSource {
  repositoryUrl: string;
  files: SerializedFileMap;
}

/**
 * Look up a game somebody wants to remix. Reads our record only: no repository is contacted, nothing changes.
 * @returns The record, or why there is nothing to remix.
 */
export async function findRemixableGame(shareId: string, context?: unknown): Promise<RemixLookup> {
  const game = await getPublishedGameStore(context).get(shareId);

  if (!game) {
    return {
      status: 'unavailable',
      reason: 'unknown',
      message: 'We could not find this game. It may have been taken offline, or the link may be incomplete.',
    };
  }

  if (game.removedAt) {
    return {
      status: 'unavailable',
      reason: 'removed',
      message: 'This game was removed by our staff, so it can no longer be remixed.',
    };
  }

  const { title, repositoryUrl } = game;

  if (!repositoryUrl) {
    return {
      status: 'unavailable',
      reason: 'no-repository',
      message: `"${title}" can be played but not remixed, because its maker has not shared a public repository for it.`,
    };
  }

  return { status: 'ready', game: { ...game, repositoryUrl } };
}

/** The part of a record anyone may see on the remix page. */
export function toRemixableGame(game: PublishedGame & { repositoryUrl: string }): RemixableGame {
  const { shareId, title, description, repositoryUrl } = game;

  return { shareId, title, repositoryUrl, ...(description ? { description } : {}) };
}

/**
 * Download the repository of a game, as it is now.
 * @param input.repositoryUrl - From the game's record.
 * @throws {RepositoryRefusedError} When it can no longer be copied, e.g. because it became private.
 */
export async function downloadRemixSource(
  input: { userId: string; repositoryUrl: string },
  context?: unknown,
): Promise<RemixSource> {
  await enforceUserRateLimit({ userId: input.userId, bucket: 'remix', rule: REMIX_RATE_LIMIT, subject: 'remixes' });

  const result = await readPublicRepository(input.repositoryUrl, context);

  if (!result.usable) {
    throw new RepositoryRefusedError(result.reason, result.message);
  }

  return { repositoryUrl: result.repositoryUrl, files: result.files };
}
