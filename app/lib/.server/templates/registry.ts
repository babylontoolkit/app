/**
 * The game registry store (SPEC §4.4).
 *
 * An interface plus a static implementation, mirroring the prompt and skill stores: in Stage 3 the
 * rows move into a Supabase `game_registry` table and only `getGameRegistry()` changes. The row shape
 * is already the table shape (snake_case), so nothing downstream moves.
 */
import registryData from '~/config/game-registry.json';
import type { ObjectStore } from '~/lib/.server/storage';
import { lastKnownGoodKey } from '~/lib/.server/templates/last-known-good';
import { listSnapshots, readPin } from '~/lib/.server/templates/pin';
import { env } from '~/lib/.server/env';
import {
  DEFAULTABLE_PLATFORMS,
  DEFAULT_GAME_PLATFORM,
  GAME_PLATFORMS,
  parseDefaultPlatform,
} from '~/lib/registry/platforms';
import type { GamePlatform, GamePlatformId, GameRegistryEntry } from '~/types/game-registry';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-registry');

export interface GameRegistryStore {
  list(): Promise<GameRegistryEntry[]>;
  get(id: string): Promise<GameRegistryEntry | null>;
}

/** Reads the versioned JSON in `app/config/` — data, not code (SPEC §4.4: "genres are registry DATA"). */
export class StaticGameRegistry implements GameRegistryStore {
  #entries: GameRegistryEntry[];

  constructor(entries: GameRegistryEntry[] = registryData.entries as GameRegistryEntry[]) {
    this.#entries = entries;
  }

  async list(): Promise<GameRegistryEntry[]> {
    return this.#entries.filter((entry) => entry.is_active);
  }

  async get(id: string): Promise<GameRegistryEntry | null> {
    return this.#entries.find((entry) => entry.id === id && entry.is_active) ?? null;
  }
}

let store: GameRegistryStore = new StaticGameRegistry();

export function getGameRegistry(): GameRegistryStore {
  return store;
}

/** Test seam / Stage 3 swap point. */
export function setGameRegistry(next: GameRegistryStore) {
  store = next;
}

/** The last refused `DEFAULT_GAME_PLATFORM` value, so a typo is logged once rather than on every request. */
let lastRefusedDefault: string | null = null;

/**
 * The platform a new project gets when the user picks none: the `DEFAULT_GAME_PLATFORM` env property
 * (`BabylonJS` or `ThreeJS`), or the built-in default when it is unset or names anything else.
 * @param context - The Remix load context the env is read from.
 * @returns The default platform id.
 */
export function configuredDefaultPlatform(context: unknown): GamePlatformId {
  const configured = env(context, 'DEFAULT_GAME_PLATFORM');

  if (!configured) {
    return DEFAULT_GAME_PLATFORM;
  }

  const platform = parseDefaultPlatform(configured);

  if (!platform && configured !== lastRefusedDefault) {
    lastRefusedDefault = configured;
    logger.warn(
      `DEFAULT_GAME_PLATFORM="${configured}" is not one of ${DEFAULTABLE_PLATFORMS.join(', ')}; ` +
        `new projects use ${DEFAULT_GAME_PLATFORM}.`,
    );
  }

  return platform ?? DEFAULT_GAME_PLATFORM;
}

/** A platform row as `/api/registry` serves it: the table's fields plus whether a project can be made on it now. */
export interface PlatformAvailability extends GamePlatform {
  /** True when its starter can be served: a pinned or last-known-good snapshot is stored (or it is ThreeJS or BabylonJS). */
  available: boolean;
}

/** Where last-known-good snapshots are stored — listed once, so availability costs one listing, not one read per repo. */
const LAST_KNOWN_GOOD_PREFIX = 'templates/last-known-good/';

/**
 * The platforms a project can always be created on, stored starter or not — BabylonJS (the new-project
 * default) and ThreeJS — each served by a live GitHub fetch when no snapshot is stored. Named here rather than
 * derived from the default, so moving the default never turns the other one into "Coming soon".
 */
const ALWAYS_AVAILABLE_PLATFORMS: readonly GamePlatformId[] = ['babylonjs', 'threejs'];

/**
 * Whether a starter repo has bytes in storage creation could mount: a pin whose snapshot still exists,
 * or a last-known-good snapshot. Listings only — no snapshot (several MB) is read to answer it.
 * @param store - The object store the template route reads.
 * @param repo - The starter's `owner/repo`.
 * @param lastKnownGoodKeys - Every stored last-known-good key, listed once by the caller.
 * @returns True when a snapshot of the repo is stored.
 */
async function hasStoredStarter(store: ObjectStore, repo: string, lastKnownGoodKeys: Set<string>): Promise<boolean> {
  if (lastKnownGoodKeys.has(lastKnownGoodKey(repo))) {
    return true;
  }

  const pin = await readPin(store, repo);

  if (!pin) {
    return false;
  }

  const snapshots = await listSnapshots(store, repo);

  return snapshots.some((snapshot) => snapshot.sha === pin.sha);
}

/**
 * Every game platform with its availability, for the platform pill's "Coming soon" (SPEC §4.4).
 *
 * ThreeJS and BabylonJS are always available: BabylonJS is the new-project default, so the pill can never
 * open on a platform marked "Coming soon", and both starters fall through to a live GitHub fetch when no
 * snapshot is stored (BabylonJS exactly as it always has). Unity Engine and Unreal Engine count only once a snapshot of their starter is stored (pinned by an admin, by
 * `scripts/load-starter-snapshot.ts`, or by a first successful fetch) — offering a platform whose
 * starter cannot be served would turn the pill into a creation that fails at its first step.
 * A storage error reads as unavailable for that platform, never as a failed request.
 * @param store - The object store the template route reads.
 * @returns The platform rows, in table order, each with `available`.
 */
export async function listPlatformAvailability(store: ObjectStore): Promise<PlatformAvailability[]> {
  const lastKnownGood = await store.list(LAST_KNOWN_GOOD_PREFIX).catch(() => []);
  const lastKnownGoodKeys = new Set(lastKnownGood.map((object) => object.key));

  return Promise.all(
    GAME_PLATFORMS.map(async (platform) => {
      const available =
        ALWAYS_AVAILABLE_PLATFORMS.includes(platform.id) ||
        (await hasStoredStarter(store, platform.starter_repo, lastKnownGoodKeys).catch(() => false));

      return { ...platform, available };
    }),
  );
}
