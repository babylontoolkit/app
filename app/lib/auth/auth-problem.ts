/**
 * What went wrong with a sign-in or an account link, and where a confirmed link leads (SPEC §4.5.1).
 *
 * Supabase reports the same problem in two ways: in the address it sends the browser back to, and as an
 * error of a call. Both go through here, so every screen says the same thing. The sentences are ours:
 * Supabase's own text arrives in a URL, which anyone can write, and is never shown.
 *
 * This file must stay free of server imports, because the notice on the landing page uses it.
 */
import { DEFAULT_REDIRECT, safeRedirect } from './safe-redirect';

export type AuthProblem = 'link_expired' | 'other_browser' | 'cancelled' | 'email_unverified' | 'failed';

/** The page Google, GitHub and Supabase's own links return to. The real destination is in its `next`. */
const CALLBACK_PATH = '/auth/callback';

const EMAIL_UNVERIFIED_CODES: ReadonlySet<string> = new Set([
  'email_not_confirmed',
  'provider_email_needs_verification',
]);

const PROBLEM_SENTENCES: Record<AuthProblem, string> = {
  link_expired: 'That link is too old or was already used. Ask for a new one.',
  other_browser: 'Open the link in the browser you started in, or sign in here with your email and password.',
  cancelled: 'The sign-in was cancelled.',
  email_unverified: 'Confirm your email address first. We sent you a link.',
  failed: 'We could not sign you in. Please try again.',
};

/** Work out what went wrong from Supabase's error code or text. */
export function toAuthProblem(code: string | null | undefined, description: string | null | undefined): AuthProblem {
  const errorCode = (code ?? '').toLowerCase();
  const errorText = (description ?? '').toLowerCase();

  if (EMAIL_UNVERIFIED_CODES.has(errorCode)) {
    return 'email_unverified';
  }

  if (errorCode === 'otp_expired') {
    return 'link_expired';
  }

  // Before the words "expired" and "invalid": Supabase calls a missing code verifier an invalid request.
  const isAboutCodeVerifier = errorCode.includes('code_verifier') || errorText.includes('code verifier');

  if (isAboutCodeVerifier || errorCode.includes('pkce') || errorText.includes('pkce')) {
    return 'other_browser';
  }

  if (errorText.includes('expired') || errorText.includes('invalid')) {
    return 'link_expired';
  }

  return errorCode === 'access_denied' ? 'cancelled' : 'failed';
}

/** The sentence a person sees, with what to do next. */
export function describeAuthProblem(problem: AuthProblem): string {
  return PROBLEM_SENTENCES[problem];
}

/** Whether a value from a URL names a problem we have a sentence for. */
export function isAuthProblem(value: string | null | undefined): value is AuthProblem {
  return typeof value === 'string' && Object.hasOwn(PROBLEM_SENTENCES, value);
}

/**
 * The path a confirmed link leads to: our own path, also when it is wrapped in `/auth/callback?next=`.
 *
 * An email link carries the full address we gave Supabase, so unlike `safeRedirect` this accepts an
 * absolute address, but only one of this app.
 *
 * @param next What the link carries. Anyone can write it.
 * @param appUrl This app's own address, for example `https://codewrx.ai`.
 */
export function readNextPath(next: string | null, appUrl: string): string {
  if (!next || !URL.canParse(next, appUrl)) {
    return DEFAULT_REDIRECT;
  }

  const destination = new URL(next, appUrl);

  if (destination.origin !== new URL(appUrl).origin) {
    return DEFAULT_REDIRECT;
  }

  if (destination.pathname === CALLBACK_PATH) {
    return safeRedirect(destination.searchParams.get('next'));
  }

  return safeRedirect(`${destination.pathname}${destination.search}${destination.hash}`);
}
