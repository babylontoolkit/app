/**
 * The caller's projects that have a Game Backend, and their plan state (supabase-game-backend T5, T6).
 *
 *   GET /api/game-backend/projects → { projects: { projectId, supabaseRef }[], plan }
 *
 * Read by the Settings tab, the project list's *Backend* label and the header notice. Only the caller's own
 * project rows are listed; a deleted project has no row, and the browser names each one from its local list.
 * Nothing here reaches Supabase, except while a plan notice is open: then the paying players of every backend are
 * counted with the developer's Supabase access from this browser (`payingPlayerReaderOf`).
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { payingPlayerReaderOf, readBackendPlanState } from '~/lib/.server/game-backend/notices';
import { isPlatformBackend } from '~/lib/.server/game-backend/separation';
import { getProjectStore } from '~/lib/.server/projects/store';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import type { BackendProjectEntry, BackendProjectsAnswer } from '~/lib/game-backend/project-settings';

/**
 * GET: the caller's projects with a backend.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    const projects = await getProjectStore(context).listByUser(user.id);
    const withBackend: BackendProjectEntry[] = projects
      .filter((project) => project.gameBackendRef && !isPlatformBackend(project.gameBackendRef, context))
      .map((project) => ({ projectId: project.id, supabaseRef: project.gameBackendRef ?? '' }));
    const reader = payingPlayerReaderOf(request, context);
    const answer: BackendProjectsAnswer = {
      projects: withBackend,
      plan: await readBackendPlanState(user.id, context, Date.now(), reader),
    };
    const response = json(answer);
    const renewedCookie = reader.setCookie();

    if (renewedCookie) {
      response.headers.append('Set-Cookie', renewedCookie);
    }

    return response;
  } catch (error) {
    return errorResponse(error);
  }
}
