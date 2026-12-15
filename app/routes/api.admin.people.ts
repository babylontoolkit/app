/**
 * Find a person (SPEC §4.10).
 *
 *   GET /api/admin/people?email=   → the account with its balance, plan, purchases and activity, or 404
 *
 * Admin-only. Credits are changed through `/api/admin/credits`.
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { errorResponse } from '~/lib/.server/http';
import { readPerson } from '~/lib/.server/payments/admin-view';
import { requireAdmin } from '~/lib/.server/supabase/auth';

export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireAdmin(request, context);

    const person = await readPerson(new URL(request.url).searchParams.get('email') ?? '', context);

    if (!person) {
      return json({ error: true, message: 'There is no account with this email address.' }, { status: 404 });
    }

    return json({ person });
  } catch (error) {
    return errorResponse(error);
  }
}
