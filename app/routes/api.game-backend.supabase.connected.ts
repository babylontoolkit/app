/**
 * Where the **Connect with Supabase** window ends (SPEC §4.15).
 *
 *   GET /api/game-backend/supabase/connected                               → tells the App Builder it is connected
 *   GET /api/game-backend/supabase/connected?supabaseAccess=denied|failed  → tells it that it is not
 *
 * Both answer a page that closes itself, to a signed-in developer only. It holds no token: the panel asks the server
 * for the connection when it hears from this page.
 */
import type { LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { errorResponse } from '~/lib/.server/http';
import { supabaseConnectedAnswer } from '~/lib/.server/game-backend/connected-page';
import { SUPABASE_OUTCOME_PARAMETER, supabaseConnectOutcomeOf } from '~/lib/game-backend/supabase-connect-window';

/** GET: the page that hands the outcome over, for the signed-in developer the window belongs to. */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
  try {
    await requireVerifiedUser(request, context);

    const requested = new URL(request.url).searchParams.get(SUPABASE_OUTCOME_PARAMETER);

    if (requested === null) {
      return supabaseConnectedAnswer('connected');
    }

    return supabaseConnectedAnswer(supabaseConnectOutcomeOf(requested) ?? 'failed');
  } catch (error) {
    return errorResponse(error);
  }
}
