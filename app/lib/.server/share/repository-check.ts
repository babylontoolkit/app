/**
 * The check behind *Public repository for remixing* (SPEC §4.8).
 *
 * Only an address this module returned is ever saved on a game. The check downloads the repository once and
 * throws the files away; a remix downloads it again, from its owner.
 */
import { readPublicRepository, type PublicRepositoryRefusal } from '~/lib/.server/git/public-repository';
import { enforceUserRateLimit, type UserRateLimitRule } from '~/lib/.server/security/user-rate-limit';

/** A check can pull a whole repository through our egress, so it is bounded like an import. */
export const REPOSITORY_CHECK_RATE_LIMIT: UserRateLimitRule = { windowMs: 60 * 60 * 1000, max: 20 };

/** How long a good answer stands. The dialog checks first and publishes after a build that takes minutes. */
const ANSWER_LIFETIME_MS = 20 * 60 * 1000;

/** The address was refused. `message` is written for the person who typed it and is shown as it is. */
export class RepositoryRefusedError extends Error {
  /** `busy` says nothing about the repository, so it is a "try again", never a refusal of the address. */
  readonly statusCode: 422 | 503;
  readonly isRetryable: boolean;

  constructor(
    readonly reason: PublicRepositoryRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'RepositoryRefusedError';
    this.isRetryable = reason === 'busy';
    this.statusCode = this.isRetryable ? 503 : 422;
  }
}

/** Addresses that passed, with the time their answer runs out. Keyed by what the check returned. */
const recentAnswers = new Map<string, number>();

function isRecentAnswer(address: string, now: number): boolean {
  for (const [known, expiresAt] of recentAnswers) {
    if (expiresAt <= now) {
      recentAnswers.delete(known);
    }
  }

  return recentAnswers.has(address);
}

/**
 * The address to save for a repository, or a refusal.
 * @param input.address - What the user typed, or an address this function returned a moment ago.
 * @param input.savedAddress - The game's current address. It was checked when it was saved.
 * @returns The repository's own page at its current name.
 * @throws {RepositoryRefusedError} When it cannot be used for remixing.
 */
export async function checkRepositoryAddress(
  input: { userId: string; address: string; savedAddress?: string; now?: number },
  context?: unknown,
): Promise<string> {
  const address = input.address.trim();
  const now = input.now ?? Date.now();

  if (address === input.savedAddress || isRecentAnswer(address, now)) {
    return address;
  }

  await enforceUserRateLimit({
    userId: input.userId,
    bucket: 'repository-check',
    rule: REPOSITORY_CHECK_RATE_LIMIT,
    subject: 'repository checks',
  });

  const result = await readPublicRepository(address, context);

  if (!result.usable) {
    throw new RepositoryRefusedError(result.reason, result.message);
  }

  recentAnswers.set(result.repositoryUrl, now + ANSWER_LIFETIME_MS);

  return result.repositoryUrl;
}

/** Test seam: forget every answer. */
export function forgetCheckedRepositories(): void {
  recentAnswers.clear();
}
