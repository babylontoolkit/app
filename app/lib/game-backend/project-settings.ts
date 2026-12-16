/**
 * A project's public Game Backend settings and the shapes the backend routes answer with
 * (supabase-game-backend D38, D56, T5).
 *
 * The settings live in the project's committed file `src/config/game-backend.json`, written by the panel; they
 * are never a secret (a project ref, an address, a publishable key). `.env` is never used, because it never
 * reaches a git save. Isomorphic: no server import, so the routes, the panel and the agent note share it.
 */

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

/** The project's committed public backend settings, `src/config/game-backend.json` (D38). Never a secret. */
export interface ProjectBackendSettings {
  version: 1;
  gameId: string | null;
  supabaseRef: string | null;
  supabaseUrl: string | null;
  publishableKey: string | null;
  gameServerUrl: string | null;

  /** Services that were Ready when the file was written. */
  services: BackendServiceName[];
  kitVersion: number | null;
}

/** Where the panel writes the settings, relative to the project root. */
export const PROJECT_BACKEND_SETTINGS_PATH = 'src/config/game-backend.json';

/** The settings of a project with no backend. */
export const EMPTY_BACKEND_SETTINGS: ProjectBackendSettings = Object.freeze({
  version: 1,
  gameId: null,
  supabaseRef: null,
  supabaseUrl: null,
  publishableKey: null,
  gameServerUrl: null,
  services: [],
  kitVersion: null,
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
 * Parses the file text; anything malformed gives `EMPTY_BACKEND_SETTINGS`.
 * @param text - The file's text, or nothing when the file is missing.
 * @returns The settings; unknown fields are dropped and a wrong-typed field reads as empty.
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

  if (typeof parsed !== 'object' || parsed === null || (parsed as { version?: unknown }).version !== 1) {
    return { ...EMPTY_BACKEND_SETTINGS, services: [] };
  }

  const fields = parsed as Record<string, unknown>;
  const kitVersion = fields.kitVersion;

  return {
    version: 1,
    gameId: readText(fields.gameId),
    supabaseRef: readText(fields.supabaseRef),
    supabaseUrl: readText(fields.supabaseUrl),
    publishableKey: readText(fields.publishableKey),
    gameServerUrl: readText(fields.gameServerUrl),
    services: readServices(fields.services),
    kitVersion: typeof kitVersion === 'number' && Number.isInteger(kitVersion) ? kitVersion : null,
  };
}

/**
 * Pretty JSON with a trailing newline, the way the file is committed.
 * @param settings - The settings to write.
 * @returns The file text.
 */
export function formatProjectBackendSettings(settings: ProjectBackendSettings): string {
  return `${JSON.stringify(settings, null, SETTINGS_FILE_INDENT)}\n`;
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
}

/** One project of the caller with a backend (`GET /api/game-backend/projects`). */
export interface BackendProjectEntry {
  projectId: string;
  supabaseRef: string;
}

/** The answer of `GET /api/game-backend/projects`. */
export interface BackendProjectsAnswer {
  projects: BackendProjectEntry[];
  plan: BackendPlanSummary;
}
