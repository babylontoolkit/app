/**
 * The reply a user missed, rebuilt from the chat's session (local-project-creator T2).
 *
 *   GET /api/agent/managed/reply?projectId=…&chatId=…  → ManagedReplyResponse
 *
 * A chat reopened with a question and no answer asks this: the turn may have finished with the tab closed. Two
 * walls — a verified session, then project ownership (404-not-403) — and the chat must belong to that project.
 * It writes nothing and charges nothing. A session that cannot be read right now is a retryable 503, never `none`.
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { recoverManagedReply } from '~/lib/.server/agent-managed/reply-recovery';
import type { ManagedReplyResponse } from '~/lib/.server/agent-managed/reply-types';
import { errorResponse } from '~/lib/.server/http';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';

/**
 * Answer with the chat's last reply.
 * @param args - The Remix loader arguments; the query names the project and the chat.
 * @returns A `ManagedReplyResponse`, or the shared error shape.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    const query = new URL(request.url).searchParams;
    const project = await requireOwnedProject(user, query.get('projectId') ?? '', context);
    const reply: ManagedReplyResponse = await recoverManagedReply({
      projectId: project.id,
      userId: user.id,
      chatId: query.get('chatId'),
      context,
    });

    return json(reply, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
