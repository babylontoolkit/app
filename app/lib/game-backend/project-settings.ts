/**
 * A project's public Game Backend settings and the shapes the backend routes answer with
 * (supabase-game-backend D38, D56, T5).
 *
 * The settings live in the project's committed file `src/config/game-backend.json`, written by the panel; they
 * are never a secret (a project ref, an address, a publishable key). `.env` is never used, because it never
 * reaches a git save. Isomorphic: no server import, so the routes, the panel and the agent note share it.
 */

import { readSimpleBoardsField } from './simple-boards';

/** The services a Game Backend offers, in the order Overview names the next step. */
export type BackendServiceName = 'signIn' | 'access' | 'profiles' | 'saves' | 'leaderboards' | 'shop' | 'multiplayer';

/** Every service, in the order of `nextStep` (signIn first, multiplayer last). */
export const BACKEND_SERVICE_NAMES: readonly BackendServiceName[] = [
  'signIn',
  'access',
  'profiles',
  'saves',
  'leaderboards',
  'shop',
  'multiplayer',
];

/** A section of the Game Backend panel (D61); `sections.ts` lists them with their labels and icons. */
export type BackendSectionId =
  | 'overview'
  | 'supabase'
  | 'sign-in'
  | 'who-can-play'
  | 'players'
  | 'leaderboards'
  | 'shop'
  | 'game-server'
  | 'use-in-game';

/** What the Discord Game Client needs to reach CODEWRX Player Services. Public. */
export interface PlayerServicesSettings {
  /** The game's platform-wide key, e.g. `cwx-0a1b2c3d4e5f6g7h8i9j`. */
  gameKey: string;

  /** The App Builder origin that serves Player Services, e.g. `https://codewrx.ai`. */
  url: string;
}

/** The first kit version whose Game Backend accepts a sign-in statement signed by CODEWRX (`POST /sign-in/codewrx`). */
export const KIT_VERSION_WITH_CODEWRX_SIGN_IN = 9;

/** A game key as the settings file may carry it: `cwx-` and 20 lowercase letters or digits. */
const SETTINGS_GAME_KEY_PATTERN = /^cwx-[a-z0-9]{20}$/;

/**
 * The project's committed public settings, `src/config/game-backend.json` (D38). Never a secret.
 *
 * `enabled` comes first: the one switch for every CODEWRX game service (game-services-gate D1). Then two parts. The
 * developer's own Game Backend (`gameId` to `kitVersion`), `null` until one is set up. And what every game has
 * without a backend: CODEWRX sign-in (`playerServices`, stamped by the App Builder) and up to five simple
 * leaderboards (`defaultLeaderboards`, written by the developer or the agent).
 */
export interface ProjectBackendSettings {
  /**
   * Whether CODEWRX game services serve this project. Only `true` turns them on (owner, 2026-12-21): with anything
   * else, a missing field included, the App Builder stamps no key, syncs no boards and opens no Game Services panel,
   * and the developer builds their own services.
   */
  enabled: boolean;
  version: 1;
  gameId: string | null;
  supabaseRef: string | null;
  supabaseUrl: string | null;
  publishableKey: string | null;
  gameServerUrl: string | null;

  /** Services that were Ready when the file was written. */
  services: BackendServiceName[];
  kitVersion: number | null;

  /** Where the game reaches CODEWRX Player Services, or `null` until the App Builder stamps the file. */
  playerServices: PlayerServicesSettings | null;

  /**
   * The game's simple leaderboards (at most five), kept exactly as written so a typo is reported rather than
   * erased; `checkSimpleBoards` reads them. `null` when the file has no such field: the game then has whatever
   * boards Player Services hold, at first only `high-scores`.
   */
  defaultLeaderboards: unknown[] | null;
}

/** Where the panel writes the settings, relative to the project root. */
export const PROJECT_BACKEND_SETTINGS_PATH = 'src/config/game-backend.json';

/**
 * The settings of a project with no backend, and what a missing file reads as: game services off. Whoever writes a
 * file from it for a project whose services are on says `enabled: true` itself.
 */
export const EMPTY_BACKEND_SETTINGS: ProjectBackendSettings = Object.freeze({
  enabled: false,
  version: 1,
  gameId: null,
  supabaseRef: null,
  supabaseUrl: null,
  publishableKey: null,
  gameServerUrl: null,
  services: [],
  kitVersion: null,
  playerServices: null,
  defaultLeaderboards: null,
}) as ProjectBackendSettings;

/** Indentation of the written file, in spaces. */
const SETTINGS_FILE_INDENT = 2;

/**
 * Reads a text field of the parsed file.
 * @param value - The field's value.
 * @returns The text, or `null` when it is not non-empty text.
 */
function readText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Reads the `services` field, keeping only known service names, each once.
 * @param value - The field's value.
 * @returns The services in the order of `BACKEND_SERVICE_NAMES`.
 */
function readServices(value: unknown): BackendServiceName[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return BACKEND_SERVICE_NAMES.filter((service) => value.includes(service));
}

/**
 * Whether an address is one Player Services may be served from: any `https:` address, or `http://localhost` with
 * or without a port.
 * @param address - The address as the file carries it.
 * @returns True when it parses as one of the two.
 */
function isPlayerServicesAddress(address: string): boolean {
  let parsedAddress: URL;

  try {
    parsedAddress = new URL(address);
  } catch {
    return false;
  }

  const isLocalServer = parsedAddress.protocol === 'http:' && parsedAddress.hostname === 'localhost';

  return parsedAddress.protocol === 'https:' || isLocalServer;
}

/**
 * Reads the `playerServices` field, keeping it only when both of its parts are well formed.
 * @param value - The field's value.
 * @returns The game key and address, or `null` when either is missing or malformed.
 */
function readPlayerServices(value: unknown): PlayerServicesSettings | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const fields = value as Record<string, unknown>;
  const gameKey = readText(fields.gameKey);
  const url = readText(fields.url);

  if (gameKey === null || url === null) {
    return null;
  }

  if (!SETTINGS_GAME_KEY_PATTERN.test(gameKey) || !isPlayerServicesAddress(url)) {
    return null;
  }

  return { gameKey, url };
}

/**
 * Reads the `enabled` field, the gate of every CODEWRX game service (D1).
 * @param value - The field's value.
 * @returns `true` only for the boolean `true`; anything else, a missing field included, reads as off.
 */
function readGameServicesEnabled(value: unknown): boolean {
  return value === true;
}

/**
 * Whether CODEWRX game services serve a project, as its settings say (D1, D3).
 * @param settings - The project's parsed settings.
 * @returns True only when the file says `"enabled": true`.
 */
export function isGameServicesEnabled(settings: Pick<ProjectBackendSettings, 'enabled'>): boolean {
  return settings.enabled === true;
}

/**
 * Whether a settings file's text already carries the gate the way the App Builder writes it: a boolean `enabled`
 * and no `signInProvider` left from an older file (D2). A file that does not is rewritten by the stamp the first
 * time its project opens with the gate on.
 * @param text - The file's text, or nothing when the file is missing.
 * @returns True when the text parses and needs no gate rewrite; false for a missing, malformed or older file.
 */
export function hasCurrentGateField(text: string | null | undefined): boolean {
  if (!text) {
    return false;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return false;
  }

  const fields = parsed as Record<string, unknown>;

  return typeof fields.enabled === 'boolean' && !('signInProvider' in fields);
}

/**
 * Parses the file text; anything malformed gives `EMPTY_BACKEND_SETTINGS`.
 * @param text - The file's text, or nothing when the file is missing.
 * @returns The settings; unknown fields are dropped (an old `signInProvider` among them, D2) and a wrong-typed field
 *   reads as empty. `enabled` reads as off unless it is `true`. `defaultLeaderboards` is kept as written, invalid
 *   entries included.
 */
export function parseProjectBackendSettings(text: string | null | undefined): ProjectBackendSettings {
  if (!text) {
    return { ...EMPTY_BACKEND_SETTINGS, services: [] };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...EMPTY_BACKEND_SETTINGS, services: [] };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { ...EMPTY_BACKEND_SETTINGS, services: [] };
  }

  const fields = parsed as Record<string, unknown>;
  const enabled = readGameServicesEnabled(fields.enabled);

  // A file of another version keeps only its gate: it is the developer's choice whatever else the file holds.
  if (fields.version !== 1) {
    return { ...EMPTY_BACKEND_SETTINGS, services: [], enabled };
  }

  const kitVersion = fields.kitVersion;

  return {
    enabled,
    version: 1,
    gameId: readText(fields.gameId),
    supabaseRef: readText(fields.supabaseRef),
    supabaseUrl: readText(fields.supabaseUrl),
    publishableKey: readText(fields.publishableKey),
    gameServerUrl: readText(fields.gameServerUrl),
    services: readServices(fields.services),
    kitVersion: typeof kitVersion === 'number' && Number.isInteger(kitVersion) ? kitVersion : null,
    playerServices: readPlayerServices(fields.playerServices),
    defaultLeaderboards: readSimpleBoardsField(fields.defaultLeaderboards),
  };
}

/**
 * The settings-file field a project's Player Services status decides.
 * @param playerServices - The status, or nothing when it could not be read.
 * @returns `playerServices` as the file holds it; `null` without a status.
 */
export function playerServicesFieldsOf(
  playerServices: PlayerServicesStatus | null | undefined,
): Pick<ProjectBackendSettings, 'playerServices'> {
  if (!playerServices) {
    return { playerServices: null };
  }

  return { playerServices: { gameKey: playerServices.gameKey, url: playerServices.url } };
}

/**
 * Pretty JSON with a trailing newline, the way the file is committed, in the file's own field order: `enabled`
 * first (always written), `defaultLeaderboards` last. `defaultLeaderboards` is left out while it is `null`, so a file that never had the field does not
 * gain one.
 * @param settings - The settings to write.
 * @returns The file text.
 */
export function formatProjectBackendSettings(settings: ProjectBackendSettings): string {
  const { defaultLeaderboards, ...rest } = settings;
  const written: Record<string, unknown> = {
    enabled: isGameServicesEnabled(rest),
    version: rest.version,
    gameId: rest.gameId,
    supabaseRef: rest.supabaseRef,
    supabaseUrl: rest.supabaseUrl,
    publishableKey: rest.publishableKey,
    gameServerUrl: rest.gameServerUrl,
    services: rest.services,
    kitVersion: rest.kitVersion,
    playerServices: rest.playerServices,
  };

  if (defaultLeaderboards !== null && defaultLeaderboards !== undefined) {
    written.defaultLeaderboards = defaultLeaderboards;
  }

  return `${JSON.stringify(written, null, SETTINGS_FILE_INDENT)}\n`;
}

/**
 * The settings file of a copy of a project (a remix, or a duplicate without the original's backend): nothing that
 * names the original's Game Backend or its game key, and its gate and listed leaderboards kept. The file is
 * rewritten rather than left out, because a starter's `gameClient.ts` imports it and a copy without it does not build.
 * @param originalText - The original's settings file.
 * @returns The copy's file text.
 */
export function backendSettingsTextForCopy(originalText: string): string {
  const { enabled, defaultLeaderboards } = parseProjectBackendSettings(originalText);

  return formatProjectBackendSettings({ ...EMPTY_BACKEND_SETTINGS, services: [], enabled, defaultLeaderboards });
}

/** One line of what setup will add or change, in plain words, and the SQL behind it. */
export interface SetupStep {
  id: string;
  description: string;
  kind: 'add' | 'update' | 'unchanged';

  /** The kit SQL the step runs, for *Show SQL*; `null` for a step that is not SQL or that would carry a key. */
  sql: string | null;
}

/** A blocking question: nothing changes until it is answered. */
export type SetupQuestion =
  | { id: 'other_access_token_hook'; uri: string }
  | { id: 'other_discord_application'; clientId: string }
  | { id: 'game_id_taken'; gameId: string; name: string }
  | { id: 'owned_by_other_account' };

/** The answer to one question: `keep`/`replace` for a hook or Discord application, `same_game`, `take_over`. */
export type SetupAnswer = 'keep' | 'replace' | 'same_game' | 'take_over';

/** What setup would do, shown before anything changes. */
export interface SetupPlan {
  supabaseRef: string;
  gameId: string;
  steps: SetupStep[];

  /** Other projects of this developer that use the same Supabase project (ids; the browser names them). */
  sharedWith: { projectId: string }[];

  /** Blocking questions (another access-token hook, a taken game ID, another account's backend). */
  questions: SetupQuestion[];
}

/** One service's live state (D56). */
export type ServiceState =
  | { state: 'not_set_up' }
  | { state: 'ready' }
  | { state: 'needs_attention'; reason: string; action: string; section: BackendSectionId }
  | { state: 'update_available'; installed: number; latest: number }
  | { state: 'unreachable'; reason: 'paused' | 'no_access' | 'deleted' | 'failed' };

/** The developer's plan as the panel shows it (the server's `BackendPlanState`). */
export interface BackendPlanSummary {
  access: 'allowed' | 'not_subscribed' | 'unavailable';
  notice: { offlineAt: string; isOffline: boolean } | null;
  payingPlayerCount: number | null;
}

/** The Sign-in section's current values, read live from Supabase. Never a secret. */
export interface SignInSettings {
  /** The Discord application's client id, or `null` when Discord sign-in is off. */
  discordClientId: string | null;

  /** The developer's own allowed addresses (the fixed ones the App Builder always adds are left out). */
  allowedAddresses: string[];

  /** Whether the developer ticked that the Activity URL mapping is in place. */
  activityMappingDone: boolean;
}

/** What the panel shows about a project's CODEWRX Player Services. */
export interface PlayerServicesStatus {
  /** False when this server has no player-services store or Discord application yet. */
  isConfigured: boolean;

  /** The game's platform-wide key, e.g. `cwx-0a1b2c3d4e5f6g7h8i9j`. */
  gameKey: string;

  /** The App Builder origin games call, e.g. `https://codewrx.ai`. */
  url: string;

  /** The name players see on the sign-in question; `''` until the developer names the game. */
  title: string;

  /** The origins every game may return to (the preview and the two local servers). */
  fixedReturnAddresses: string[];

  /** The origins the developer added. */
  returnAddresses: string[];

  /** Whether the game's Player Services run now: `offline` once the owner's plan and its notice have ended. */
  access: 'open' | 'offline';
}

/** A project's live backend status (`GET /api/projects/:projectId/backend`). */
export interface BackendStatus {
  projectId: string;
  settings: ProjectBackendSettings;
  supabase: { ref: string; name: string; url: string } | null;
  services: Record<BackendServiceName, ServiceState>;
  plan: BackendPlanSummary;

  /** The next step for Overview, or `null` when everything is Ready. */
  nextStep: { text: string; section: BackendSectionId } | null;

  /** The Sign-in section's values; `null` when there is no backend or Supabase could not be read. */
  signIn: SignInSettings | null;

  /** This developer's other projects on the same Supabase project (ids; the browser names them). */
  sharedWith: { projectId: string }[];

  /** The project's CODEWRX Player Services, or `null` when they could not be read. */
  playerServices: PlayerServicesStatus | null;
}

/** One project of the caller with a backend or a signed-in game (`GET /api/game-backend/projects`). */
export interface BackendProjectEntry {
  projectId: string;

  /** The project's Supabase project ref; `''` for an entry marked `playerServicesOnly`. */
  supabaseRef: string;

  /** True for a project with no Game Backend whose game players signed in to with CODEWRX sign-in. */
  playerServicesOnly?: boolean;
}

/** The answer of `GET /api/game-backend/projects`. */
export interface BackendProjectsAnswer {
  projects: BackendProjectEntry[];
  plan: BackendPlanSummary;
}
