/**
 * Media task status — the client's poll target (SPEC §4.16).
 *
 *   GET  /api/projects/:id/media/:taskId → { task }   — asks KIE once when still pending
 *   POST /api/projects/:id/media/:taskId { action: 'delivered' } → { ok }
 *        — the browser checked that the file is saved on the user's side; the server forgets the prompt
 *
 * Polling is client-driven on purpose: a Kling render can take 10+ minutes, and holding a server
 * request (or worse, an LLM generation) open for that is exactly what §4.16's async-enqueue design
 * exists to avoid. Each poll advances the record at most one state; the failure transition refunds
 * exactly once (`pollMediaTask`'s per-task serialisation + the `refunded` latch).
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { requireOwnedProject } from '~/lib/.server/projects/ownership';
import { errorResponse } from '~/lib/.server/http';
import { getObjectStore } from '~/lib/.server/storage';
import { mediaBaseUrlFor, requireMediaKey } from '~/lib/.server/agent/config';
import { mediaProviderFor } from '~/lib/.server/media/provider';
import { confirmMediaDelivery, pollMediaTask } from '~/lib/.server/media/service';
import { keepAlive } from '~/lib/.server/runtime/keep-alive';

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  try {
    const user = await requireVerifiedUser(request, context);
    await requireOwnedProject(user, params.projectId!, context);

    /* Kept alive (no-unbilled-usage D1): a poll can settle a task — refund a failure, record a delivery. */
    const task = await keepAlive(
      context,
      pollMediaTask({
        projectId: params.projectId!,
        taskId: params.taskId!,

        /*
         * 🔴 Resolved from the RECORD, not from `MEDIA_PROVIDER`. A poll must reach the gateway that
         * issued the task id — an operator flipping the switch mid-render would otherwise strand every
         * render in flight and eventually refund art that succeeded.
         */
        resolveProvider: (name) =>
          mediaProviderFor(name, requireMediaKey(name, context), mediaBaseUrlFor(name, context)),
        objectStore: getObjectStore(context),
        context,
      }),
      'media poll',
    );

    if (!task) {
      // 404-not-403 everywhere an id could probe someone else's data (§4.5.3).
      return json({ error: true, message: 'No such media task.' }, { status: 404 });
    }

    return json({ task });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  try {
    if (request.method !== 'POST') {
      return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
    }

    const user = await requireVerifiedUser(request, context);
    await requireOwnedProject(user, params.projectId!, context);

    const body = await request.json<{ action?: string }>().catch(() => null);

    if (body?.action !== 'delivered') {
      return json({ error: true, message: `Unknown action: ${String(body?.action)}` }, { status: 400 });
    }

    const outcome = await keepAlive(
      context,
      confirmMediaDelivery({
        projectId: params.projectId!,
        taskId: params.taskId!,
        objectStore: getObjectStore(context),
      }),
      'media delivered',
    );

    if (!outcome) {
      return json({ error: true, message: 'No such media task.' }, { status: 404 });
    }

    if (outcome.state === 'not-ready') {
      return json(
        { error: true, message: `The render is ${outcome.status}; there is no file to have saved yet.` },
        { status: 409 },
      );
    }

    return json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
