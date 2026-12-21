/**
 * Game Backend hard separation (SPEC §4.15, §5).
 *
 * A "Game Backend" is the user's OWN Supabase project — their account, their keys, their data. The
 * platform Supabase (accounts, credits, projects) is a DIFFERENT Supabase entirely, and **user game
 * code must never be able to reach it.** The two are already separated structurally: the platform uses
 * unprefixed server-only env (`SUPABASE_URL`, service-role key), while the game backend uses the
 * upstream connector's `VITE_SUPABASE_*` public values that live in the user's browser.
 *
 * This module is the belt to that architectural braces: it refuses to treat a backend as connected if
 * its project ref resolves to OUR platform. A misconfiguration (or a malicious client posting our
 * project ref as its "game backend") must not cause the agent to scaffold game code — code that ships
 * a public anon key — against the platform database. If the two ever coincide, the safe action is to
 * behave as if NO backend is connected, and log loudly.
 */
import { env } from '~/lib/.server/env';
import { readPlayerServicesConfig } from '~/lib/.server/player-services/config';
import { createScopedLogger } from '~/utils/logger';
import type { GameBackendState } from '~/lib/.server/agent/project-notes';
import type { Project } from '~/lib/.server/projects/types';
import type { BackendServiceName } from '~/lib/game-backend/project-settings';

const logger = createScopedLogger('game-backend');

/** Matches a Supabase project address (`https://<ref>.supabase.co`) and captures its ref. */
const SUPABASE_PROJECT_URL = /^https?:\/\/([a-z0-9-]+)\.supabase\./i;

/**
 * The project ref a Supabase address names.
 * @param url - The address, or nothing when it is not configured.
 * @returns The ref in lower case, or `null` when there is no address or it is not a Supabase one.
 */
function projectRefOfUrl(url: string | undefined): string | null {
  const match = url?.match(SUPABASE_PROJECT_URL);

  return match ? match[1].toLowerCase() : null;
}

/** The platform's own Supabase project ref, derived from its URL (`https://<ref>.supabase.co`). */
export function platformProjectRef(context?: unknown): string | null {
  return projectRefOfUrl(env(context, 'SUPABASE_URL'));
}

/**
 * The project ref of the CODEWRX Player Services store (codewrx-player-services D12), which is platform
 * infrastructure exactly like the accounts database.
 * @param context - The Remix load context.
 * @returns The ref, or `null` when Player Services are not configured.
 */
function playerServicesStoreRef(context?: unknown): string | null {
  return projectRefOfUrl(readPlayerServicesConfig(context)?.storeUrl);
}

/**
 * True when a claimed game-backend ref is actually one of the platform's own projects: the accounts
 * database, or the CODEWRX Player Services store.
 *
 * Compares against the platform ref AND the raw URL host, because a client could send either the ref
 * or the full URL as `projectRef`. Case-insensitive; whitespace-trimmed.
 */
export function isPlatformBackend(projectRef: string | undefined, context?: unknown): boolean {
  if (!projectRef) {
    return false;
  }

  const claimed = projectRef.trim().toLowerCase();
  const platform = platformProjectRef(context);

  if (platform && (claimed === platform || claimed.includes(`${platform}.supabase.`))) {
    return true;
  }

  // Also refuse if the claimed ref is literally the platform URL.
  const platformUrl = env(context, 'SUPABASE_URL')?.trim().toLowerCase();

  if (platformUrl && claimed === platformUrl) {
    return true;
  }

  // The player-services store holds every game's players: game code must never be scaffolded against it.
  const store = playerServicesStoreRef(context);

  return store !== null && (claimed === store || claimed.includes(`${store}.supabase.`));
}

/**
 * What the browser tells the agent about the open project's backend (supabase-game-backend T5, D38): the
 * Supabase project ref and game ID from the committed `src/config/game-backend.json`, and its Ready services.
 */
export interface GameBackendNoteInput {
  projectRef: string;
  gameId: string | null;
  services: BackendServiceName[];
}

/** The part of a project row the note is checked against. */
type BackendProjectRow = Pick<Project, 'gameBackendRef'>;

/**
 * Whether a claim is the new note input rather than the legacy `{ connected, projectRef }` state.
 * @param claim - The incoming claim.
 * @returns `true` for a `GameBackendNoteInput`.
 */
function isNoteInput(claim: GameBackendState | GameBackendNoteInput): claim is GameBackendNoteInput {
  return 'services' in claim || 'gameId' in claim;
}

/**
 * Logs a refused claim that named the platform's own project.
 * @param projectRef - The claimed ref.
 */
function logPlatformClaim(projectRef: string | undefined): void {
  logger.error(
    `Refused a Game Backend claim pointing at the PLATFORM Supabase (ref=${projectRef}). ` +
      `Treating as no backend — game code must never target platform infrastructure (§4.15).`,
  );
}

/**
 * Normalise an incoming game-backend claim into what the agent may be told.
 *
 * Returns `undefined` (i.e. "no backend") when the claim points at the platform — the safe failure.
 * This is applied at the route boundary, before the connection ever reaches the generation, so a bad
 * claim cannot become an RLS-first note against our own database.
 *
 * The note input (`{ projectRef, gameId, services }`, T5) is trusted only when its `projectRef` equals the
 * project row's `gameBackendRef` — a file the browser sends proves nothing by itself (D38).
 *
 * @param claim - The legacy state or the note input.
 * @param context - The Remix load context.
 * @param project - For the note input: the project row the claim is about.
 * @returns The claim when it may reach the agent, else `undefined`.
 */
export function sanitizeGameBackend(
  claim: GameBackendState | undefined,
  context?: unknown,
): GameBackendState | undefined;
export function sanitizeGameBackend(
  claim: GameBackendNoteInput | undefined,
  context: unknown,
  project: BackendProjectRow | null,
): GameBackendNoteInput | undefined;
export function sanitizeGameBackend(
  claim: GameBackendState | GameBackendNoteInput | undefined,
  context?: unknown,
  project?: BackendProjectRow | null,
): GameBackendState | GameBackendNoteInput | undefined {
  if (!claim) {
    return undefined;
  }

  if (isNoteInput(claim)) {
    return sanitizeNoteInput(claim, context, project ?? null);
  }

  if (!claim.connected) {
    return undefined;
  }

  if (isPlatformBackend(claim.projectRef, context)) {
    logPlatformClaim(claim.projectRef);
    return undefined;
  }

  return claim;
}

/**
 * The note input when it names this project's own backend and not the platform's.
 * @param note - The note input.
 * @param context - The Remix load context.
 * @param project - The project row.
 * @returns The note, or `undefined`.
 */
function sanitizeNoteInput(
  note: GameBackendNoteInput,
  context: unknown,
  project: BackendProjectRow | null,
): GameBackendNoteInput | undefined {
  if (!note.projectRef || !project?.gameBackendRef || note.projectRef !== project.gameBackendRef) {
    return undefined;
  }

  if (isPlatformBackend(note.projectRef, context)) {
    logPlatformClaim(note.projectRef);
    return undefined;
  }

  return note;
}
