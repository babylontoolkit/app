/**
 * Which companion project a game works in, while one turn runs (SPEC §4.17).
 *
 * The browser keeps the companion in the game's `.btk/project.json` and sends it with each request. A bridge job that
 * creates, opens, adopts or selects a project for the game's own engine records it here, and so does finished work in a
 * project the model only named (`project-work.ts`): the rest of the turn works in it, and the browser is told so that
 * it can write it down.
 *
 * The browser may not be listening when a job ends: the tab was closed, the turn was over, or the write failed. So a
 * recorded companion is HELD until a request of the same game names it, and every turn before that tells the browser
 * again. Holding it is memory only, like the relay's jobs: the server stores and logs no companion (SPEC §4.5.4d).
 */
import {
  COMPANION_ENGINE_BY_PLATFORM,
  companionOnPlatform,
  isSameCompanion,
  type CompanionEngine,
  type ProjectCompanion,
} from '~/lib/bridge/companions';
import type { BridgeOperation } from '~/lib/bridge/protocol';
import type { GamePlatformId } from '~/types/game-registry';

/** The game a turn works on. One object for the whole turn, so a companion one call records is used by the next. */
export interface BridgeGame {
  platform: GamePlatformId;
  companion?: ProjectCompanion;
}

/** Whose game it is: the key a held companion is found by. */
export interface GameKey {
  userId: string;
  projectId: string;
}

/** What the browser is told to write into the game's `.btk/project.json`. */
export interface BridgeCompanionEvent {
  type: 'bridge-companion';

  /** The job that recorded it, so a part that is presented again is written once. */
  jobId: string;

  /** The game it belongs to: the browser may have opened another one since. */
  projectId: string;
  companion: ProjectCompanion;
}

/** A companion a finished job reported. */
interface FinishedCompanion {
  jobId: string;
  companion: ProjectCompanion;

  /** The user asked for this project for this game: it replaces the one the game has. */
  replaces: boolean;
}

interface HeldCompanion extends FinishedCompanion {
  expiresAt: number;
}

/** How long a companion waits for its browser. After that, the next job that opens the project records it again. */
export const COMPANION_HOLD_MS = 24 * 60 * 60 * 1000;

const heldCompanions = new Map<string, HeldCompanion>();

const keyText = ({ userId, projectId }: GameKey): string => `${userId}:${projectId}`;

/**
 * The editor whose project an operation makes known, when it is one a game can keep as its companion.
 * @param op - The operation.
 * @returns The engine for create, open, adopt and select; undefined for every other operation.
 */
export function engineMadeKnown(op: BridgeOperation): CompanionEngine | undefined {
  switch (op.kind) {
    case 'unity.project':
      return op.action === 'list' ? undefined : 'unity';
    case 'blender.project':
      return op.action === 'list' ? undefined : 'blender';
    case 'unreal.project':
      return op.action === 'create' || op.action === 'open' || op.action === 'adopt' ? 'unreal' : undefined;
    default:
      return undefined;
  }
}

/**
 * The companion a held one leaves a game with.
 * @param current - The companion the game has, if any.
 * @param held - The one waiting for the browser, if any.
 * @returns The held one when the game has none yet or it was meant to replace it, else the current one.
 */
function companionAfter(
  current: ProjectCompanion | undefined,
  held: FinishedCompanion | undefined,
): ProjectCompanion | undefined {
  return held && (!current || held.replaces) ? held.companion : current;
}

/** The held companion of a game, unless it waited too long. */
function heldFor(key: GameKey): HeldCompanion | undefined {
  const held = heldCompanions.get(keyText(key));

  return held && held.expiresAt > Date.now() ? held : undefined;
}

/**
 * The game of a turn that starts: the companion its browser sent, or one recorded since that the browser does not
 * know yet.
 * @param key - Whose game it is.
 * @param platform - The game's platform.
 * @param sent - The companion the browser sent, already checked. One of another engine is ignored: a ThreeJS game
 *   never works in a Unity project because its file says so.
 * @returns The game, and the event to send when the browser still has to write its companion down.
 */
export function startGameTurn(
  key: GameKey,
  platform: GamePlatformId,
  sent: ProjectCompanion | undefined,
): { game: BridgeGame; unsaved?: BridgeCompanionEvent } {
  const current = companionOnPlatform(sent, platform);
  const held = heldFor(key);
  const companion = companionAfter(current, held);

  if (!held || isSameCompanion(companion, current)) {
    // The browser has it, or has another one a first companion never replaces: nothing is waiting any more.
    heldCompanions.delete(keyText(key));

    return { game: { platform, companion: current } };
  }

  return { game: { platform, companion }, unsaved: companionEvent(key, held) };
}

/**
 * Records the project a finished job made known, when the game should keep it: its first companion, or one the user
 * asked for instead.
 * @param key - Whose game it is.
 * @param game - The turn's game. Its companion changes here, so the rest of the turn works in it.
 * @param finished - The project, and whether it replaces the companion the game has.
 * @returns The event for the browser, or undefined when the game keeps what it has.
 */
export function recordCompanion(
  key: GameKey,
  game: BridgeGame,
  finished: FinishedCompanion,
): BridgeCompanionEvent | undefined {
  const { companion } = finished;

  if (companion.engine !== COMPANION_ENGINE_BY_PLATFORM[game.platform]) {
    return undefined;
  }

  // A job may end after its turn: what a later turn recorded is the game's companion by then.
  const current = companionAfter(game.companion, heldFor(key));

  if (current && (!finished.replaces || isSameCompanion(current, companion))) {
    game.companion = current;

    return undefined;
  }

  game.companion = companion;
  dropExpired();
  heldCompanions.set(keyText(key), { ...finished, expiresAt: Date.now() + COMPANION_HOLD_MS });

  return companionEvent(key, finished);
}

/**
 * Gives a turn the companion a job of an earlier turn recorded while this one was already running.
 * @param key - Whose game it is.
 * @param game - The turn's game.
 * @returns The event for this turn's browser, or undefined when the turn already works in it.
 */
export function catchUpCompanion(key: GameKey, game: BridgeGame): BridgeCompanionEvent | undefined {
  const held = heldFor(key);
  const companion = companionAfter(game.companion, held);

  if (!held || isSameCompanion(companion, game.companion)) {
    return undefined;
  }

  game.companion = companion;

  return companionEvent(key, held);
}

/**
 * The companion one job gave a game, while the browser has not named it yet.
 * @param key - Whose game it is.
 * @param jobId - The job.
 * @returns The companion, or undefined when the job recorded none.
 */
export function companionRecordedBy(key: GameKey, jobId: string): ProjectCompanion | undefined {
  const held = heldFor(key);

  return held?.jobId === jobId ? held.companion : undefined;
}

function companionEvent({ projectId }: GameKey, { jobId, companion }: FinishedCompanion): BridgeCompanionEvent {
  return { type: 'bridge-companion', jobId, projectId, companion };
}

function dropExpired(): void {
  const now = Date.now();

  for (const [key, held] of heldCompanions) {
    if (held.expiresAt <= now) {
      heldCompanions.delete(key);
    }
  }
}

/** Forgets every held companion (tests). */
export function resetHeldCompanionsForTests(): void {
  heldCompanions.clear();
}
