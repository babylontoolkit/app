/**
 * Authentication (SPEC §4.5.1).
 *
 * Supabase Auth owns password hashing, token issuance and refresh, OAuth handshakes, and reset flows.
 * We never store a password, and we never mint a token — this route is a thin, skinned front door
 * onto their machinery.
 *
 * The refreshed-session cookies Supabase produces MUST ride back on the response, or the user is
 * silently signed out mid-session; `client.headers` carries them and every branch below returns them.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { createScopedLogger } from '~/utils/logger';
import { createRequestClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { errorResponse } from '~/lib/.server/http';
import { appUrlForRequest } from '~/lib/.server/platform-urls';
import { getMonitor, FUNNEL_EVENTS } from '~/lib/.server/monitoring';
import { requireUser } from '~/lib/.server/supabase/auth';
import { CLOSED_BETA_SIGNUP_MESSAGE, isEmailAllowed } from '~/lib/.server/access/whitelist';
import { readWhitelistState } from '~/lib/.server/access/whitelist-store';
import { isSignInProvider, isSignInProviderOff } from '~/lib/.server/supabase/sign-in-providers';
import { getUserRateLimitStore, type UserRateLimitRule } from '~/lib/.server/security/user-rate-limit';
import { describeAuthProblem, toAuthProblem } from '~/lib/auth/auth-problem';
import { safeRedirect, passwordProblem } from '~/lib/auth/safe-redirect';

const logger = createScopedLogger('api.auth');

type Intent =
  | 'signin'
  | 'signup'
  | 'signout'
  | 'signout-everywhere'
  | 'oauth'
  | 'reset'
  | 'resend'
  | 'update-password'
  | 'update-profile'
  | 'change-email';

/**
 * One confirmation email a minute for an address, and one email change a minute for an account.
 *
 * Supabase has the same limit, but only for addresses it really sends to. Its refusal alone would tell a
 * stranger which addresses have an account, so ours comes first and counts every address.
 */
const ACCOUNT_EMAIL_RATE_LIMIT: UserRateLimitRule = { windowMs: 60_000, max: 1 };

const TOO_SOON_MESSAGE = 'Please wait a minute before asking for another email.';

/** The same for a new address and for one that has an account, so it does not say which of the two it is. */
const SIGNUP_ANSWER =
  'Check your inbox to confirm your email. If you already have an account with this address, sign in or reset your password instead.';

const CHANGE_EMAIL_ANSWER = 'We sent a link to both addresses. Your email changes when you have opened both.';

const ADDRESS_TAKEN_CODES: ReadonlySet<string> = new Set(['user_already_exists', 'email_exists']);

const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+$/;

const PROVIDER_OFF_MESSAGE = {
  google: 'Signing in with Google is not set up on this server. Use your email and password instead.',
  github: 'Signing in with GitHub is not set up on this server. Use your email and password instead.',
} as const;

const MAX_DISPLAY_NAME_LENGTH = 50;
const FORBIDDEN_IN_DISPLAY_NAME = /[\p{Cc}<>]/u;

/** The part of a Supabase auth error the decisions here are made from. */
interface AuthFailure {
  code?: string;
  status?: number;
  message: string;
}

function isRateLimited(error: AuthFailure): boolean {
  return error.status === 429 || Boolean(error.code?.includes('rate_limit'));
}

/** Supabase's limit for one address, as opposed to the one for the whole project, when nothing was sent. */
function wasJustEmailed(error: AuthFailure): boolean {
  return isRateLimited(error) && /for security purposes/i.test(error.message);
}

/** Counts one account email for an address or an account, and says whether it may be sent. */
async function mayEmailAgain(key: string): Promise<boolean> {
  const decision = await getUserRateLimitStore().hit(`account-email:${key}`, ACCOUNT_EMAIL_RATE_LIMIT, Date.now());

  return decision.allowed;
}

function tooSoon(headers: Headers) {
  return json({ error: true, message: TOO_SOON_MESSAGE }, { status: 429, headers });
}

function addressKey(email: string): string {
  return `address:${email.trim().toLowerCase()}`;
}

function isDisplayName(name: string): boolean {
  return name.length > 0 && [...name].length <= MAX_DISPLAY_NAME_LENGTH && !FORBIDDEN_IN_DISPLAY_NAME.test(name);
}

export async function action({ request, context }: ActionFunctionArgs) {
  /*
   * Local mode has no accounts to manage — everyone is already the single local user (see
   * `auth.ts`). Report that plainly instead of pretending to sign someone in.
   */
  if (!isSupabaseConfigured(context)) {
    return json(
      {
        error: true,
        message: 'Accounts are not configured on this server. You are signed in as the local developer.',
        statusCode: 503,
      },
      { status: 503 },
    );
  }

  // Another site could post its own email and password here and sign someone into an account that is not theirs.
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return json({ error: true, message: describeAuthProblem('failed') }, { status: 403 });
  }

  try {
    const body = await request.json<{
      intent: Intent;
      email?: string;
      password?: string;
      provider?: unknown;
      redirectTo?: string;
      displayName?: unknown;
    }>();

    const { client, headers } = await createRequestClient(request, context);
    const appUrl = appUrlForRequest(request, context);

    /*
     * The preserved intent, on the ONE hop that can carry it (§4.5.1).
     *
     * Supabase bounces the user through an address WE choose, so the only way the thing they were
     * trying to do survives an OAuth round trip or an email confirmation is to ride in that address's
     * query string — `/auth/callback` reads `next` and redirects to it. `body.redirectTo` used to be
     * accepted here and silently dropped: the dialog sent it, the server destructured it, and every
     * OAuth sign-in landed on the dashboard having forgotten the Remix that started it.
     *
     * `safeRedirect` runs HERE as well as in the callback. The callback is the wall; this refuses the
     * value at the point it enters the system, so a hostile `redirectTo` is never written into a URL
     * we hand to a third party in the first place.
     */
    const next = safeRedirect(body.redirectTo);
    const callbackUrl = `${appUrl}/auth/callback?next=${encodeURIComponent(next)}`;

    switch (body.intent) {
      case 'signup': {
        if (!body.email || !body.password) {
          return json({ error: true, message: 'Email and password are required.' }, { status: 400 });
        }

        /*
         * The closed beta (closed-beta-whitelist T2): an unlisted email is refused BEFORE Supabase is asked,
         * so no account is created. Before the password check, so nobody picks a strong password only to be
         * turned away; and before the email counter, because a refusal sends no email and must not use up
         * the minute's one email for that address. Admin status is unknown until an account exists, so only
         * the list and `WHITELIST_EMAILS` decide. An unreadable list throws a retryable 503 (catch below).
         */
        if (!isEmailAllowed(String(body.email), await readWhitelistState(context))) {
          return json({ error: true, closedBeta: true, message: CLOSED_BETA_SIGNUP_MESSAGE }, { status: 403, headers });
        }

        const weak = passwordProblem(body.password);

        if (weak) {
          return json({ error: true, message: weak }, { status: 400 });
        }

        // Counted, never refused here: it makes a `resend` right after this answer the same for every address.
        await mayEmailAgain(addressKey(body.email));

        const { error } = await client.auth.signUp({
          email: body.email,
          password: body.password,

          /*
           * Verification gates the free grant and generation (§4.5.1, §4.5.4). The grant itself is
           * NOT issued here — it is issued when a verified session first appears (`api.me`), so a
           * signup that never confirms its email can never mint credits.
           */
          options: { emailRedirectTo: callbackUrl },
        });

        if (error && (ADDRESS_TAKEN_CODES.has(error.code ?? '') || wasJustEmailed(error))) {
          return json({ ok: true, message: SIGNUP_ANSWER }, { headers });
        }

        if (error) {
          return isRateLimited(error)
            ? tooSoon(headers)
            : json({ error: true, message: error.message }, { status: 400, headers });
        }

        // Funnel entry point (§5A). The grant — and the VERIFIED event — come later, once confirmed.
        getMonitor(context).track(FUNNEL_EVENTS.SIGNUP);

        return json({ ok: true, message: SIGNUP_ANSWER }, { headers });
      }

      case 'signin': {
        if (!body.email || !body.password) {
          return json({ error: true, message: 'Email and password are required.' }, { status: 400 });
        }

        const { error } = await client.auth.signInWithPassword({ email: body.email, password: body.password });

        // Supabase says this only after the password was right, so it tells a stranger nothing.
        if (error && toAuthProblem(error.code, null) === 'email_unverified') {
          const problem = 'email_unverified';

          return json({ error: true, message: describeAuthProblem(problem), problem }, { status: 401, headers });
        }

        if (error) {
          // Deliberately vague: distinguishing "no such user" from "wrong password" enumerates accounts.
          return json({ error: true, message: 'That email or password is incorrect.' }, { status: 401, headers });
        }

        return json({ ok: true }, { headers });
      }

      case 'oauth': {
        if (!isSignInProvider(body.provider)) {
          return json({ error: true, message: 'Choose Google or GitHub.' }, { status: 400, headers });
        }

        if (await isSignInProviderOff(body.provider, context)) {
          return json({ error: true, message: PROVIDER_OFF_MESSAGE[body.provider] }, { status: 503, headers });
        }

        const { data, error } = await client.auth.signInWithOAuth({
          provider: body.provider,
          options: { redirectTo: callbackUrl },
        });

        if (error || !data.url) {
          return json({ error: true, message: 'Could not start the sign-in.' }, { status: 400, headers });
        }

        return json({ ok: true, url: data.url }, { headers });
      }

      case 'reset': {
        if (!body.email) {
          return json({ error: true, message: 'Email is required.' }, { status: 400 });
        }

        /*
         * `/auth/reset` is a REAL route (`app/routes/auth.reset.tsx`) — it was not, for as long as
         * this line has existed, so every reset email landed on a 404 and the whole flow was dead at
         * its last step while every piece before it worked.
         */
        await client.auth.resetPasswordForEmail(body.email, { redirectTo: `${appUrl}/auth/reset` });

        /*
         * Always report success, even for an address we have never seen. Reporting "no such account"
         * would turn this endpoint into a free membership oracle.
         */
        return json({ ok: true, message: 'If that email has an account, a reset link is on its way.' }, { headers });
      }

      /*
       * The second half of a password reset (§4.5.1).
       *
       * `/auth/reset` has already exchanged the emailed code for a real session, so by the time this
       * runs the caller IS signed in — as the person who proved control of that mailbox — and this is
       * an ordinary authenticated `updateUser`. There is no token to pass and none is accepted: a
       * route that took one would be a second, weaker way to change any password, and the reason it
       * would be weaker is that it is ours rather than Supabase's.
       *
       * `getUser()`, never `getSession()`: the cookie is attacker-supplied, and this changes a
       * credential.
       */
      case 'update-password': {
        const weak = passwordProblem(body.password);

        if (weak) {
          return json({ error: true, message: weak }, { status: 400, headers });
        }

        const { data, error: sessionError } = await client.auth.getUser();

        if (sessionError || !data.user) {
          /*
           * The link expired, was already used, or was opened in a different browser. Say which of
           * those it could be and what to do — "unauthorized" tells someone holding an email link
           * nothing they can act on.
           */
          return json(
            {
              error: true,
              message: 'That reset link has expired or was already used. Request a new one and try again.',
            },
            { status: 401, headers },
          );
        }

        /*
         * Supabase lists a password as a way to sign in only for people who signed up with one. Someone who came
         * from Google or GitHub gets this mark, so the account screen can say they have a password now.
         */
        const { error } = await client.auth.updateUser({ password: body.password!, data: { has_password: true } });

        if (error) {
          return json({ error: true, message: error.message }, { status: 400, headers });
        }

        return json({ ok: true, message: 'Your password has been changed.' }, { headers });
      }

      case 'resend': {
        if (!body.email) {
          return json({ error: true, message: 'Email is required.' }, { status: 400 });
        }

        if (!(await mayEmailAgain(addressKey(body.email)))) {
          return tooSoon(headers);
        }

        const { error } = await client.auth.resend({
          type: 'signup',
          email: body.email,
          options: { emailRedirectTo: callbackUrl },
        });

        if (error && isRateLimited(error)) {
          return tooSoon(headers);
        }

        if (error) {
          logger.warn(`A confirmation email could not be sent again: ${error.code ?? error.status}`);
        }

        return json(
          { ok: true, message: 'If that address still has to be confirmed, a new link is on its way.' },
          { headers },
        );
      }

      case 'update-profile': {
        const user = await requireUser(request, context);
        const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';

        if (!isDisplayName(displayName)) {
          return json(
            {
              error: true,
              message: `Your display name needs 1 to ${MAX_DISPLAY_NAME_LENGTH} characters, without line breaks, < or >.`,
            },
            { status: 400, headers },
          );
        }

        const { data, error } = await client
          .from('profiles')
          .update({ display_name: displayName })
          .eq('id', user.id)
          .select('id')
          .maybeSingle();

        if (error || !data) {
          throw new Error(`The display name was not saved: ${error?.message ?? 'no profile row'}`);
        }

        return json({ ok: true, message: 'Your display name was saved.' }, { headers });
      }

      case 'change-email': {
        const user = await requireUser(request, context);
        const email = typeof body.email === 'string' ? body.email.trim() : '';

        if (!EMAIL_ADDRESS.test(email)) {
          return json({ error: true, message: 'Enter a valid email address.' }, { status: 400, headers });
        }

        if (email.toLowerCase() === user.email.toLowerCase()) {
          return json({ error: true, message: 'That is already your email address.' }, { status: 400, headers });
        }

        if (!(await mayEmailAgain(`change:${user.id}`))) {
          return tooSoon(headers);
        }

        const { error } = await client.auth.updateUser(
          { email },
          { emailRedirectTo: `${appUrl}/auth/callback?next=/` },
        );

        if (error && isRateLimited(error)) {
          return tooSoon(headers);
        }

        // An address that belongs to someone else gets the same answer, or this would say who has an account.
        if (error && !ADDRESS_TAKEN_CODES.has(error.code ?? '')) {
          return json({ error: true, message: error.message }, { status: 400, headers });
        }

        return json({ ok: true, message: CHANGE_EMAIL_ANSWER }, { headers });
      }

      case 'signout-everywhere': {
        await requireUser(request, context);

        const { error } = await client.auth.signOut({ scope: 'global' });

        if (error) {
          logger.error(`Signing out of every device failed: ${error.code ?? error.status}`);

          return json(
            { error: true, message: 'We could not sign out your devices. Please try again.' },
            { status: 502, headers },
          );
        }

        return json({ ok: true }, { headers });
      }

      case 'signout': {
        // Only this browser. Supabase ends every session of the person unless it is told not to.
        await client.auth.signOut({ scope: 'local' });

        return json({ ok: true }, { headers });
      }

      default:
        return json({ error: true, message: 'Unknown intent.' }, { status: 400 });
    }
  } catch (error) {
    logger.error(`Auth action failed: ${(error as Error).message}`);
    return errorResponse(error);
  }
}
