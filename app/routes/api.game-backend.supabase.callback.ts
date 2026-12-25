/**
 * Where Supabase sends the developer back after **Connect with Supabase** (supabase-game-backend T1, D31).
 *
 *   GET /api/game-backend/supabase/callback?code&state → sets `cwx_sb_access`, clears `cwx_sb_oauth`, 302 to `returnTo`
 *
 * The `state` must match the one in `cwx_sb_oauth`, or nothing is kept. Any refusal (a declined approval, a
 * mismatched or expired state, a refused code) returns the developer to `returnTo` with
 * `?supabaseAccess=denied|failed`, never to a JSON page. `returnTo` is the page that closes the window the approval
 * runs in, and so is the fallback when the state is lost. No token ever appears in a URL or a log.
 */
import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { errorResponse } from '~/lib/.server/http';
import { SUPABASE_CONNECTED_PATH, SUPABASE_OUTCOME_PARAMETER } from '~/lib/game-backend/supabase-connect-window';
import { accountLabelFromOrganizations, ManagementApi } from '~/lib/.server/game-backend/management-api';
import {
  clearOAuthPending,
  exchangeOAuthCode,
  readOAuthPending,
  SUPABASE_OAUTH_CALLBACK_PATH,
  writeSupabaseAccess,
  type SupabaseAccess,
} from '~/lib/.server/game-backend/supabase-access';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.access');

/**
 * A redirect to a same-site path, carrying `Set-Cookie` headers.
 * @param path - The same-site path (already passed through `safeRedirect`).
 * @param cookies - `Set-Cookie` values to send.
 * @param outcome - `denied` or `failed` when the connection did not happen.
 * @returns The 302 response.
 */
function redirectTo(path: string, cookies: string[], outcome?: 'denied' | 'failed'): Response {
  const headers = new Headers();
  const location = outcome ? `${path}${path.includes('?') ? '&' : '?'}${SUPABASE_OUTCOME_PARAMETER}=${outcome}` : path;

  headers.set('Location', location);

  for (const cookie of cookies) {
    headers.append('Set-Cookie', cookie);
  }

  return new Response(null, { status: 302, headers });
}

/** GET: checks the state, exchanges the code, keeps the access and returns the developer. */
export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireVerifiedUser(request, context);

    const url = new URL(request.url);
    const pending = await readOAuthPending(request, context);
    const returnTo = pending?.returnTo ?? SUPABASE_CONNECTED_PATH;
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');

    if (!pending || !state || state !== pending.state) {
      logger.warn('Supabase OAuth callback refused: missing or mismatched state.');
      return redirectTo(returnTo, [clearOAuthPending()], 'failed');
    }

    if (!code) {
      return redirectTo(returnTo, [clearOAuthPending()], 'denied');
    }

    const redirectUri = `${url.origin}${SUPABASE_OAUTH_CALLBACK_PATH}`;
    const tokens = await exchangeOAuthCode(code, pending.verifier, redirectUri, context).catch(() => null);

    if (!tokens) {
      return redirectTo(returnTo, [clearOAuthPending()], 'failed');
    }

    const access: SupabaseAccess = { kind: 'oauth', ...tokens, accountLabel: '' };

    // The label is cosmetic: an approval Supabase just granted is kept even if the organisations cannot be read.
    const organizations = await new ManagementApi(access, context).listOrganizations().catch(() => []);
    const labelled: SupabaseAccess = { ...access, accountLabel: accountLabelFromOrganizations(organizations) };

    return redirectTo(returnTo, [await writeSupabaseAccess(labelled, context), clearOAuthPending()]);
  } catch (error) {
    return errorResponse(error);
  }
}
