/**
 * What the Desktop Client Bridge dialog says about projects: the open game's companion, Unity projects whose Toolkit is
 * too old, and where new projects go. Pure — the dialog only draws it.
 */
import {
  COMPANION_ENGINE_BY_PLATFORM,
  companionOnPlatform,
  ENGINE_LABELS,
  knownProjects,
  projectOfEngine,
  projectReference,
  projectsOfCompanion,
  type ProjectCompanion,
} from '~/lib/bridge/companions';
import { BRIDGE_TOOLKIT_MIN_VERSION, type BridgeHello } from '~/lib/bridge/protocol';
import type { GamePlatformId } from '~/types/game-registry';

/** Which projects the AI can reach: all of them, so the dialog lists none. */
export const ANY_PROJECT_SENTENCE =
  'The AI can work in any Blender, Unity or Unreal project on this computer. Tell it the name or the folder in the chat.';

/**
 * Compares two dotted versions by major, minor and patch; anything unparseable compares as 0.
 * @param version - The version to judge.
 * @param minimum - The version it must reach.
 * @returns True when `version` is older than `minimum`.
 */
export function isVersionBelow(version: string, minimum: string): boolean {
  const versionParts = versionNumbers(version);
  const minimumParts = versionNumbers(minimum);
  const firstDifference = versionParts.findIndex((part, index) => part !== minimumParts[index]);

  return firstDifference !== -1 && versionParts[firstDifference] < minimumParts[firstDifference];
}

/**
 * The major, minor and patch numbers of a version.
 * @param version - A dotted version, with or without a pre-release part.
 * @returns Exactly three numbers.
 */
function versionNumbers(version: string): number[] {
  const parts = version.split(/[.+-]/);

  return [0, 1, 2].map((index) => Number.parseInt(parts[index] ?? '', 10) || 0);
}

/** What the dialog says about a game whose platform has no companion project (Phaser, Generic Engine). */
export const NO_COMPANION_PLATFORM_SENTENCE = 'None — this game is built in code, with no editor project.';

/** What the dialog says about the open game's companion project. */
export interface GameCompanionLine {
  text: string;

  /** Said when the connected computer does not have the project, or has several of that name. */
  warning?: string;
}

/**
 * The open game's companion project, in words.
 * @param companion - The companion the game's file names, if any. One of another editor counts as none, as on the
 *   server.
 * @param platform - The game's platform: it decides which editor the companion belongs to.
 * @param hello - The online helper's latest hello.
 * @returns The line the dialog shows.
 */
export function describeGameCompanion(
  companion: ProjectCompanion | undefined,
  platform: GamePlatformId,
  hello: BridgeHello | undefined,
): GameCompanionLine {
  const platformEngine = COMPANION_ENGINE_BY_PLATFORM[platform];

  if (!platformEngine) {
    return { text: NO_COMPANION_PLATFORM_SENTENCE };
  }

  const own = companionOnPlatform(companion, platform);

  if (!own) {
    return {
      text: `No project yet — the AI creates ${projectOfEngine(platformEngine)} when the game first needs one.`,
    };
  }

  const text = `${own.project} (${ENGINE_LABELS[own.engine]})`;
  const matches = projectsOfCompanion(own, knownProjects(hello, own.engine));

  if (matches.length === 1) {
    return { text };
  }

  return {
    text,
    warning:
      matches.length === 0
        ? "This computer doesn't have it, or it was moved. Tell the AI where it is, or ask for a new one."
        : 'Several projects here have that name. Tell the AI which one belongs to this game.',
  };
}

/**
 * The warning about Unity projects whose Babylon Toolkit is too old to export.
 * @param hello - The online helper's latest hello.
 * @returns One sentence naming the projects, or null when every known version is new enough.
 */
export function oldToolkitWarning(hello: BridgeHello | undefined): string | null {
  const oldProjects = knownProjects(hello, 'unity')
    .filter(({ toolkitVersion }) => toolkitVersion && isVersionBelow(toolkitVersion, BRIDGE_TOOLKIT_MIN_VERSION))
    .map((project) => `${projectReference(project)} (${project.toolkitVersion})`);

  if (oldProjects.length === 0) {
    return null;
  }

  return `Babylon Toolkit is older than ${BRIDGE_TOOLKIT_MIN_VERSION} in ${oldProjects.join(', ')} — export commands will be refused there until you update it.`;
}

/**
 * Where new companion projects go, in one line.
 * @param unityFolder - The folder new Unity projects go to on the connected computer, when the helper says.
 * @returns The sentence the dialog shows.
 */
export function newProjectsSentence(unityFolder?: string): string {
  const unityPlace = unityFolder ? `the "${unityFolder}" folder` : "Unity Hub's projects folder";

  return `New projects go where each editor keeps them: Unity in ${unityPlace}, Unreal and Blender in "Unreal Projects" and "Blender Projects" in Documents. To use another place, name it in the chat.`;
}
