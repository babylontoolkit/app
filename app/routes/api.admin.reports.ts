/**
 * Abuse-report queue (SPEC §4.10, §5).
 *
 *   GET  /api/admin/reports                       → open reports on shared games
 *   POST /api/admin/reports  { id, action }       → resolve one (take the game down, or dismiss)
 *
 * Admin-only. Reports arrive from the report page linked in our Gallery (`/report/:shareId`, which posts to
 * `/api/play/:shareId/report`, anonymous allowed); this is where they are actioned. `unpublish` is a staff removal: the game is gone for good and
 * its owner cannot publish it again (`removeGameByStaff`). `dismiss` clears the report. Both mark the report
 * resolved so the queue stays the ACTIONABLE set.
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireAdmin } from '~/lib/.server/supabase/auth';
import { getReport, listOpenReports, resolveReport } from '~/lib/.server/share/reports';
import { removeGameByStaff } from '~/lib/.server/share/publish';
import { errorResponse } from '~/lib/.server/http';

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireAdmin(request, context);

    return json({ reports: await listOpenReports(context) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const body = await request.json<{ id: string; action: 'unpublish' | 'dismiss' }>();

    if (!body.id || (body.action !== 'unpublish' && body.action !== 'dismiss')) {
      return json({ error: true, message: 'Need a report id and action (unpublish|dismiss).' }, { status: 400 });
    }

    if (body.action === 'unpublish') {
      const report = await getReport(body.id, context);

      if (!report) {
        return json({ error: true, message: 'That report does not exist.' }, { status: 404 });
      }

      await removeGameByStaff(report.shareId, context);
    }

    await resolveReport(body.id, body.action === 'unpublish' ? 'actioned' : 'dismissed', context);

    return json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
