/**
 * Record one WebContainer session (webcontainers-all-templates T3, decision D5).
 *
 *   POST /api/sandbox/webcontainer-session  { projectId }  → 200 { recorded: true }
 *
 * StackBlitz licenses WebContainers per session, so a WebContainer build counts them: the client's
 * recorder (`~/lib/sandbox/webcontainer-session.ts`) posts here once per (boot, project), and the
 * Admin usage report sums the rows per day and per month.
 *
 * The same wall as `api.sandbox.session.ts` — `requireVerifiedUser` — because the row is attributed
 * to the caller and lands in a licence report: an anonymous or unverified caller writes nothing. The
 * user id comes from the session, never from the body. The caller never waits on this route (the
 * recorder is fire-and-forget), so a failed write is an honest error response, not a blocked boot.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { getWebContainerSessionStore } from '~/lib/.server/sandbox/webcontainer-session-store';
import { errorResponse } from '~/lib/.server/http';

/** Longest project id accepted. Real ids are far shorter; this only bounds what a caller can store. */
const MAX_PROJECT_ID_LENGTH = 200;

/**
 * Appends one session row for the signed-in, verified user.
 *
 * @returns 200 when recorded, 400 without a usable `projectId`, 401 signed out, 403 unverified, 405 on a non-POST.
 */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  try {
    if (request.method !== 'POST') {
      return json({ error: 'Method not allowed' }, { status: 405 });
    }

    const user = await requireVerifiedUser(request, context);

    const body = (await request.json().catch(() => ({}))) as { projectId?: unknown };
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';

    if (!projectId || projectId.length > MAX_PROJECT_ID_LENGTH) {
      return json({ error: 'A projectId is required to record a WebContainer session.' }, { status: 400 });
    }

    await getWebContainerSessionStore(context).append({ userId: user.id, projectId, bootedAt: Date.now() });

    return json({ recorded: true });
  } catch (error) {
    return errorResponse(error);
  }
}
