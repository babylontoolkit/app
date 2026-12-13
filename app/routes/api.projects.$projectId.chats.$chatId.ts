/**
 * Forget one conversation on the server: `DELETE /api/projects/:projectId/chats/:chatId` (SPEC §4.5.6).
 *
 * The conversation itself is a file in the project's folder, which the browser deletes after this answers.
 * What we hold is its AI session and what that session has cost, so the session is settled first: the row
 * removed here is the only record of both.
 *
 * Both ids are values the caller chose. A project or a chat that is not the caller's is a 404, as is a chat
 * the AI never answered, which has no row. The browser treats a 404 as "nothing to forget here".
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { assertDeleteSettled, settleBeforeDelete } from '~/lib/.server/agent-managed/delete-settle';
import { errorResponse } from '~/lib/.server/http';
import { getChatIndex } from '~/lib/.server/projects/chat-index';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { deleteOldChatCopy } from '~/lib/.server/projects/purge';
import { requireUser } from '~/lib/.server/supabase/auth';
import { isServerChatId } from '~/lib/persistence/chat-id';

const refuse = (message: string, statusCode: number) =>
  json({ error: true, message, statusCode, isRetryable: false }, { status: statusCode });

/**
 * Settle the chat's AI session, then forget the chat.
 * @returns 503 with `isRetryable` when its cost could not be confirmed; nothing is deleted then.
 */
export async function action({ request, params, context }: ActionFunctionArgs) {
  try {
    if (request.method !== 'DELETE') {
      return refuse(`Cannot ${request.method} a chat.`, 405);
    }

    const user = await requireUser(request, context);
    const project = await requireOwnedProject(user, params.projectId!, context);
    const chatId = params.chatId!;

    if (!isServerChatId(chatId)) {
      return refuse('Not a chat id.', 400);
    }

    const row = await getChatIndex(context).get(chatId);

    if (row?.projectId !== project.id) {
      return refuse('This conversation does not exist.', 404);
    }

    assertDeleteSettled(
      await settleBeforeDelete({ userId: user.id, projectId: project.id, chatIds: [chatId], context }),
      'Deleting this chat',
    );

    // The row goes last: it is what makes a failed delete possible to repeat.
    await deleteOldChatCopy(project.id, chatId, context);
    await getChatIndex(context).remove(chatId);

    return json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
