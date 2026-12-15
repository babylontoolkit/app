/**
 * Says on the landing page why a sign-in did not work (SPEC §4.5.1).
 *
 * `/auth/callback` sends people here with `?auth=<problem>`. Anyone can write that value, so only the problems
 * we have a sentence for show anything, and the words never come from the address.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@nanostores/react';
import { describeAuthProblem, isAuthProblem, type AuthProblem } from '~/lib/auth/auth-problem';
import { canOpenAuthGate, requestSignIn } from '~/lib/stores/auth-gate';
import { sessionStore } from '~/lib/stores/session';
import { classNames } from '~/utils/classNames';

const PROBLEM_PARAMETER = 'auth';

const BUTTON = 'px-2 py-1.5 rounded-md text-sm font-medium transition-colors';

function readProblem(): AuthProblem | null {
  const value = new URLSearchParams(window.location.search).get(PROBLEM_PARAMETER);

  return isAuthProblem(value) ? value : null;
}

/** Cleans the address, so that a reload or a copied link does not tell the same story again. */
function removeProblemFromAddress() {
  const address = new URL(window.location.href);

  if (!address.searchParams.has(PROBLEM_PARAMETER)) {
    return;
  }

  address.searchParams.delete(PROBLEM_PARAMETER);
  window.history.replaceState(window.history.state, '', `${address.pathname}${address.search}${address.hash}`);
}

/** The notice under the header. Renders nothing without a problem, and nothing on a server without accounts. */
export function AuthProblemNotice() {
  const session = useStore(sessionStore);
  const [problem, setProblem] = useState(readProblem);

  useEffect(removeProblemFromAddress, []);

  if (!problem || !session.accountsEnabled) {
    return null;
  }

  const close = () => setProblem(null);

  const signIn = () => {
    requestSignIn({ reason: '', redirectTo: window.location.pathname + window.location.search });
    close();
  };

  return (
    <div
      role="alert"
      className="fixed top-16 left-4 right-4 mx-auto max-w-md z-50 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 shadow-lg p-4"
    >
      <div className="flex items-start gap-3">
        <div className="i-ph:warning-circle-duotone text-xl shrink-0 text-amber-500" />

        <div className="min-w-0 flex-1">
          <p className="text-sm text-bolt-elements-textPrimary">{describeAuthProblem(problem)}</p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {canOpenAuthGate(session) && (
              <button
                type="button"
                onClick={signIn}
                className={classNames(
                  BUTTON,
                  'bg-bolt-elements-button-primary-background text-bolt-elements-item-contentAccent',
                  'hover:bg-bolt-elements-button-primary-backgroundHover',
                )}
              >
                Sign in
              </button>
            )}
            <button
              type="button"
              onClick={close}
              className={classNames(
                BUTTON,
                'bg-bolt-elements-button-secondary-background text-bolt-elements-button-secondary-text',
                'hover:bg-bolt-elements-button-secondary-backgroundHover',
              )}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
