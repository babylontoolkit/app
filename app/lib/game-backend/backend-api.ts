/**
 * The Game Backend panel's calls to the App Builder (supabase-game-backend T6).
 *
 * Every call answers a `BackendCallResult` and never throws: the panel shows the refusal's words and acts on its
 * `reason` (`supabase_access_required` → connect, `plan_required` → the plans link, `setup_question` → ask).
 * Nothing here ever holds a Supabase token or key — the access lives in an HttpOnly cookie the browser cannot
 * read, and the routes never answer a secret.
 */
import { WORK_DIR } from '~/utils/constants';
import {
  formatProjectBackendSettings,
  parseProjectBackendSettings,
  PROJECT_BACKEND_SETTINGS_PATH,
  type BackendProjectsAnswer,
  type BackendStatus,
  type ProjectBackendSettings,
  type SetupPlan,
} from './project-settings';

/** A refused or failed call: the HTTP status (0 when the App Builder could not be reached), cause and words. */
export interface BackendCallRefusal {
  ok: false;
  httpStatus: number;
  reason: string | null;
  message: string;

  /** Extra fields of the refusal, e.g. `questions` of a `setup_question`. */
  details: Record<string, unknown>;
}

/** What every call answers. */
export type BackendCallResult<Value> = { ok: true; value: Value } | BackendCallRefusal;

/** One Supabase project of the connected account (never a key). */
export interface SupabaseProjectChoice {
  ref: string;
  name: string;
  region: string;
  organizationId: string;
  status: string;
}

/** The browser session's Supabase connection, as `GET /api/game-backend/supabase` answers it. */
export interface SupabaseConnection {
  connected: boolean;
  accountLabel: string | null;
  oauthAvailable: boolean;
  projects?: SupabaseProjectChoice[];
}

/** The sentence shown when the App Builder itself could not be reached. */
const UNREACHABLE_MESSAGE = 'The App Builder could not be reached. Check your connection and try again.';

/** The fields of an error body that are not details. */
const ERROR_BODY_FIELDS = new Set(['error', 'message', 'statusCode', 'isRetryable', 'reason']);

/**
 * Calls a route and reads its JSON answer.
 * @param url - The route.
 * @param init - The request options; a `json` body is sent as JSON.
 * @returns The value, or the refusal.
 */
async function callRoute<Value>(
  url: string,
  init: { method?: string; json?: unknown } = {},
): Promise<BackendCallResult<Value>> {
  let response: Response;

  try {
    response = await fetch(url, {
      method: init.method ?? 'GET',
      headers: init.json === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
      credentials: 'same-origin',
    });
  } catch {
    return { ok: false, httpStatus: 0, reason: 'network', message: UNREACHABLE_MESSAGE, details: {} };
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok) {
    return { ok: true, value: body as Value };
  }

  const details = Object.fromEntries(Object.entries(body ?? {}).filter(([field]) => !ERROR_BODY_FIELDS.has(field)));

  return {
    ok: false,
    httpStatus: response.status,
    reason: typeof body?.reason === 'string' ? body.reason : null,
    message: typeof body?.message === 'string' ? body.message : 'Something went wrong. Please try again.',
    details,
  };
}

/**
 * The address of a project's backend route.
 * @param projectId - The project id.
 * @param suffix - What follows `/backend`, e.g. `/sign-in`.
 * @returns The path.
 */
function backendPath(projectId: string, suffix = ''): string {
  return `/api/projects/${encodeURIComponent(projectId)}/backend${suffix}`;
}

/**
 * Reads a project's live status.
 * @param projectId - The open project's id.
 * @param gameId - The game ID of its committed settings, when it has one (the server keeps none).
 * @returns The status.
 */
export function fetchBackendStatus(
  projectId: string,
  gameId: string | null,
): Promise<BackendCallResult<BackendStatus>> {
  const query = gameId ? `?gameId=${encodeURIComponent(gameId)}` : '';

  return callRoute<BackendStatus>(`${backendPath(projectId)}${query}`);
}

/**
 * Asks what setup would change.
 * @param projectId - The project id.
 * @param input - The Supabase project, game ID and display name.
 * @returns The plan.
 */
export function planBackendSetup(
  projectId: string,
  input: { supabaseRef: string; gameId: string; gameName: string },
): Promise<BackendCallResult<SetupPlan>> {
  return callRoute<SetupPlan>(backendPath(projectId), { method: 'POST', json: { action: 'plan', ...input } });
}

/**
 * Runs setup.
 * @param projectId - The project id.
 * @param input - The setup input and the answers to its questions.
 * @returns The status after setup.
 */
export function applyBackendSetup(
  projectId: string,
  input: { supabaseRef: string; gameId: string; gameName: string; answers: Record<string, string> },
): Promise<BackendCallResult<BackendStatus>> {
  return callRoute<BackendStatus>(backendPath(projectId), { method: 'POST', json: { action: 'apply', ...input } });
}

/**
 * Any other action of the backend route: `disconnect`, `delete-data`, `rename`.
 * @param projectId - The project id.
 * @param body - The action and its fields.
 * @returns The route's answer.
 */
export function postBackendAction<Value>(
  projectId: string,
  body: { action: 'disconnect' | 'delete-data' | 'rename' } & Record<string, unknown>,
): Promise<BackendCallResult<Value>> {
  return callRoute<Value>(backendPath(projectId), { method: 'POST', json: body });
}

/**
 * An action of the sign-in route: `discord`, `addresses`, `activity-mapping`.
 * @param projectId - The project id.
 * @param body - The action and its fields.
 * @returns The status after the change.
 */
export function postSignInAction(
  projectId: string,
  body: { action: 'discord' | 'addresses' | 'activity-mapping' } & Record<string, unknown>,
): Promise<BackendCallResult<BackendStatus>> {
  return callRoute<BackendStatus>(backendPath(projectId, '/sign-in'), { method: 'POST', json: body });
}

/** Reads this browser session's Supabase connection. */
export function fetchSupabaseConnection(): Promise<BackendCallResult<SupabaseConnection>> {
  return callRoute<SupabaseConnection>('/api/game-backend/supabase');
}

/**
 * Connects with a pasted Supabase personal access token; the server checks it before keeping it.
 * @param token - The token. Sent once, never kept in the page.
 * @returns The connection.
 */
export function connectSupabaseToken(token: string): Promise<BackendCallResult<SupabaseConnection>> {
  return callRoute<SupabaseConnection>('/api/game-backend/supabase', { method: 'POST', json: { token } });
}

/** Forgets this browser session's Supabase access. */
export function disconnectSupabase(): Promise<BackendCallResult<SupabaseConnection>> {
  return callRoute<SupabaseConnection>('/api/game-backend/supabase', { method: 'DELETE' });
}

/**
 * The address that starts Supabase's approval page and comes back here.
 * @param returnTo - The same-site path to come back to.
 * @returns The address.
 */
export function supabaseAuthorizeUrl(returnTo: string): string {
  return `/api/game-backend/supabase/authorize?returnTo=${encodeURIComponent(returnTo)}`;
}

/** Reads the signed-in developer's projects with a backend, and their plan. */
export function fetchBackendProjects(): Promise<BackendCallResult<BackendProjectsAnswer>> {
  return callRoute<BackendProjectsAnswer>('/api/game-backend/projects');
}

/** The settings file's path in the sandbox. */
const SETTINGS_FILE = `${WORK_DIR}/${PROJECT_BACKEND_SETTINGS_PATH}`;

/**
 * Whether a project is the one open in this page's workspace. Any other project is read and written in its folder.
 * @param projectId - The project id.
 * @returns True for the open project.
 */
async function isOpenInWorkspace(projectId: string): Promise<boolean> {
  const { projectId: openProjectId } = await import('~/lib/persistence');

  return openProjectId.get() === projectId;
}

/**
 * The settings file's text in the open workspace.
 * @returns The text, or `null` when the file is missing or has not arrived yet.
 */
async function readWorkspaceSettingsText(): Promise<string | null> {
  // Loaded on use: the workbench store starts the sandbox when imported, which a page without a project never needs.
  const { workbenchStore } = await import('~/lib/stores/workbench');
  const file = workbenchStore.files.get()[SETTINGS_FILE];

  return file?.type === 'file' && !file.isBinary ? file.content : null;
}

/**
 * A project's committed backend settings (`src/config/game-backend.json`): from the workspace when the project is open
 * in this page, else straight from its folder on this computer, which starts no workspace.
 * @param projectId - The project id.
 * @returns The settings; a missing or malformed file reads as empty settings.
 * @throws When the project is not open and its folder cannot be reached: "could not look" is never "no settings".
 */
export async function readProjectBackendSettings(projectId: string): Promise<ProjectBackendSettings> {
  const isOpen = await isOpenInWorkspace(projectId);
  const workspaceText = isOpen ? await readWorkspaceSettingsText() : null;

  if (workspaceText !== null) {
    return parseProjectBackendSettings(workspaceText);
  }

  const { findLocalProjectFolder, FOLDER_NOT_OPEN_MESSAGE } = await import('~/lib/local-project');
  const folder = await findLocalProjectFolder(projectId);

  if (!folder && !isOpen) {
    throw new Error(FOLDER_NOT_OPEN_MESSAGE);
  }

  return parseProjectBackendSettings(await folder?.readText(PROJECT_BACKEND_SETTINGS_PATH));
}

/**
 * Writes a project's backend settings (D38): through the workspace when the project is open in this page, else
 * straight into its folder on this computer. A project open in another tab picks the change up from its folder.
 *
 * Settings built from a status (which never carries the game's simple leaderboards) leave `defaultLeaderboards` `null`;
 * the file's own list is then kept, so no panel action erases boards the developer listed. Pass a list, `[]`
 * included, to change it.
 * @param projectId - The project id.
 * @param settings - The settings, as the status answered them.
 * @throws When the file cannot be written.
 */
export async function saveProjectBackendSettings(projectId: string, settings: ProjectBackendSettings): Promise<void> {
  const defaultLeaderboards =
    settings.defaultLeaderboards ?? (await readProjectBackendSettings(projectId)).defaultLeaderboards;
  const settingsText = formatProjectBackendSettings({ ...settings, defaultLeaderboards });

  if (await isOpenInWorkspace(projectId)) {
    const { workbenchStore } = await import('~/lib/stores/workbench');

    await workbenchStore.createFile(SETTINGS_FILE, settingsText);
    await workbenchStore.saveFile(SETTINGS_FILE);

    return;
  }

  const { findLocalProjectFolder, FOLDER_NOT_OPEN_MESSAGE } = await import('~/lib/local-project');
  const { queueProjectWrite } = await import('~/lib/local-project/write-queue');
  const folder = await findLocalProjectFolder(projectId);

  if (!folder) {
    throw new Error(FOLDER_NOT_OPEN_MESSAGE);
  }

  await queueProjectWrite(folder, () => folder.writeFile(PROJECT_BACKEND_SETTINGS_PATH, settingsText));
}

/**
 * Saves the settings after a panel action the server already carried out, so a file that cannot be written is said
 * on screen instead of leaving the panel busy.
 * @param projectId - The project id.
 * @param settings - The settings to write.
 * @returns What to show, or `null` when the file was written.
 */
export async function savePanelSettings(
  projectId: string,
  settings: ProjectBackendSettings,
): Promise<BackendCallRefusal | null> {
  try {
    await saveProjectBackendSettings(projectId, settings);

    return null;
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);

    return {
      ok: false,
      httpStatus: 0,
      reason: 'settings_not_saved',
      message: `The change was made, but ${PROJECT_BACKEND_SETTINGS_PATH} could not be saved. ${cause}`,
      details: {},
    };
  }
}
