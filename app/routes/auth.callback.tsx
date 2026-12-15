/**
 * OAuth landing (SPEC §4.5.1). The links in account emails open `/auth/confirm` instead.
 *
 * Supabase redirects here with a `code`; we exchange it for a session and set the cookies. The
 * `Set-Cookie` headers the client produced during the exchange MUST ride on the redirect response —
 * dropping them is the classic "signed in, then immediately signed out" bug.
 *
 * The intended action survives the round trip (§4.5.1): a visitor who clicked Remix or New Project
 * and hit the sign-up gate lands back where they were going, not on a generic dashboard.
 */
import { redirect, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { createScopedLogger } from '~/utils/logger';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isEmailAllowed, type WhitelistState } from '~/lib/.server/access/whitelist';
import { readWhitelistState } from '~/lib/.server/access/whitelist-store';
import { createRequestClient, isSupabaseConfigured } from '~/lib/.server/supabase/client';

/*
 * The wall against an open redirect, and it is SHARED (`~/lib/auth/safe-redirect`) rather than
 * private to this file. `next` is attacker-controllable — it rides in a URL — and three layers now
 * handle it (the dialog, `/api/auth` when it builds this address, and here). A second copy of the
 * rule is how one of them ends up more permissive than the others, silently.
 */
import { safeRedirect } from '~/lib/auth/safe-redirect';
import { toAuthProblem, type AuthProblem } from '~/lib/auth/auth-problem';

const logger = createScopedLogger('auth.callback');

/** Where a new sign-in that is not on the closed-beta invite list is sent, signed out. */
const CLOSED_BETA_LANDING = '/?auth=beta';

/** The tables whose rows mean an account was really used: a project, or any credit movement. */
const HISTORY_TABLES = ['projects', 'credit_ledger'] as const;

/**
 * The invite list, or `null` when it cannot be read. A null list is treated as closed for a NEW account
 * (it is signed back out) and never strands an existing one — see `shouldTurnAway`.
 */
async function readWhitelistOrNull(context: unknown): Promise<WhitelistState | null> {
  try {
    return await readWhitelistState(context);
  } catch {
    return null;
  }
}

/**
 * Whether the account has ever been used: any project or any ledger row. Counted with the user's own
 * session (RLS lets them read their own rows). A failed count answers "yes", so a read error never signs
 * out someone who has work here.
 */
async function hasAccountHistory(client: SupabaseClient, userId: string): Promise<boolean> {
  const counts = await Promise.all(
    HISTORY_TABLES.map((table) =>
      client.from(table).select('user_id', { count: 'exact', head: true }).eq('user_id', userId),
    ),
  );

  return counts.some(({ count, error }) => Boolean(error) || (count ?? 0) > 0);
}

/**
 * Whether this fresh session belongs to a NEW account that the closed beta does not let in (plan decision 7).
 *
 * Supabase creates the login before we learn the email, so the check runs right after the exchange. An
 * admin, a listed email, or an account that already has projects or ledger rows (someone taken off the
 * list later) lands as before — the shared wall in `requireVerifiedUser` still stops them starting new work.
 */
async function shouldTurnAway(client: SupabaseClient, context: unknown): Promise<boolean> {
  const whitelist = await readWhitelistOrNull(context);

  if (whitelist && !whitelist.enabled) {
    return false;
  }

  const { data } = await client.auth.getUser();
  const user = data.user;

  if (!user) {
    return false;
  }

  if (whitelist && isEmailAllowed(user.email ?? '', whitelist)) {
    return false;
  }

  const { data: profile } = await client.from('profiles').select('is_admin').eq('id', user.id).maybeSingle();

  if (profile?.is_admin) {
    return false;
  }

  return !(await hasAccountHistory(client, user.id));
}

/** What the address says went wrong, or `null`. Supabase leaves the code out when the provider refused. */
function readReportedProblem(searchParams: URLSearchParams): AuthProblem | null {
  const code = searchParams.get('error_code') ?? searchParams.get('error');
  const description = searchParams.get('error_description');

  return code || description ? toAuthProblem(code, description) : null;
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const next = safeRedirect(url.searchParams.get('next'));

  if (!isSupabaseConfigured(context)) {
    return redirect(next);
  }

  const reportedProblem = readReportedProblem(url.searchParams);

  if (reportedProblem) {
    logger.warn(`Auth callback was sent back with a problem: ${reportedProblem}`);
    return redirect(`/?auth=${reportedProblem}`);
  }

  if (!code) {
    return redirect(next);
  }

  const { client, headers } = await createRequestClient(request, context);
  const { error } = await client.auth.exchangeCodeForSession(code);

  if (error) {
    logger.warn(`Auth callback failed: ${error.message}`);
    return redirect(`/?auth=${toAuthProblem(error.code, error.message)}`, { headers });
  }

  /*
   * The closed beta (closed-beta-whitelist T2): a new Google / GitHub account off the invite list is signed
   * straight back out. Supabase keeps the empty login; it starts working if the email is added later. The
   * sign-out's cookie-clearing `Set-Cookie` headers ride on the redirect, exactly like the exchange's.
   * Anything that goes wrong here lands as before — the shared wall still refuses all new work.
   */
  try {
    if (await shouldTurnAway(client, context)) {
      logger.info('A new sign-in was not on the closed-beta invite list and was signed out');
      await client.auth.signOut({ scope: 'local' });

      return redirect(CLOSED_BETA_LANDING, { headers });
    }
  } catch (checkError) {
    logger.warn(`The closed-beta check after sign-in failed; landing as usual: ${(checkError as Error).message}`);
  }

  // The grant is issued on the first verified session — see `api.me`. Nothing to do here but land.
  return redirect(next, { headers });
}
