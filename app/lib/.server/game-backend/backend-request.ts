/**
 * The shared guard of every `/api/projects/:projectId/backend*` route (supabase-game-backend T5).
 *
 * In order: a signed-in, verified owner (`requireVerifiedUser`, then `requireOwnedProject`, which answers 404
 * for someone else's or a deleted project); the developer's Supabase access from the session cookie; for a
 * change, an active plan; then one Management API client. The platform's own Supabase project is refused
 * before any request (SPEC §4.15).
 *
 * Refusals the panel acts on are `BackendRefusal`s: our own sentence and a machine-readable `reason`, never a
 * request body, SQL text, token or key.
 */
import { json } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import type { Project } from '~/lib/.server/projects/types';
import { requireVerifiedUser, type AuthUser } from '~/lib/.server/supabase/auth';
import { PlanRequiredError, PlanUnavailableError, PlatformProjectError } from '~/lib/.server/game-backend/errors';
import { ManagementApi } from '~/lib/.server/game-backend/management-api';
import { checkPlanAccess } from '~/lib/.server/game-backend/plan-access';
import { isPlatformBackend } from '~/lib/.server/game-backend/separation';
import { requireSupabaseAccess, type SupabaseAccess } from '~/lib/.server/game-backend/supabase-access';

/** What a backend route's arguments carry (the Remix loader / action arguments). */
export interface BackendRouteArgs {
  request: Request;
  params: { projectId?: string };
  context: unknown;

  /** The owner and project the route already resolved with its own two walls; resolved here when absent. */
  owner?: BackendProject;
}

/** A signed-in owner and their project, before any Supabase access is needed. */
export interface BackendProject {
  user: AuthUser;
  project: Project;
}

/** The shared guard's answer: who asks, for which project, with which Supabase access. */
export interface BackendRequest extends BackendProject {
  access: SupabaseAccess;

  /** Cookie to set when the OAuth token was refreshed. */
  setCookie: string | null;
  api: ManagementApi;

  /** The App Builder's own origin for this request (the preview's address; the function's `CODEWRX_APP_URL`). */
  appUrl: string;
}

/**
 * A refusal a backend route answers with its own sentence and `reason` (and, for a question, its details).
 * `errorResponse` would hide the sentence (it is not in `SAFE_ERRORS`), so `backendErrorResponse` answers it.
 */
export class BackendRefusal extends Error {
  readonly name = 'BackendRefusal';

  /**
   * @param statusCode - The HTTP status, e.g. 409.
   * @param reason - The machine-readable cause, e.g. `setup_question`.
   * @param message - The sentence the panel may show.
   * @param details - Extra fields for the body (never a secret), e.g. `{ questions }`.
   */
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/**
 * Turns any error of a backend route into its JSON answer: a `BackendRefusal` keeps its sentence and details,
 * everything else goes through the app's `errorResponse`.
 * @param error - What the route threw.
 * @returns The response.
 */
export function backendErrorResponse(error: unknown): Response {
  if (!(error instanceof BackendRefusal)) {
    return errorResponse(error);
  }

  return json(
    {
      error: true,
      message: error.message,
      statusCode: error.statusCode,
      isRetryable: false,
      reason: error.reason,
      ...error.details,
    },
    { status: error.statusCode },
  );
}

/**
 * The signed-in, verified owner of the project in the address. Needs no Supabase access, so a project without
 * a backend can still be read.
 * @param args - The route arguments.
 * @returns The user and the project.
 * @throws NotFoundError (404) for someone else's or a deleted project; UnauthorizedError (401) when signed out.
 */
export async function requireBackendProject(args: BackendRouteArgs): Promise<BackendProject> {
  const user = await requireVerifiedUser(args.request, args.context);
  const project = await requireOwnedProject(user, args.params.projectId ?? '', args.context);

  return { user, project };
}

/**
 * Refuses a change without an active plan (D58).
 * @param userId - The signed-in account.
 * @param context - The Remix load context.
 * @throws PlanRequiredError (403 `plan_required`) or PlanUnavailableError (503 `plan_unavailable`).
 */
async function requireActivePlan(userId: string, context: unknown): Promise<void> {
  const access = await checkPlanAccess(userId, context);

  if (access === 'not_subscribed') {
    throw new PlanRequiredError();
  }

  if (access === 'unavailable') {
    throw new PlanUnavailableError();
  }
}

/**
 * Signed-in owner + Supabase access + (for `change`) an active plan.
 * @param args - The route arguments.
 * @param mode - `view` reads; `change` also needs an active plan.
 * @returns The request's user, project, access and Management API client.
 * @throws NotFoundError (404) for someone else's or a deleted project, SupabaseAccessRequiredError (401),
 *   PlanRequiredError (403 `plan_required`), PlatformProjectError (403 `platform_project`).
 */
export async function requireBackendRequest(args: BackendRouteArgs, mode: 'view' | 'change'): Promise<BackendRequest> {
  const { user, project } = args.owner ?? (await requireBackendProject(args));

  if (project.gameBackendRef && isPlatformBackend(project.gameBackendRef, args.context)) {
    throw new PlatformProjectError();
  }

  const { access, setCookie } = await requireSupabaseAccess(args.request, args.context);

  if (mode === 'change') {
    await requireActivePlan(user.id, args.context);
  }

  return {
    user,
    project,
    access,
    setCookie,
    api: new ManagementApi(access, args.context),
    appUrl: appUrlForRequest(args.request, args.context),
  };
}

/**
 * Adds the refreshed access cookie to an answer, when the guard renewed it.
 * @param response - The route's answer.
 * @param backend - The guard's answer.
 * @returns The same response.
 */
export function withAccessCookie(response: Response, backend: Pick<BackendRequest, 'setCookie'>): Response {
  if (backend.setCookie) {
    response.headers.append('Set-Cookie', backend.setCookie);
  }

  return response;
}

/**
 * The project's Supabase ref, or a refusal when the project has no backend yet.
 * @param project - The project row.
 * @returns The ref.
 * @throws BackendRefusal (409 `not_set_up`).
 */
export function requireBackendRef(project: Project): string {
  if (!project.gameBackendRef) {
    throw new BackendRefusal(409, 'not_set_up', 'This project has no backend yet. Set one up first.');
  }

  return project.gameBackendRef;
}

/**
 * The address of a developer's Supabase project.
 * @param projectRef - The project ref.
 * @returns `https://<ref>.supabase.co`.
 */
export function supabaseUrlOf(projectRef: string): string {
  return `https://${projectRef}.supabase.co`;
}

/**
 * The address of the kit's `codewrx` Edge Function in a developer's Supabase project.
 * @param projectRef - The project ref.
 * @returns `https://<ref>.supabase.co/functions/v1/codewrx`.
 */
export function functionUrlOf(projectRef: string): string {
  return `${supabaseUrlOf(projectRef)}/functions/v1/codewrx`;
}

/** The longest text `sqlLiteral` quotes, in characters. */
const MAXIMUM_SQL_LITERAL_LENGTH = 4096;

/**
 * Quotes a value as a SQL string literal for the Management API's query endpoint, which takes no parameters.
 * Single quotes are doubled (Postgres runs with `standard_conforming_strings` on, so a backslash is plain text).
 * @param value - The text.
 * @returns The literal, e.g. `'Kart''s game'`.
 * @throws BackendRefusal (400 `invalid_request`) for a NUL character or text that is too long.
 */
export function sqlLiteral(value: string): string {
  if (value.includes('\u0000') || value.length > MAXIMUM_SQL_LITERAL_LENGTH) {
    throw new BackendRefusal(400, 'invalid_request', 'That text cannot be stored.');
  }

  return `'${value.replace(/'/g, "''")}'`;
}
