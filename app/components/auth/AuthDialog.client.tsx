/**
 * Sign in / sign up (SPEC §4.5.1).
 *
 * Email + password, plus Google and GitHub OAuth. All of it Supabase's — we never handle a password
 * beyond forwarding it, and we never mint a token.
 *
 * `redirectTo` preserves the intent through auth (§4.5.1): a visitor who clicked Remix or New Project
 * and hit the gate lands back on the thing they were trying to do, not on a generic dashboard. That
 * detail is the difference between a funnel and a leak.
 */
import { useState } from 'react';
import { toast } from 'react-toastify';
import { LegalAgreement } from '~/components/legal/LegalLinks';
import { classNames } from '~/utils/classNames';
import { refreshSession } from '~/lib/stores/session';
import { safeRedirect, MIN_PASSWORD_LENGTH } from '~/lib/auth/safe-redirect';
import type { AuthProblem } from '~/lib/auth/auth-problem';
import { CLOSED_BETA_SIGNUP_HINT, isClosedBetaRefusal } from '~/lib/auth/closed-beta';
import { AuthRequestError, postAuth } from './auth-request';

interface Props {
  open: boolean;
  onClose: () => void;

  /** Where to land after auth. Defaults to the current page. */
  redirectTo?: string;

  /**
   * One sentence naming what the visitor was trying to do, shown above the form.
   *
   * Empty when they simply pressed "Sign in" — there is no intent to restate, and inventing one
   * ("Sign in to sign in") is worse than saying nothing.
   */
  reason?: string;

  /**
   * The closed beta is on (closed-beta-whitelist T4): the sign-up form says so before anyone types an address,
   * so an uninvited visitor learns it before filling the form rather than after.
   */
  closedBetaEnabled?: boolean;
}

type Mode = 'signin' | 'signup' | 'reset';

/** The answer to a sign-up has two sentences, and the app's usual three seconds are too short for them. */
const SIGNUP_ANSWER_MILLISECONDS = 12_000;

const UNVERIFIED: AuthProblem = 'email_unverified';

/** The dialog's heading for each form. */
const HEADINGS: Record<Mode, string> = {
  signin: 'Welcome back',
  signup: 'Create your account',
  reset: 'Reset your password',
};

/** The line under the heading for each form, when the closed beta has nothing to add. */
const FORM_DESCRIPTIONS: Record<Mode, string> = {
  signin: 'Sign in to keep building.',
  signup: 'We will email you a link to confirm your address.',
  reset: 'We will email you a link to set a new password.',
};

/**
 * The line under the heading. While the closed beta is on, the sign-up form says so before anyone types an
 * address, so an invited person uses the email the invite went to.
 *
 * @param mode - The form on screen.
 * @param closedBetaEnabled - Whether the closed beta is on.
 * @returns The sentence to show.
 */
function describeForm(mode: Mode, closedBetaEnabled: boolean): string {
  if (mode === 'signup' && closedBetaEnabled) {
    return CLOSED_BETA_SIGNUP_HINT;
  }

  return FORM_DESCRIPTIONS[mode];
}

export function AuthDialog({ open, onClose, redirectTo, reason, closedBetaEnabled = false }: Props) {
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState('');

  /** The server's closed-beta refusal of a sign-up, kept on the form: a toast is gone before both sentences are read. */
  const [closedBetaRefusal, setClosedBetaRefusal] = useState('');

  if (!open) {
    return null;
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setClosedBetaRefusal('');

    try {
      if (mode === 'reset') {
        const data = await postAuth({ intent: 'reset', email });
        toast.success(data.message ?? 'Check your inbox.');
        setMode('signin');
      } else if (mode === 'signup') {
        const data = await postAuth({ intent: 'signup', email, password });
        toast.success(data.message ?? 'Check your inbox to confirm your email.', {
          autoClose: SIGNUP_ANSWER_MILLISECONDS,
        });
        onClose();
      } else {
        await postAuth({ intent: 'signin', email, password });
        await refreshSession();

        /*
         * The preserved intent — back to the New Project / Remix the visitor started (§4.5.1).
         *
         * Through `safeRedirect` even though the store already applied it, because this is the line
         * that actually performs the navigation: a prop is a value some other component chose, and
         * the check belongs where the consequence is. A full page load, not a router navigate — the
         * session arrived as an httpOnly cookie and the whole app needs to re-read it.
         */
        const destination = redirectTo ? safeRedirect(redirectTo) : null;

        if (destination) {
          window.location.href = destination;
        } else {
          onClose();
        }
      }
    } catch (error) {
      const message = (error as Error).message;

      if (mode === 'signup' && isClosedBetaRefusal(message)) {
        setClosedBetaRefusal(message);
        return;
      }

      toast.error(message);

      if (error instanceof AuthRequestError && error.problem === UNVERIFIED) {
        setUnverifiedEmail(email);
      }
    } finally {
      setBusy(false);
    }
  };

  /** The only place to ask for another link: someone whose email is not confirmed cannot sign in. */
  const sendNewLink = async () => {
    setBusy(true);

    try {
      const data = await postAuth({ intent: 'resend', email: unverifiedEmail, redirectTo });
      toast.success(data.message ?? 'Check your inbox.');
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const oauth = async (provider: 'google' | 'github') => {
    setBusy(true);

    try {
      /*
       * `redirectTo` goes to the SERVER, which folds it into the `/auth/callback?next=` address it
       * hands Supabase — the browser never performs this hop itself, so it cannot apply the
       * destination here. The server re-runs `safeRedirect` on the way in for exactly that reason.
       */
      const data = await postAuth({ intent: 'oauth', provider, redirectTo });

      if (data.url) {
        window.location.href = data.url;
      }
    } catch (error) {
      toast.error((error as Error).message);
      setBusy(false);
    }
  };

  /** Changes the form, dropping a refusal that was about the form being left. */
  const switchMode = (nextMode: Mode) => {
    setMode(nextMode);
    setClosedBetaRefusal('');
  };

  const input =
    'w-full px-3 py-2 rounded-md text-sm bg-bolt-elements-background-depth-1 ' +
    'border border-bolt-elements-borderColor text-bolt-elements-textPrimary ' +
    'focus:outline-none focus:border-bolt-elements-focus';

  return (
    <div
      className="overlay-centered fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-xl p-6 bg-bolt-elements-background-depth-2
          border border-bolt-elements-borderColor shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/*
         * The intent, above the form. A gate that says only "Sign in" makes the user reconstruct why
         * they are looking at it; naming the thing they clicked is what turns a toll booth back into
         * an invitation (§4.5.1).
         */}
        {reason ? <p className="text-xs text-accent-500 font-medium mb-1">{reason}</p> : null}

        <h2 className="text-lg font-semibold text-bolt-elements-textPrimary mb-1">{HEADINGS[mode]}</h2>
        <p className="text-xs text-bolt-elements-textSecondary mb-4">{describeForm(mode, closedBetaEnabled)}</p>

        <form onSubmit={submit} className="flex flex-col gap-2">
          <input
            type="email"
            required
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={input}
          />

          {mode !== 'reset' && (
            <input
              type="password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={input}
            />
          )}

          <button
            type="submit"
            disabled={busy}
            className={classNames(
              'w-full py-2 rounded-md text-sm font-medium mt-1',
              'bg-bolt-elements-button-primary-background hover:bg-bolt-elements-button-primary-backgroundHover',
              'text-bolt-elements-button-primary-text disabled:opacity-50',
            )}
          >
            {busy ? 'Working…' : mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Send link' : 'Sign in'}
          </button>
        </form>

        {mode === 'signup' && closedBetaRefusal && (
          <p role="alert" className="mt-3 text-xs text-bolt-elements-textPrimary">
            {closedBetaRefusal}
          </p>
        )}

        {mode === 'signin' && unverifiedEmail && (
          <p className="mt-3 text-xs text-bolt-elements-textSecondary">
            No link in your inbox?{' '}
            <button
              type="button"
              disabled={busy}
              onClick={sendNewLink}
              className="underline text-bolt-elements-textPrimary disabled:opacity-50"
            >
              Send a new link
            </button>
          </p>
        )}

        {mode !== 'reset' && (
          <>
            <div className="flex items-center gap-2 my-3">
              <div className="flex-1 h-px bg-bolt-elements-borderColor" />
              <span className="text-[10px] text-bolt-elements-textTertiary">or</span>
              <div className="flex-1 h-px bg-bolt-elements-borderColor" />
            </div>

            <div className="flex gap-2">
              {(['github', 'google'] as const).map((provider) => (
                <button
                  key={provider}
                  disabled={busy}
                  onClick={() => oauth(provider)}
                  className="flex-1 flex items-center justify-center gap-2 py-2 rounded-md text-xs
                    bg-bolt-elements-background-depth-3 hover:bg-bolt-elements-item-backgroundActive
                    text-bolt-elements-textPrimary disabled:opacity-50"
                >
                  <div className={`i-ph:${provider === 'github' ? 'github-logo' : 'google-logo'}`} />
                  {provider === 'github' ? 'GitHub' : 'Google'}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="flex justify-between mt-4 text-[11px] text-bolt-elements-textSecondary">
          <button onClick={() => switchMode(mode === 'signup' ? 'signin' : 'signup')} className="hover:underline">
            {mode === 'signup' ? 'Already have an account?' : 'Create an account'}
          </button>

          {mode === 'signin' && (
            <button onClick={() => switchMode('reset')} className="hover:underline">
              Forgot password?
            </button>
          )}
        </div>

        {/* Google and GitHub create an account from the sign-in form too, so both modes name the terms. */}
        {mode !== 'reset' && <LegalAgreement />}
      </div>
    </div>
  );
}
