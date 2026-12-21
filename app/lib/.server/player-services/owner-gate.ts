/**
 * Whether a game's CODEWRX Player Services run now (codewrx-player-services D16).
 *
 * Player Services follow the plan of the game's owner, through the same decision as Game Backend passes and
 * developer API keys (`decideOwnerAccess`), so a developer never gets two different answers. An active plan and the
 * 14-day notice of an ended plan are `open`; after the notice the game is `offline` and every public route answers
 * `backend_offline`.
 *
 * Each owner's answer is reused for five minutes, so a busy game does not read the plan on every score.
 *
 * 🔴 A fault on our side never takes a game offline: when the plan cannot be read (`retry`, or the decision throws)
 * the last answer stands, and with no earlier answer the game is `open`.
 */
import { decideOwnerAccess, type OwnerAccess } from '~/lib/.server/game-backend/owner-access';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('player-services.owner-gate');

/** Whether a game's Player Services run now. */
export type GameAccess = 'open' | 'offline';

/** How long one owner's answer is reused, in milliseconds. */
export const GAME_ACCESS_CACHE_MS = 300000;

/** The answer when the plan cannot be read and nothing was answered before. */
const ACCESS_WITHOUT_AN_ANSWER: GameAccess = 'open';

/** One owner's last answer and when it was read, in milliseconds since the epoch. */
interface CachedGameAccess {
  access: GameAccess;
  readAt: number;
}

/** The last answer of each owner, by account id. */
const accessByOwner = new Map<string, CachedGameAccess>();

/** The decision a test injected, or `undefined` for the real one. */
let testDecider: typeof decideOwnerAccess | undefined;

/**
 * Turns the owner's plan decision into what a game gets.
 *
 * @param decision - What `decideOwnerAccess` answered.
 * @returns `open` or `offline`, or `null` when the plan could not be read.
 */
function gameAccessOf(decision: OwnerAccess): GameAccess | null {
  if (decision.state === 'retry') {
    return null;
  }

  return decision.state === 'refused' ? 'offline' : 'open';
}

/**
 * Asks the plan decision for one owner, treating a thrown error like a plan that cannot be read.
 *
 * @param ownerId - The owner's account id.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `open` or `offline`, or `null` on a fault.
 */
async function decideGameAccess(ownerId: string, context: unknown, now: number): Promise<GameAccess | null> {
  const decide = testDecider ?? decideOwnerAccess;

  try {
    return gameAccessOf(await decide(ownerId, context, now));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(`Could not read the plan of owner ${ownerId}: ${reason}`);

    return null;
  }
}

/**
 * Whether the Player Services of one owner's games run now.
 *
 * @param ownerId - An account id the server read from the game's registry row, never one a caller sent.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns `open` or `offline`. Never throws: a fault answers the last answer, or `open` when there is none.
 */
export async function readGameAccess(ownerId: string, context: unknown, now: number): Promise<GameAccess> {
  const cached = accessByOwner.get(ownerId);

  if (cached && now - cached.readAt < GAME_ACCESS_CACHE_MS) {
    return cached.access;
  }

  const freshAccess = await decideGameAccess(ownerId, context, now);

  if (freshAccess === null) {
    // The stale answer keeps its old read time, so the next call asks the plan again.
    return cached?.access ?? ACCESS_WITHOUT_AN_ANSWER;
  }

  accessByOwner.set(ownerId, { access: freshAccess, readAt: now });

  return freshAccess;
}

/**
 * Test seam: every caller's plan decision comes from this function until it is reset with `undefined`.
 *
 * @param decider - The stand-in for `decideOwnerAccess`, or `undefined` for the real one.
 */
export function setOwnerAccessDeciderForTests(decider: typeof decideOwnerAccess | undefined): void {
  testDecider = decider;
}

/** Test seam: forgets every owner's answer, so the next call reads the plan again. */
export function clearGameAccessCache(): void {
  accessByOwner.clear();
}
