/**
 * A project's live Game Backend status (supabase-game-backend D56, T5).
 *
 * Read from Supabase every time and never cached: the kit's `status_report`, the auth settings, the function,
 * its secrets (names only) and the signing keys. Each service gets one of five states — `not_set_up`, `ready`,
 * `needs_attention` (with a reason, an action and the panel section that fixes it), `update_available`,
 * `unreachable` — and Overview's next step is the first service that is not Ready.
 *
 * Every status also carries the project's CODEWRX Player Services (codewrx-player-services D14, D20): the game
 * key and whether the services run. They need no Supabase access, so a project with no Game Backend still reports
 * sign-in and leaderboards Ready, and the settings every answer hands the browser keep the game key in the
 * project's settings file. Browser sign-in is always CODEWRX (game-services-gate D5).
 */
import { getGameBackendStore } from './backends';
import { ManagementApiError } from './errors';
import { KIT_VERSION } from './kit-manifest';
import { readBackendPlanState } from './notices';
import { sqlLiteral, supabaseUrlOf, type BackendRequest } from './backend-request';
import type { AuthConfigSubset, ManagementApi, SupabaseProjectSummary } from './management-api';
import { readPlayerServicesConfig } from '~/lib/.server/player-services/config';
import { ensureGameOfProject } from '~/lib/.server/player-services/games';
import { readGameAccess } from '~/lib/.server/player-services/owner-gate';
import { getProjectStore } from '~/lib/.server/projects/store';
import type { Project } from '~/lib/.server/projects/types';
import type { AuthUser } from '~/lib/.server/supabase/auth';
import { isValidGameId } from '~/lib/game-backend/game-id';
import {
  BACKEND_SERVICE_NAMES,
  EMPTY_BACKEND_SETTINGS,
  KIT_VERSION_WITH_CODEWRX_SIGN_IN,
  playerServicesFieldsOf,
  type BackendPlanSummary,
  type BackendSectionId,
  type BackendServiceName,
  type BackendStatus,
  type PlayerServicesStatus,
  type ServiceState,
  type SignInSettings,
} from '~/lib/game-backend/project-settings';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.status');
const playerServicesLogger = createScopedLogger('player-services');

/** The access-token hook the kit installs (D35). */
export const KIT_ACCESS_TOKEN_HOOK_URI = 'pg-functions://postgres/codewrx_private/custom_access_token_hook';

/** The Edge Function's slug. */
export const KIT_FUNCTION_SLUG = 'codewrx';

/** The function secrets setup writes; all must be present for the backend to work. */
export const KIT_SECRET_NAMES = [
  'CODEWRX_SECRET_KEY',
  'CODEWRX_ADMIN_KEY',
  'CODEWRX_BACKEND_KEY',
  'CODEWRX_PASS_PUBLIC_KEY',
  'CODEWRX_APP_URL',
] as const;

/** Addresses the App Builder always allows in Supabase Auth: its own dev server and its preview server. */
export const FIXED_ALLOWED_ADDRESSES = ['http://localhost:5173', 'http://localhost:4173'] as const;

/** The next step of a project whose sign-in and leaderboards already run on CODEWRX Player Services. */
const NEXT_STEP_WITH_PLAYER_SERVICES: { text: string; section: BackendSectionId } = {
  text: 'Add a Game Backend for saves, custom leaderboards and a shop',
  section: 'supabase',
};

/** What the next step says for each service and which section it opens, when the service has no own section. */
const NEXT_STEP_BY_SERVICE: Readonly<Record<BackendServiceName, { text: string; section: BackendSectionId }>> = {
  signIn: { text: 'Set up Discord sign-in', section: 'sign-in' },
  access: { text: 'Finish setting up the backend', section: 'supabase' },
  profiles: { text: 'Register this game in the backend', section: 'supabase' },
  saves: { text: 'Turn on saves', section: 'players' },
  leaderboards: { text: 'Add a leaderboard', section: 'leaderboards' },
  shop: { text: 'Set up the shop', section: 'shop' },
  multiplayer: { text: 'Connect a game server', section: 'game-server' },
};

/** What `codewrx_private.status_report(game_id)` answers (the fields read here). */
interface StatusReport {
  kitVersion: number | null;
  gameExists: boolean;
}

/** What the kit tables say about this Supabase project and game. */
export interface KitState {
  /** Whether `codewrx_private` holds the kit at all. */
  installed: boolean;

  /** `kit_info.version`, or `null` when not installed. */
  version: number | null;

  /** The game's row, or `null` when it is not registered. */
  game: { gameId: string; name: string } | null;

  /** Whether the developer ticked that the Activity URL mapping is in place. */
  activityMappingDone: boolean;
}

/** Everything the status is computed from, read live. */
interface LiveReadings {
  project: SupabaseProjectSummary;
  kit: KitState;
  authConfig: AuthConfigSubset;
  hasFunction: boolean;
  missingSecrets: string[];
  publishableKey: string | null;
  hasSigningKeys: boolean | null;
}

/**
 * Reads one JSON value a query answered: PGlite and Supabase answer `jsonb` as an object, some drivers as text.
 * @param value - The cell.
 * @returns The object, or `null`.
 */
function readJsonCell(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return readJsonCell(JSON.parse(value));
    } catch {
      return null;
    }
  }

  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * Reads what the kit tables say, without failing when the kit is not installed yet.
 * @param api - The Management API.
 * @param projectRef - The Supabase project ref.
 * @param gameId - The game to look up, or `null`.
 * @returns The kit state.
 */
export async function readKitState(api: ManagementApi, projectRef: string, gameId: string | null): Promise<KitState> {
  const [presence] = await api.runSql(
    projectRef,
    `select to_regclass('codewrx_private.kit_info') is not null as installed`,
  );

  if (presence?.installed !== true) {
    return { installed: false, version: null, game: null, activityMappingDone: false };
  }

  const gameLiteral = gameId && isValidGameId(gameId) ? sqlLiteral(gameId) : 'null';
  const [row] = await api.runSql(
    projectRef,
    `select codewrx_private.status_report(${gameLiteral}) as report,
            (select game.name from codewrx_private.games as game where game.game_id = ${gameLiteral}) as game_name,
            coalesce((select setting.value = 'true'::jsonb from codewrx_private.settings as setting
                       where setting.name = 'activity_mapping_done'), false) as activity_mapping_done`,
  );
  const report = readJsonCell(row?.report) as Partial<StatusReport> | null;
  const version = typeof report?.kitVersion === 'number' ? report.kitVersion : null;
  const game =
    gameId && report?.gameExists === true
      ? { gameId, name: typeof row?.game_name === 'string' ? row.game_name : '' }
      : null;

  return { installed: true, version, game, activityMappingDone: row?.activity_mapping_done === true };
}

/**
 * Whether the project publishes signing keys (no legacy JWT secret), which the game server needs (D42).
 * @param projectRef - The Supabase project ref.
 * @returns `true` with at least one key, `false` without, `null` when the address could not be read.
 */
async function readHasSigningKeys(projectRef: string): Promise<boolean | null> {
  try {
    const response = await fetch(`${supabaseUrlOf(projectRef)}/auth/v1/.well-known/jwks.json`);

    if (!response.ok) {
      return false;
    }

    const body = (await response.json()) as { keys?: unknown };

    return Array.isArray(body.keys) && body.keys.length > 0;
  } catch {
    return null;
  }
}

/**
 * Reads everything the status needs, in parallel where the reads are independent.
 * @param api - The Management API.
 * @param projectRef - The Supabase project ref.
 * @param gameId - The project's game ID, or `null`.
 * @returns The readings.
 */
async function readLive(api: ManagementApi, projectRef: string, gameId: string | null): Promise<LiveReadings> {
  const project = await api.getProject(projectRef);

  if (project.status === 'INACTIVE' || project.status === 'PAUSING') {
    throw new ManagementApiError(400, `/v1/projects/${projectRef}`, 'paused');
  }

  const [kit, authConfig, functions, secretNames, apiKeys, hasSigningKeys] = await Promise.all([
    readKitState(api, projectRef, gameId),
    api.getAuthConfig(projectRef),
    api.listFunctions(projectRef),
    api.listSecretNames(projectRef),
    api.listApiKeys(projectRef, true),
    readHasSigningKeys(projectRef),
  ]);

  return {
    project,
    kit,
    authConfig,
    hasFunction: functions.some((edgeFunction) => edgeFunction.slug === KIT_FUNCTION_SLUG),
    missingSecrets: KIT_SECRET_NAMES.filter((name) => !secretNames.includes(name)),
    publishableKey: apiKeys.find((key) => key.type === 'publishable')?.apiKey ?? null,
    hasSigningKeys,
  };
}

/**
 * Whether another access-token hook than the kit's is switched on.
 * @param authConfig - The auth settings.
 * @returns The other hook's URI, or `null`.
 */
export function otherAccessTokenHook(authConfig: AuthConfigSubset): string | null {
  const uri = authConfig.hook_custom_access_token_uri ?? '';

  if (!authConfig.hook_custom_access_token_enabled || uri.length === 0 || uri === KIT_ACCESS_TOKEN_HOOK_URI) {
    return null;
  }

  return uri;
}

/**
 * The state of the kit's infrastructure (tables, function, secrets), shared by `access` and `profiles`.
 * @param readings - The live readings.
 * @returns A state when something is missing or behind, or `null` when the kit is in place.
 */
function kitProblem(readings: LiveReadings): ServiceState | null {
  if (!readings.kit.installed) {
    return { state: 'needs_attention', reason: 'kit_missing', action: 'Run Set up again', section: 'supabase' };
  }

  if (!readings.hasFunction || readings.missingSecrets.length > 0) {
    return { state: 'needs_attention', reason: 'function_missing', action: 'Run Set up again', section: 'supabase' };
  }

  const installed = readings.kit.version ?? 0;

  return installed < KIT_VERSION ? { state: 'update_available', installed, latest: KIT_VERSION } : null;
}

/**
 * The sign-in service, always CODEWRX sign-in (game-services-gate D5): the kit's hook in place (it still makes the
 * `codewrx_player` claim) and a kit new enough to accept a statement signed by CODEWRX. The developer's Discord
 * application is not looked at.
 * @param readings - The live readings.
 * @returns The state.
 */
function signInState(readings: LiveReadings): ServiceState {
  if (otherAccessTokenHook(readings.authConfig)) {
    return {
      state: 'needs_attention',
      reason: 'other_access_token_hook',
      action: 'Choose which access-token hook to keep',
      section: 'supabase',
    };
  }

  if (!readings.authConfig.hook_custom_access_token_enabled) {
    return { state: 'needs_attention', reason: 'hook_missing', action: 'Run Set up again', section: 'supabase' };
  }

  const installed = readings.kit.version ?? 0;

  return installed < KIT_VERSION_WITH_CODEWRX_SIGN_IN
    ? { state: 'update_available', installed, latest: KIT_VERSION }
    : { state: 'ready' };
}

/**
 * The multiplayer service: it needs signing keys; the game server itself arrives with its own section.
 * @param readings - The live readings.
 * @returns The state.
 */
function multiplayerState(readings: LiveReadings): ServiceState {
  if (readings.hasSigningKeys === null) {
    return { state: 'unreachable', reason: 'failed' };
  }

  if (!readings.hasSigningKeys) {
    return { state: 'needs_attention', reason: 'legacy_jwt', action: 'Move to signing keys', section: 'supabase' };
  }

  return { state: 'not_set_up' };
}

/**
 * Every service's state from the live readings.
 * @param readings - The live readings.
 * @returns The states.
 */
function serviceStates(readings: LiveReadings): Record<BackendServiceName, ServiceState> {
  const kit = kitProblem(readings);
  const profiles: ServiceState = readings.kit.game
    ? { state: 'ready' }
    : { state: 'needs_attention', reason: 'game_missing', action: 'Run Set up again', section: 'supabase' };

  return {
    signIn: kit && kit.state === 'needs_attention' ? kit : signInState(readings),
    access: kit ?? { state: 'ready' },
    profiles: kit ?? profiles,
    saves: { state: 'not_set_up' },
    leaderboards: { state: 'not_set_up' },
    shop: { state: 'not_set_up' },
    multiplayer: multiplayerState(readings),
  };
}

/**
 * Overview's next step: the first service that is not Ready, in the order of `BACKEND_SERVICE_NAMES`.
 * @param services - Every service's state.
 * @returns The step, or `null` when everything is Ready.
 */
export function nextStepOf(
  services: Record<BackendServiceName, ServiceState>,
): { text: string; section: BackendSectionId } | null {
  const service = BACKEND_SERVICE_NAMES.find((name) => services[name].state !== 'ready');

  if (!service) {
    return null;
  }

  const state = services[service];

  if (state.state === 'needs_attention') {
    return { text: state.action, section: state.section };
  }

  if (state.state === 'update_available') {
    return { text: 'Update the backend', section: 'supabase' };
  }

  if (state.state === 'unreachable') {
    return { text: 'Check the Supabase connection', section: 'supabase' };
  }

  return NEXT_STEP_BY_SERVICE[service];
}

/**
 * Every service in one state.
 * @param state - The state.
 * @returns The record.
 */
function allServices(state: ServiceState): Record<BackendServiceName, ServiceState> {
  return Object.fromEntries(BACKEND_SERVICE_NAMES.map((name) => [name, state])) as Record<
    BackendServiceName,
    ServiceState
  >;
}

/**
 * Reads a project's CODEWRX Player Services: its game (made on the first read) and whether the services run under the owner's plan. Needs no Supabase access.
 * @param project - The project, as the owner guard read it.
 * @param owner - The project's owner, signed in.
 * @param appUrl - The App Builder's own address for this request; games call its origin.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The status, or `null` when it could not be read. Never throws: a failure is logged.
 */
export async function readPlayerServicesStatus(
  project: Pick<Project, 'id' | 'userId' | 'gameBackendRef'>,
  owner: Pick<AuthUser, 'displayName'>,
  appUrl: string,
  context: unknown,
  now: number,
): Promise<PlayerServicesStatus | null> {
  try {
    const game = await ensureGameOfProject(project, owner, context);
    const access = await readGameAccess(project.userId, context, now);
    const appOrigin = new URL(appUrl).origin;

    return {
      isConfigured: readPlayerServicesConfig(context) !== null,
      gameKey: game.gameKey,
      url: appOrigin,
      title: game.title,
      fixedReturnAddresses: [...new Set([appOrigin, ...FIXED_ALLOWED_ADDRESSES])],
      returnAddresses: game.returnAddresses,
      access,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    playerServicesLogger.error(`Could not read the Player Services of project ${project.id}: ${reason}`);

    return null;
  }
}

/**
 * The status of a project without a backend; reading it needs no Supabase access. Its sign-in and leaderboards
 * are Ready when CODEWRX Player Services are configured and run for the owner.
 * @param projectId - The project id.
 * @param plan - The developer's plan state.
 * @param playerServices - The project's Player Services, or `null` when they could not be read.
 * @returns The status.
 */
export function notSetUpStatus(
  projectId: string,
  plan: BackendPlanSummary,
  playerServices: PlayerServicesStatus | null = null,
): BackendStatus {
  const notSetUp = allServices({ state: 'not_set_up' });
  const hasPlayerServices = playerServices?.isConfigured === true && playerServices.access === 'open';

  return {
    projectId,

    // The panel only opens while the project's gate is on, and writes these settings into its file: keep it on.
    settings: { ...EMPTY_BACKEND_SETTINGS, enabled: true, services: [], ...playerServicesFieldsOf(playerServices) },
    supabase: null,
    services: hasPlayerServices
      ? { ...notSetUp, signIn: { state: 'ready' }, leaderboards: { state: 'ready' } }
      : notSetUp,
    plan,
    nextStep: hasPlayerServices
      ? NEXT_STEP_WITH_PLAYER_SERVICES
      : { text: 'Set up a backend for this game', section: 'supabase' },
    signIn: null,
    sharedWith: [],
    playerServices,
  };
}

/**
 * The unreachable reason of a Management API failure.
 * @param error - The failure.
 * @returns The reason the panel names.
 */
function unreachableReason(error: ManagementApiError): 'paused' | 'no_access' | 'deleted' | 'failed' {
  switch (error.reason) {
    case 'paused':
      return 'paused';
    case 'forbidden':
      return 'no_access';
    case 'not_found':
      return 'deleted';
    default:
      return 'failed';
  }
}

/**
 * The Sign-in section's values.
 * @param readings - The live readings.
 * @param appUrl - The App Builder's own origin, which is always allowed and so not listed.
 * @returns The values; the fixed addresses are left out of the list.
 */
function signInSettingsOf(readings: LiveReadings, appUrl: string): SignInSettings {
  const fixed = new Set<string>([...FIXED_ALLOWED_ADDRESSES, appUrl]);
  const allowedAddresses = (readings.authConfig.uri_allow_list ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter((address) => address.length > 0 && !fixed.has(address));

  return {
    discordClientId: readings.authConfig.external_discord_enabled
      ? readings.authConfig.external_discord_client_id || null
      : null,
    allowedAddresses,
    activityMappingDone: readings.kit.activityMappingDone,
  };
}

/**
 * The other projects of this developer that already use this Supabase project.
 * @param backend - The guarded request.
 * @param supabaseRef - The Supabase project ref.
 * @param context - The Remix load context.
 * @returns Their ids (the browser names them from its local list).
 */
export async function projectsSharing(
  backend: BackendRequest,
  supabaseRef: string,
  context: unknown,
): Promise<{ projectId: string }[]> {
  const projects = await getProjectStore(context).listByUser(backend.user.id);

  return projects
    .filter((project) => project.gameBackendRef === supabaseRef && project.id !== backend.project.id)
    .map((project) => ({ projectId: project.id }));
}

/**
 * Records the backend's public address when this reading differs from the stored one (codewrx-api-key D10), so a
 * backend set up before addresses were recorded joins its owner's game server list after one panel read. Never
 * throws: the status answer does not depend on it.
 * @param projectRef - The Supabase project ref.
 * @param supabaseUrl - Its Supabase URL.
 * @param publishableKey - The publishable key just read from Supabase, or `null`.
 * @param context - The Remix load context.
 */
async function recordBackendAddress(
  projectRef: string,
  supabaseUrl: string,
  publishableKey: string | null,
  context: unknown,
): Promise<void> {
  try {
    const store = getGameBackendStore(context);
    const record = await store.get(projectRef);
    const isUnchanged = record?.supabaseUrl === supabaseUrl && record.publishableKey === publishableKey;

    if (!record || isUnchanged) {
      return;
    }

    await store.setAddress(projectRef, supabaseUrl, publishableKey);
  } catch (error) {
    logger.warn(`Could not record the address of backend ${projectRef}: ${(error as Error).message}`);
  }
}

/**
 * Live status (D56).
 * @param backend - The guarded request.
 * @param context - The Remix load context.
 * @param options - `gameId`: the project's game ID from its committed settings (the server keeps none).
 * @returns The status, with the project's CODEWRX Player Services read first (they need no Supabase).
 * @throws ManagementApiError (401) when Supabase no longer accepts the access; other Supabase failures become
 *   `unreachable` states.
 */
export async function readBackendStatus(
  backend: BackendRequest,
  context: unknown,
  options: { gameId?: string | null } = {},
): Promise<BackendStatus> {
  const playerServices = await readPlayerServicesStatus(
    backend.project,
    backend.user,
    backend.appUrl,
    context,
    Date.now(),
  );
  const plan = await readBackendPlanState(backend.user.id, context, Date.now(), backend.api);
  const projectRef = backend.project.gameBackendRef;

  if (!projectRef) {
    return notSetUpStatus(backend.project.id, plan, playerServices);
  }

  const gameId = options.gameId && isValidGameId(options.gameId) ? options.gameId : null;
  const sharedWith = await projectsSharing(backend, projectRef, context);
  const supabaseUrl = supabaseUrlOf(projectRef);
  const settings = {
    ...EMPTY_BACKEND_SETTINGS,
    enabled: true,
    gameId,
    supabaseRef: projectRef,
    supabaseUrl,
    services: [],
    ...playerServicesFieldsOf(playerServices),
  };

  let readings: LiveReadings;

  try {
    readings = await readLive(backend.api, projectRef, gameId);
  } catch (error) {
    if (!(error instanceof ManagementApiError) || error.reason === 'unauthorized') {
      throw error;
    }

    logger.warn(`Supabase could not be read for project ${backend.project.id}: ${error.reason}`);

    const unreachable: ServiceState = { state: 'unreachable', reason: unreachableReason(error) };
    const services = allServices(unreachable);

    return {
      projectId: backend.project.id,
      settings,
      supabase: { ref: projectRef, name: '', url: supabaseUrl },
      services,
      plan,
      nextStep: nextStepOf(services),
      signIn: null,
      sharedWith,
      playerServices,
    };
  }

  const services = serviceStates(readings);

  await recordBackendAddress(projectRef, supabaseUrl, readings.publishableKey, context);

  return {
    projectId: backend.project.id,
    settings: {
      ...settings,
      publishableKey: readings.publishableKey,
      services: BACKEND_SERVICE_NAMES.filter((name) => services[name].state === 'ready'),
      kitVersion: readings.kit.version,
    },
    supabase: { ref: projectRef, name: readings.project.name, url: supabaseUrl },
    services,
    plan,
    nextStep: nextStepOf(services),
    signIn: signInSettingsOf(readings, backend.appUrl),
    sharedWith,
    playerServices,
  };
}
