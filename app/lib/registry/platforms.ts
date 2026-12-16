/**
 * The game platform table (SPEC §4.4) — which starter a project is cloned from, and the folder
 * layout creation, template validation and the agent rely on for it.
 *
 * Five platforms share ONE React app shell (home page, chrome, splash, preloader, overlay, routing,
 * message contract); only the viewer folder differs: a canvas for BabylonJS, ThreeJS and Phaser, an iframe
 * plus postMessage for Generic Engine (any HTML game), Unreal Engine and Unity Engine. The rows live in `game-registry.json` beside the genre
 * entries — data, not code — and these helpers are pure, so the client, the server routes and the
 * local snapshot loader all read the same answer.
 */
import registryData from '~/config/game-registry.json';
import type { GamePlatform, GamePlatformId, GameRegistryEntry } from '~/types/game-registry';
import { REGISTRY_ENTRIES } from './entries';

/**
 * The built-in default: the platform a NEW project gets when the user picks nothing and the server's
 * `DEFAULT_GAME_PLATFORM` env property does not name another (`parseDefaultPlatform`).
 * Never used to read stored data: an absent or unknown platform on a row, entry or import is
 * `LEGACY_GAME_PLATFORM`, a separate constant even though both are BabylonJS today, so moving this one never
 * re-types old data.
 */
export const DEFAULT_GAME_PLATFORM: GamePlatformId = 'babylonjs';

/**
 * What an absent or unknown platform means on anything that already exists — a project row, a registry
 * entry, an import with no framework folder, a request from a caller written before platforms existed.
 * Every one of those was built on BabylonJS, so it keeps reading as BabylonJS whatever the new-project
 * default is.
 */
export const LEGACY_GAME_PLATFORM: GamePlatformId = 'babylonjs';

/**
 * The platforms `DEFAULT_GAME_PLATFORM` may name: the two that can always be created on. Unity Engine and Unreal
 * Engine need the Desktop Client Bridge, so as a default they would refuse most new users' first project.
 */
export const DEFAULTABLE_PLATFORMS: readonly GamePlatformId[] = ['babylonjs', 'threejs'];

/**
 * Every game platform, in the order the picker lists them: Phaser, ThreeJS, BabylonJS, Unity Engine, Unreal Engine,
 * Generic Engine (owner, 2026-12-15). Display order only — BabylonJS is the default.
 */
export const GAME_PLATFORMS: GamePlatform[] = registryData.platforms as GamePlatform[];

/** The platforms whose game plays in the viewer's iframe and talks over postMessage, rather than on a page canvas. */
export type FramePlatformId = Extract<GamePlatformId, 'generic' | 'unreal' | 'unity'>;

/** Every frame platform: Generic Engine (any HTML game page), Unreal Engine and Unity Engine. */
export const FRAME_PLATFORMS: readonly FramePlatformId[] = ['generic', 'unreal', 'unity'];

/**
 * Whether a platform's game plays in the viewer's iframe — where `/play` needs no game mode and the check judges the
 * frame and its message bridge, never a canvas scene.
 * @param platformId - A platform id.
 * @returns True for Generic Engine, Unreal Engine and Unity Engine.
 */
export function isFramePlatform(platformId: GamePlatformId): platformId is FramePlatformId {
  return (FRAME_PLATFORMS as readonly GamePlatformId[]).includes(platformId);
}

/**
 * Whether a value is one of the platform ids — the guard for anything arriving over the wire
 * (a request body, a stored choice, a project row).
 * @param value - Any value.
 * @returns True when `value` names a platform in the table.
 */
export function isGamePlatformId(value: unknown): value is GamePlatformId {
  return typeof value === 'string' && GAME_PLATFORMS.some((platform) => platform.id === value);
}

/**
 * Reads a configured default platform, ignoring case and surrounding spaces (`BabylonJS`, `threejs`).
 * @param value - The env property's text, or the default a server sent.
 * @returns The platform id, or null when the value names no platform that can be the default.
 */
export function parseDefaultPlatform(value: unknown): GamePlatformId | null {
  if (typeof value !== 'string') {
    return null;
  }

  const wanted = value.trim().toLowerCase();

  return DEFAULTABLE_PLATFORMS.find((platformId) => platformId === wanted) ?? null;
}

/**
 * The platform row for an id.
 * @param id - A platform id, or anything that may not be one.
 * @returns The row, or null when the id names no platform.
 */
export function findPlatform(id: string | null | undefined): GamePlatform | null {
  if (!id) {
    return null;
  }

  return GAME_PLATFORMS.find((platform) => platform.id === id) ?? null;
}

/**
 * The platform row for an id, falling back to BabylonJS for an absent or unknown id — the reading
 * every legacy project and registry row gets.
 * @param id - A platform id, or null / undefined.
 * @returns Always a platform row.
 */
export function platformOrDefault(id: string | null | undefined): GamePlatform {
  return findPlatform(id) ?? (findPlatform(LEGACY_GAME_PLATFORM) as GamePlatform);
}

/**
 * The platform whose starter lives in a GitHub repo — how the template routes refuse a repo that is
 * not one of the platform starters, and validate a snapshot by its own framework folder.
 * @param repo - `owner/repo`, compared case-insensitively (GitHub names are).
 * @returns The row, or null when no platform starts from that repo.
 */
export function findPlatformByRepo(repo: string | null | undefined): GamePlatform | null {
  if (!repo) {
    return null;
  }

  const wanted = repo.trim().toLowerCase();

  return GAME_PLATFORMS.find((platform) => platform.starter_repo.toLowerCase() === wanted) ?? null;
}

/**
 * The platform a registry entry belongs to. An entry without one is a BabylonJS entry.
 * @param entry - A registry row (only its `platform` is read).
 * @returns The entry's platform id.
 */
export function platformOfEntry(entry: Pick<GameRegistryEntry, 'platform'>): GamePlatformId {
  return isGamePlatformId(entry.platform) ? entry.platform : LEGACY_GAME_PLATFORM;
}

/**
 * The entries of one platform, in registry order.
 * @param entries - The registry rows to filter.
 * @param platformId - The platform to keep.
 * @returns The rows whose platform is `platformId`.
 */
export function entriesForPlatform<T extends Pick<GameRegistryEntry, 'platform'>>(
  entries: T[],
  platformId: GamePlatformId,
): T[] {
  return entries.filter((entry) => platformOfEntry(entry) === platformId);
}

/**
 * A platform's fallback row (its Blank Canvas) — what a typed prompt or a "Blank scene" choice seeds
 * from on that platform. Exactly one active entry per platform carries `is_fallback`.
 * @param platformId - The platform.
 * @param entries - The registry rows to search; defaults to the bundled registry.
 * @returns The fallback row, or null when the platform has none (a data defect the registry spec pins).
 */
export function fallbackEntryFor(
  platformId: GamePlatformId,
  entries: GameRegistryEntry[] = REGISTRY_ENTRIES,
): GameRegistryEntry | null {
  return entriesForPlatform(entries, platformId).find((entry) => entry.is_fallback && entry.is_active) ?? null;
}

/**
 * Whether a file path lies inside a folder, wherever the path is rooted (`src/three/x.ts`,
 * `./src/three/x.ts`, `/home/project/src/three/x.ts`).
 * @param path - A file path.
 * @param folder - A project-relative folder such as `src/three`.
 * @returns True when the path is inside the folder.
 */
function isInsideFolder(path: string, folder: string): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');

  return normalized.startsWith(`${folder}/`) || normalized.includes(`/${folder}/`);
}

/**
 * The platform a set of project files was built on, read from which viewer folder it carries — the
 * import path's answer, since an imported repo has no row to say so. Never a guess from file text.
 *
 * A project that carries `src/babylon` is BabylonJS even if another folder is also present, because
 * that is the platform the App Builder has always treated it as; a project with no framework folder
 * at all is BabylonJS too.
 * @param paths - The project's file paths.
 * @returns The detected platform id.
 */
export function detectPlatformFromFiles(paths: readonly string[]): GamePlatformId {
  const legacyPlatform = platformOrDefault(LEGACY_GAME_PLATFORM);

  if (paths.some((path) => isInsideFolder(path, legacyPlatform.framework_dir))) {
    return legacyPlatform.id;
  }

  const detected = GAME_PLATFORMS.find((platform) =>
    paths.some((path) => isInsideFolder(path, platform.framework_dir)),
  );

  return detected?.id ?? LEGACY_GAME_PLATFORM;
}
