/**
 * The browser's half of a game's companion project (SPEC §4.17): the game's own `.btk/project.json` remembers it, every
 * agent request carries it, and a bridge job that recorded one sends it back to be written down.
 *
 * ⚠️ THE REPLAY RULE: `useChat` presents its whole data array again on every stream chunk, so a part is written once,
 * keyed by its turn and its job. The server sends the same job's companion again on a later turn while this browser has
 * not named it in a request, which is how one that could not be written is tried again.
 */
import { companionNameFor, companionOnPlatform, type ProjectCompanion } from '~/lib/bridge/companions';
import { parseProjectCompanion } from '~/lib/bridge/validate';
import { projectFacts, saveProjectFacts } from '~/lib/local-project';
import type { LocalProjectData } from '~/lib/local-project/project-format';
import { LEGACY_GAME_PLATFORM } from '~/lib/registry/platforms';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('GameCompanion');

/** What an agent request says about the game's companion. */
export interface CompanionTurnBody {
  companion?: ProjectCompanion;

  /** The name to create a companion under, made from the game's name. */
  companionName?: string;
}

/**
 * What the next request says about the game's companion, read when it is sent.
 * @param projectId - The project the request is for.
 * @returns The companion and the suggested name; empty while the project's folder is not open.
 */
export function companionTurnBody(projectId: string | undefined): CompanionTurnBody {
  const facts = projectFacts?.get?.();

  if (!facts || facts.projectId !== projectId) {
    return {};
  }

  return { companion: facts.companion, companionName: companionNameFor(facts.name) };
}

/**
 * The companion the app shows for a game: the one the server works in. A file edited by hand may name a project of
 * another editor, which counts as none.
 * @param facts - What the game's folder says about it, when one is open.
 * @returns The companion, or undefined when the game has none.
 */
export function companionOfGame(facts: LocalProjectData | undefined): ProjectCompanion | undefined {
  return facts && companionOnPlatform(facts.companion, facts.platform ?? LEGACY_GAME_PLATFORM);
}

/** The parts already handled, as `<generation>:<job>`. */
const handledParts = new Set<string>();

/**
 * Writes the companion a bridge job recorded into its game's folder. Safe to call with every part on every scan.
 * @param part - One chat data part; anything that is not a `bridge-companion` is ignored.
 */
export function recordCompanionFromPart(part: unknown): void {
  const { type, generationId, jobId, projectId, companion } = (part ?? {}) as Record<string, unknown>;

  if (type !== 'bridge-companion' || typeof projectId !== 'string') {
    return;
  }

  const recorded = parseProjectCompanion(companion);
  const partKey = `${String(generationId)}:${String(jobId)}`;

  if (!recorded || handledParts.has(partKey)) {
    return;
  }

  handledParts.add(partKey);

  // The game the job was for, which may not be the one that is open now.
  saveProjectFacts(projectId, { companion: recorded }).catch((error: unknown) => {
    logger.warn("Could not write the game's companion project to its folder; the next turn sends it again", error);
  });
}

/** Forgets the parts already handled (tests). */
export function resetCompanionPartsForTests(): void {
  handledParts.clear();
}
