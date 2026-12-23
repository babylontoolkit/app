/**
 * The game platform the next project is created on (SPEC §4.4, `game-platform-pill` T4) — the landing
 * composer's platform pill.
 *
 * Four platforms share one React app shell and differ only in their viewer: BabylonJS (the default for a
 * new project), ThreeJS, Unreal Engine and Unity Engine. The choice is EXPLICIT user input — the App
 * Builder never infers a platform from the words of a prompt (§4.4a) — so it lives here, in one store, and
 * every entry path (typed prompt, card, guided tour, vague offer) reads it when it creates the project.
 *
 * ## It is PERSISTED per browser, like the effort level
 *
 * The shape copies `effort.ts`: one `localStorage` key, a validated read, a setter that writes through.
 * Two rules keep a stored value from creating something the user cannot get:
 *
 *  - **Unknown, corrupt or hand-edited → BabylonJS** (the default), with one `toast.info` so the change is
 *    not silent.
 *  - **A stored platform whose starter is not served → BabylonJS**, decided once `/api/registry` has
 *    reported availability (`reconcileGamePlatformAvailability`). Until it answers every platform reads
 *    as available, so a remembered choice never flickers to "Coming soon" on load.
 *
 * Either fallback clears the stored value, so the notice is shown once and the browser follows the default.
 *
 * ## The default comes from the server
 *
 * "The default" above is BabylonJS unless the server's `DEFAULT_GAME_PLATFORM` env property says ThreeJS.
 * `/api/registry` carries it and `applyServerDefaultPlatform` applies it — only while the user has picked
 * nothing: a pick, stored or made on this page, always wins.
 *
 * ## Why a platform can be blocked
 *
 * `gamePlatformBlock` gives each platform its own reason (validate-desktop-client-bridge T5): **Coming soon**
 * when its starter is not served, else the Desktop Client Bridge requirement (`platformRequirement`) for the
 * platforms whose game is a build of a companion project. A remembered choice that the bridge blocks is KEPT
 * (a helper that is briefly offline must not erase the user's pick); creation refuses it instead.
 */
import { atom } from 'nanostores';
import { toast } from 'react-toastify';
import { DEFAULT_GAME_PLATFORM, isGamePlatformId, parseDefaultPlatform } from '~/lib/registry/platforms';
import { bridgeReadinessStore, platformRequirement, type BridgeReadiness } from '~/lib/stores/bridge-readiness';
import type { GamePlatformId } from '~/types/game-registry';

/** The `localStorage` key for the persisted choice. */
export const GAME_PLATFORM_STORAGE_KEY = 'bt_game_platform';

/** The one-line reason a Coming soon platform cannot be picked. */
export const COMING_SOON_REASON = "Its starter isn't loaded yet.";

/**
 * Why a platform cannot be picked: its starter is not served yet (`coming-soon`), the Desktop Client Bridge
 * is off, unpaired or offline (`bridge`), or the bridge is online but its engine is missing (`engine`).
 */
export interface GamePlatformBlock {
  kind: 'coming-soon' | 'bridge' | 'engine';
  reason: string;
}

/** One platform's servability, as `/api/registry` reports it. */
export interface GamePlatformAvailability {
  /** The platform id (anything else in the row is ignored). */
  id: string;

  /** False when the platform's starter is not stored, so creating on it would fail at its first step. */
  available: boolean;
}

/** Which platforms can be created on, by id. An id that is absent counts as available. */
export type GamePlatformAvailabilityMap = Partial<Record<GamePlatformId, boolean>>;

/**
 * The browser's `localStorage`, or null when there is none (the server render) or it is blocked.
 * @returns The storage, or null.
 */
function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // Storage disabled by policy, or a sandboxed frame: no persistence, never a crash.
    return null;
  }
}

/**
 * The raw stored value, unquoted. A JSON-quoted value is accepted too (the `readStoredEffort` rule):
 * refusing a value the user plainly meant would be a silent revert.
 * @param storage - Where to read from.
 * @returns The stored text, or null when nothing is stored or storage cannot be read.
 */
function readRawStoredValue(storage: Storage | null): string | null {
  let stored: string | null = null;

  try {
    stored = storage?.getItem(GAME_PLATFORM_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }

  if (stored === null || !stored.startsWith('"')) {
    return stored;
  }

  try {
    const parsed: unknown = JSON.parse(stored);

    return typeof parsed === 'string' ? parsed : '';
  } catch {
    return '';
  }
}

/**
 * Persists a choice. A quota or policy failure keeps the choice for this page; it just will not
 * survive a reload.
 * @param platformId - The platform to remember.
 * @param storage - Where to write.
 */
function writeStoredGamePlatform(platformId: GamePlatformId, storage: Storage | null = browserStorage()): void {
  try {
    storage?.setItem(GAME_PLATFORM_STORAGE_KEY, platformId);
  } catch {
    // Quota or policy: the choice still applies for this page.
  }
}

/** What an unset choice means: the built-in default until `/api/registry` names the server's. */
let defaultPlatform: GamePlatformId = DEFAULT_GAME_PLATFORM;

/**
 * Whether the store holds the user's own pick rather than the default. Kept beside storage because storage
 * can be blocked, and a pick made on this page must still outrank the server's default.
 */
let isUserChoice = false;

/**
 * The persisted choice, validated against the four platform ids. Pure — no notice, no write; see
 * `loadGamePlatformChoice` for the load that also repairs a bad value.
 * @param storage - Where to read from; the browser's `localStorage` by default.
 * @returns The stored platform, or the default when nothing valid is stored.
 */
export function readStoredGamePlatform(storage: Storage | null = browserStorage()): GamePlatformId {
  const stored = readRawStoredValue(storage);

  return isGamePlatformId(stored) ? stored : defaultPlatform;
}

/** What the user picked (persisted). Every entry path reads it once, when it creates the project. */
export const chosenGamePlatformStore = atom<GamePlatformId>(DEFAULT_GAME_PLATFORM);

/** Which platforms `/api/registry` says can be served. Empty until it answers (everything available). */
export const gamePlatformAvailabilityStore = atom<GamePlatformAvailabilityMap>({});

/** Whether the platform picker is open — the composer's pill toggles it. */
export const gamePlatformPanelOpen = atom<boolean>(false);

/**
 * Whether a platform can be created on right now.
 * @param platformId - The platform.
 * @param availability - What `/api/registry` reported; defaults to the live store.
 * @returns False only when the registry said its starter is not served.
 */
export function isGamePlatformAvailable(
  platformId: GamePlatformId,
  availability: GamePlatformAvailabilityMap = gamePlatformAvailabilityStore.get(),
): boolean {
  return availability[platformId] !== false;
}

/**
 * Why a platform cannot be created on right now, or null when it can. Coming soon wins over the bridge: a
 * platform with no starter is not something setting up the bridge would fix.
 * @param platformId - The platform.
 * @param availability - What `/api/registry` reported; defaults to the live store.
 * @param readiness - The bridge readiness; defaults to the live store (null while unknown never blocks).
 * @returns The block with its reason, or null.
 */
export function gamePlatformBlock(
  platformId: GamePlatformId,
  availability: GamePlatformAvailabilityMap = gamePlatformAvailabilityStore.get(),
  readiness: BridgeReadiness | null = bridgeReadinessStore.get(),
): GamePlatformBlock | null {
  if (!isGamePlatformAvailable(platformId, availability)) {
    return { kind: 'coming-soon', reason: COMING_SOON_REASON };
  }

  const bridgeReason = platformRequirement(platformId, readiness);

  if (!bridgeReason) {
    return null;
  }

  return { kind: readiness?.online ? 'engine' : 'bridge', reason: bridgeReason };
}

/**
 * Puts the store back on the default: the user has no pick of their own.
 */
function resetToDefaultPlatform(): void {
  isUserChoice = false;
  chosenGamePlatformStore.set(defaultPlatform);
}

/**
 * Drops a choice that cannot be used and tells the user once why the pill changed under them. The stored value
 * is removed, not overwritten with the default: the notice is not repeated on the next visit, and the browser
 * keeps following the server's default instead of being pinned to today's.
 * @param storage - Where the choice is stored.
 */
function fallBackToDefault(storage: Storage | null): void {
  resetToDefaultPlatform();

  try {
    storage?.removeItem(GAME_PLATFORM_STORAGE_KEY);
  } catch {
    // Storage blocked: the default still applies for this page.
  }

  toast.info("Your saved game platform isn't available, so new projects will use the default platform.");
}

/**
 * Applies the default platform the server sent (its `DEFAULT_GAME_PLATFORM`). It moves the pill only while the
 * user has picked nothing. An absent or unknown value — an older server — changes nothing.
 * @param serverDefault - The registry response's `defaultPlatform`, untrusted.
 */
export function applyServerDefaultPlatform(serverDefault: unknown): void {
  const platform = parseDefaultPlatform(serverDefault);

  if (!platform) {
    return;
  }

  defaultPlatform = platform;

  if (!isUserChoice) {
    chosenGamePlatformStore.set(platform);
  }
}

/**
 * Loads the persisted choice into the store. A stored value that names no platform falls back to the
 * default with one notice; an absent value — a fresh browser — is simply the default. Runs once at module load in the
 * browser; exported so a test can replay a reload.
 * @param storage - Where to read from; the browser's `localStorage` by default.
 * @returns The platform the store now holds.
 */
export function loadGamePlatformChoice(storage: Storage | null = browserStorage()): GamePlatformId {
  const stored = readRawStoredValue(storage);

  if (stored === null) {
    resetToDefaultPlatform();
  } else if (isGamePlatformId(stored)) {
    isUserChoice = true;
    chosenGamePlatformStore.set(stored);
  } else {
    fallBackToDefault(storage);
  }

  return chosenGamePlatformStore.get();
}

/**
 * Chooses the platform the next project is created on. Refuses an unknown id, a platform marked Coming
 * soon and one the bridge cannot serve yet, so a stale click can never select something creation would refuse.
 * @param platformId - The platform the user picked.
 * @returns True when the choice was applied.
 */
export function setGamePlatform(platformId: string): boolean {
  if (!isGamePlatformId(platformId) || gamePlatformBlock(platformId) !== null) {
    return false;
  }

  isUserChoice = true;
  chosenGamePlatformStore.set(platformId);
  writeStoredGamePlatform(platformId);

  return true;
}

/**
 * Records what `/api/registry` reported about each platform, and moves a remembered choice whose
 * starter is no longer served back to the default (with one notice). A response with no platform list —
 * an older server, a failed fetch — changes nothing.
 * @param platforms - The registry's platform rows, each with `available`.
 * @param storage - Where a reset is written; the browser's `localStorage` by default.
 */
export function reconcileGamePlatformAvailability(
  platforms: readonly GamePlatformAvailability[] | undefined,
  storage: Storage | null = browserStorage(),
): void {
  if (!platforms || platforms.length === 0) {
    return;
  }

  const availability: GamePlatformAvailabilityMap = {};

  for (const platform of platforms) {
    if (isGamePlatformId(platform.id)) {
      availability[platform.id] = platform.available !== false;
    }
  }

  gamePlatformAvailabilityStore.set(availability);

  const chosen = chosenGamePlatformStore.get();

  // The default can be unloaded too. There is nothing to fall back to then: the pill shows it as blocked.
  if (chosen !== defaultPlatform && !isGamePlatformAvailable(chosen, availability)) {
    fallBackToDefault(storage);
  }
}

if (typeof window !== 'undefined') {
  loadGamePlatformChoice();
}
