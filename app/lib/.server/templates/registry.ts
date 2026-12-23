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
  /** True when its starter can be served: a pinned or last-known-good snapshot is stored. */
  available: boolean;
}

/** Where last-known-good snapshots are stored — listed once, so availability costs one listing, not one read per repo. */
const LAST_KNOWN_GOOD_PREFIX = 'templates/last-known-good/';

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
 * Whether one starter is stored, for a caller that needs a single answer (the creation route).
 * @param store - The object store the template route reads.
 * @param repo - The starter's `owner/repo`.
 * @returns True when a project can be created from it now.
 */
export async function isStarterStored(store: ObjectStore, repo: string): Promise<boolean> {
  const lastKnownGood = await store.list(LAST_KNOWN_GOOD_PREFIX);

  return hasStoredStarter(store, repo, new Set(lastKnownGood.map((object) => object.key)));
}

/**
 * Every game platform with its availability, for the platform pill's "Coming soon" (SPEC §4.4).
 *
 * One rule for all of them, the default included (owner, 2026-12-22): a platform is available once its starter
 * is stored, by an admin's Promote or by `pnpm templates:load`. None downloads its starter by itself.
 * A storage error reads as unavailable for that platform, never as a failed request.
 * @param store - The object store the template route reads.
 * @returns The platform rows, in table order, each with `available`.
 */
export async function listPlatformAvailability(store: ObjectStore): Promise<PlatformAvailability[]> {
  const lastKnownGood = await store.list(LAST_KNOWN_GOOD_PREFIX).catch(() => []);
  const lastKnownGoodKeys = new Set(lastKnownGood.map((object) => object.key));

  return Promise.all(
    GAME_PLATFORMS.map(async (platform) => {
      const available = await hasStoredStarter(store, platform.starter_repo, lastKnownGoodKeys).catch(() => false);

      return { ...platform, available };
    }),
  );
}
