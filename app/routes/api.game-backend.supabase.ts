/**
 * The developer's Supabase connection for this browser session (supabase-game-backend T1, D31).
 *
 *   GET    /api/game-backend/supabase            → { connected, accountLabel, oauthAvailable, projects? }
 *   POST   /api/game-backend/supabase  { token } → checks the pasted personal access token, then keeps it
 *   DELETE /api/game-backend/supabase            → forgets the access
 *
 * The access lives only in the encrypted `cwx_sb_access` cookie; no answer ever carries the token. The
 * platform's own Supabase project is never listed (SPEC §4.15). A verified session is the wall: every call
 * here reaches out to Supabase.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { errorResponse } from '~/lib/.server/http';
import { isPlatformBackend } from '~/lib/.server/game-backend/separation';
import { ManagementApiError } from '~/lib/.server/game-backend/errors';
import {
  accountLabelFromOrganizations,
  ManagementApi,
  type SupabaseProjectSummary,
} from '~/lib/.server/game-backend/management-api';
import {
  clearSupabaseAccess,
  isOAuthConfigured,
  readSupabaseAccess,
  writeSupabaseAccess,
  type SupabaseAccess,
} from '~/lib/.server/game-backend/supabase-access';

/** What the panel learns about the connection; never the token. */
interface ConnectionAnswer {
  connected: boolean;
  accountLabel: string | null;
  oauthAvailable: boolean;
  projects?: SupabaseProjectSummary[];
}

/** The body of a POST. */
interface PasteTokenBody {
  token?: unknown;
}

/**
 * Lists the access's projects without the platform's own.
 * @param api - The Management API for the access.
 * @param context - The Remix load context.
 * @returns The projects the developer may pick.
 */
async function listGameProjects(api: ManagementApi, context: unknown): Promise<SupabaseProjectSummary[]> {
  const projects = await api.listProjects();

  return projects.filter((project) => !isPlatformBackend(project.ref, context));
}

/**
 * Builds a JSON response that may carry `Set-Cookie`.
 * @param answer - The body.
 * @param setCookie - A cookie to set or clear, if any.
 * @param status - The HTTP status.
 * @returns The response.
 */
function answerWith(answer: object, setCookie: string | null, status = 200): Response {
  return json(answer, { status, headers: setCookie ? { 'Set-Cookie': setCookie } : {} });
}

/**
 * GET: whether this browser session holds Supabase access, and its projects when it does.
 * An access Supabase no longer accepts is forgotten and reported as not connected.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireVerifiedUser(request, context);

    const oauthAvailable = isOAuthConfigured(context);
    const disconnected: ConnectionAnswer = { connected: false, accountLabel: null, oauthAvailable };
    const found = await readSupabaseAccess(request, context);

    if (!found) {
      return answerWith(disconnected, null);
    }

    try {
      const projects = await listGameProjects(new ManagementApi(found.access, context), context);
      const answer: ConnectionAnswer = {
        connected: true,
        accountLabel: found.access.accountLabel,
        oauthAvailable,
        projects,
      };

      return answerWith(answer, found.setCookie);
    } catch (error) {
      if (error instanceof ManagementApiError && error.reason === 'unauthorized') {
        return answerWith(disconnected, clearSupabaseAccess());
      }

      throw error;
    }
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * POST checks a pasted personal access token with Supabase before keeping it; DELETE forgets the access.
 */
export async function action({ request, context }: ActionFunctionArgs) {
  try {
    await requireVerifiedUser(request, context);

    if (request.method === 'DELETE') {
      return answerWith(
        { connected: false, accountLabel: null, oauthAvailable: isOAuthConfigured(context) },
        clearSupabaseAccess(),
      );
    }

    if (request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    return await keepPastedToken(request, context);
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Checks a pasted token with `listProjects()` and keeps it when Supabase accepts it.
 * @param request - The POST request carrying `{ token }`.
 * @param context - The Remix load context.
 * @returns The connection answer with `Set-Cookie`, or 401 `token_refused` with no cookie.
 */
async function keepPastedToken(request: Request, context: unknown): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as PasteTokenBody;
  const token = typeof body.token === 'string' ? body.token.trim() : '';

  if (token.length === 0) {
    return json(
      { error: true, message: 'Paste a Supabase access token.', reason: 'token_missing', statusCode: 400 },
      { status: 400 },
    );
  }

  const candidate: SupabaseAccess = {
    kind: 'token',
    accessToken: token,
    refreshToken: null,
    expiresAt: null,
    accountLabel: '',
  };
  const api = new ManagementApi(candidate, context);
  let projects: SupabaseProjectSummary[];

  try {
    projects = await listGameProjects(api, context);
  } catch (error) {
    if (error instanceof ManagementApiError && error.reason === 'unauthorized') {
      return json(
        { error: true, message: 'Supabase did not accept that token.', reason: 'token_refused', statusCode: 401 },
        { status: 401 },
      );
    }

    throw error;
  }

  const access: SupabaseAccess = {
    ...candidate,
    accountLabel: accountLabelFromOrganizations(await api.listOrganizations()),
  };
  const answer: ConnectionAnswer = {
    connected: true,
    accountLabel: access.accountLabel,
    oauthAvailable: isOAuthConfigured(context),
    projects,
  };

  return answerWith(answer, await writeSupabaseAccess(access, context));
}
