/**
 * The Backend panel's calls to a project's CODEWRX Player Services route (codewrx-player-services T8).
 *
 * Every call answers a `BackendCallResult` and never throws, exactly like the calls of `backend-api.ts`: the
 * panel shows the refusal's words. The route needs only the signed-in owner of the project; no Supabase access is
 * involved, because Player Services live on the App Builder itself.
 */
import type { BackendCallResult } from './backend-api';
import type { PlayerServicesStatus } from './project-settings';

/** A change to a game's Player Services settings; each one answers the status after it. `ensure` also turns the gate on. */
export type PlayerServicesSettingsRequest =
  | { action: 'ensure' }
  | { action: 'game-name'; title: string }
  | { action: 'addresses'; addresses: string[] };

/** What the route answers for `game-services`: the gate as the server now holds it. */
export interface GameServicesGateAnswer {
  gameServicesEnabled: boolean;
}

/** The body of any action of the route: a settings change, or a board action of the Leaderboards section. */
export type PlayerServicesRequestBody = { action: string } & Record<string, unknown>;

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** The sentence shown for a refusal that carries no words of its own. */
const UNKNOWN_FAILURE_MESSAGE = 'Something went wrong. Please try again.';

/** The fields of an error body that are not details. */
const ERROR_BODY_FIELDS = new Set(['error', 'message', 'statusCode', 'isRetryable', 'reason']);

/**
 * The address of a project's Player Services route.
 * @param projectId - The project id.
 * @returns The same-site path.
 */
export function playerServicesPath(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/player-services`;
}

/**
 * Sends one request to the route and reads its JSON answer.
 * @param projectId - The project id.
 * @param body - The action to post, or nothing to read the status.
 * @returns The value, or the refusal.
 */
async function requestPlayerServices<Value>(
  projectId: string,
  body?: PlayerServicesRequestBody,
): Promise<BackendCallResult<Value>> {
  let response: Response;

  try {
    response = await fetch(playerServicesPath(projectId), {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE, details: {} };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: answer as Value };
  }

  const details = Object.fromEntries(Object.entries(answer ?? {}).filter(([field]) => !ERROR_BODY_FIELDS.has(field)));

  return {
    ok: false,
    httpStatus: response.status,
    reason: typeof answer?.reason === 'string' ? answer.reason : null,
    message: typeof answer?.message === 'string' ? answer.message : UNKNOWN_FAILURE_MESSAGE,
    details,
  };
}

/**
 * Posts one action to a project's Player Services route.
 * @param projectId - The open project's id.
 * @param body - The action and its fields, e.g. `{ action: 'list' }`.
 * @returns The route's answer, or the refusal.
 */
export function callPlayerServicesRoute<Value>(
  projectId: string,
  body: PlayerServicesRequestBody,
): Promise<BackendCallResult<Value>> {
  return requestPlayerServices<Value>(projectId, body);
}

/**
 * Changes one Player Services setting of a project's game.
 * @param projectId - The open project's id.
 * @param request - The change.
 * @returns The status after the change, or the refusal.
 */
export function postPlayerServicesSetting(
  projectId: string,
  request: PlayerServicesSettingsRequest,
): Promise<BackendCallResult<PlayerServicesStatus>> {
  return requestPlayerServices<PlayerServicesStatus>(projectId, request);
}

/**
 * Tells the server a project's game-services gate (`enabled` in its settings file, game-services-gate D4), so its
 * lists can leave a gate-off project out. Never makes the game in the Player Services store.
 * @param projectId - The open project's id.
 * @param enabled - The gate as the settings file holds it.
 * @returns The gate as recorded, or the refusal.
 */
export function postGameServicesGate(
  projectId: string,
  enabled: boolean,
): Promise<BackendCallResult<GameServicesGateAnswer>> {
  return requestPlayerServices<GameServicesGateAnswer>(projectId, { action: 'game-services', enabled });
}

/**
 * Reads a project's Player Services. The first read makes the project's game key.
 * @param projectId - The open project's id.
 * @returns The status, or the refusal.
 */
export function fetchPlayerServicesStatus(projectId: string): Promise<BackendCallResult<PlayerServicesStatus>> {
  return requestPlayerServices<PlayerServicesStatus>(projectId);
}
