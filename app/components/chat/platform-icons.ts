/**
 * The icon each game platform shows on the platform card and the platform pill.
 *
 * UnoCSS generates an icon's CSS only from class names it can read in source, so the names live here
 * as literals and never in `game-registry.json`. A platform with no entry still works: it shows the
 * generic game controller.
 */
import type { GamePlatformId } from '~/types/game-registry';

/** The Phosphor icon class of each platform. */
const PLATFORM_ICONS: Partial<Record<GamePlatformId, string>> = {
  threejs: 'i-ph:triangle',
  babylonjs: 'i-ph:hexagon',
  phaser: 'i-ph:planet',
  unity: 'i-ph:cube',
  unreal: 'i-ph:aperture',
  generic: 'i-ph:browser',
};

/** The icon of a platform the table does not name. */
const FALLBACK_PLATFORM_ICON = 'i-ph:game-controller';

/**
 * The icon class for a platform.
 * @param platformId - The platform's id.
 * @returns A Phosphor icon class, the game controller when the platform has none of its own.
 */
export function platformIcon(platformId: string): string {
  return PLATFORM_ICONS[platformId as GamePlatformId] ?? FALLBACK_PLATFORM_ICON;
}
