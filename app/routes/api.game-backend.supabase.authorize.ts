/**
 * Starts **Connect with Supabase** (supabase-game-backend T1, D31): a redirect to Supabase's approval page.
 *
 *   GET /api/game-backend/supabase/authorize?returnTo=/path → 302 to Supabase, or 404 when OAuth is not configured
 *
 * PKCE: a random verifier stays in the short-lived encrypted `cwx_sb_oauth` cookie (`Max-Age=600`) with a random
 * `state` and the same-site `returnTo`; only its SHA-256 (the challenge) leaves the server. The callback checks the
 * state and exchanges the code.
 */
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';
import { errorResponse } from '~/lib/.server/http';
import { env } from '~/lib/.server/env';
import { safeRedirect } from '~/lib/auth/safe-redirect';
import {
  isOAuthConfigured,
  SUPABASE_OAUTH_AUTHORIZE_URL,
  SUPABASE_OAUTH_CALLBACK_PATH,
  toBase64Url,
  writeOAuthPending,
} from '~/lib/.server/game-backend/supabase-access';

/** Random bytes in the PKCE code verifier. */
const VERIFIER_BYTES = 32;

/** Random bytes in the OAuth `state`. */
const STATE_BYTES = 16;

/**
 * Makes a random base64url string.
 * @param byteCount - How many random bytes to encode.
 * @returns The encoded random value.
 */
function randomToken(byteCount: number): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

/**
 * The PKCE S256 challenge of a verifier.
 * @param verifier - The code verifier.
 * @returns `base64url(SHA-256(verifier))`.
 */
async function codeChallengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));

  return toBase64Url(new Uint8Array(digest));
}

/** GET: redirects to Supabase's approval page with a fresh PKCE challenge and state. */
export async function loader({ request, context }: LoaderFunctionArgs) {
  try {
    await requireVerifiedUser(request, context);

    if (!isOAuthConfigured(context)) {
      return json({ error: true, message: 'Supabase sign-in is not set up here.', statusCode: 404 }, { status: 404 });
    }

    const url = new URL(request.url);
    const verifier = randomToken(VERIFIER_BYTES);
    const state = randomToken(STATE_BYTES);
    const returnTo = safeRedirect(url.searchParams.get('returnTo'));
    const authorizeUrl = new URL(SUPABASE_OAUTH_AUTHORIZE_URL);

    authorizeUrl.search = new URLSearchParams({
      client_id: env(context, 'SUPABASE_OAUTH_CLIENT_ID') ?? '',
      redirect_uri: `${url.origin}${SUPABASE_OAUTH_CALLBACK_PATH}`,
      response_type: 'code',
      code_challenge: await codeChallengeOf(verifier),
      code_challenge_method: 'S256',
      state,
    }).toString();

    return new Response(null, {
      status: 302,
      headers: {
        Location: authorizeUrl.toString(),
        'Set-Cookie': await writeOAuthPending({ verifier, state, returnTo }, context),
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
