/**
 * Tells a person the closed beta is why they cannot build (closed-beta-whitelist T4).
 *
 * Two moments, one notice:
 * - a signed-in account that is not on the invite list sees the sentence, the email it signed in with and a Sign out
 *   button, so someone who used the wrong address can switch to the invited one;
 * - `/?auth=beta`, where `/auth/callback` sends an unlisted Google or GitHub sign-in it has just signed out, shows the
 *   sign-up sentence once and takes the parameter out of the address, so a reload or a copied link does not repeat it.
 *
 * `?auth=beta` is handled here rather than in `AuthProblemNotice` because that list of problems belongs to another
 * track. Both read the parameter during their first render and only remove it afterwards, so neither loses it.
 *
 * Quiet on purpose: no timer and no animation. It renders nothing for a listed user or with the beta off.
 */
import { useStore } from '@nanostores/react';
import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { CLOSED_BETA_AUTH_PROBLEM, CLOSED_BETA_MESSAGE, CLOSED_BETA_SIGNUP_MESSAGE } from '~/lib/auth/closed-beta';
import { isBlockedByClosedBeta, sessionStore } from '~/lib/stores/session';
import { classNames } from '~/utils/classNames';
import { postAuth } from './auth-request';

/** The address parameter `/auth/callback` writes its outcome into. */
const PROBLEM_PARAMETER = 'auth';

const BUTTON = 'px-2 py-1.5 rounded-md text-sm font-medium transition-colors';
const SECONDARY_BUTTON = classNames(
  BUTTON,
  'bg-bolt-elements-button-secondary-background text-bolt-elements-button-secondary-text',
  'hover:bg-bolt-elements-button-secondary-backgroundHover',
);
const PRIMARY_BUTTON = classNames(
  BUTTON,
  'bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text',
  'hover:bg-bolt-elements-button-primary-backgroundHover',
);

/** Whether the page was opened as `?auth=beta`. Read once, before anything removes the parameter. */
function arrivedFromClosedBetaRefusal(): boolean {
  return new URLSearchParams(window.location.search).get(PROBLEM_PARAMETER) === CLOSED_BETA_AUTH_PROBLEM;
}

/** Takes `?auth=beta` out of the address without a navigation, keeping every other parameter and the hash. */
function removeClosedBetaFromAddress(): void {
  const address = new URL(window.location.href);

  if (address.searchParams.get(PROBLEM_PARAMETER) !== CLOSED_BETA_AUTH_PROBLEM) {
    return;
  }

  address.searchParams.delete(PROBLEM_PARAMETER);
  window.history.replaceState(window.history.state, '', `${address.pathname}${address.search}${address.hash}`);
}

/** Signs out and reloads the home page, so the whole app reads the signed-out session. */
async function signOut(): Promise<void> {
  try {
    await postAuth({ intent: 'signout' });
    window.location.href = '/';
  } catch (error) {
    toast.error((error as Error).message);
  }
}

/** The closed-beta notice under the header. */
export function ClosedBetaNotice() {
  const session = useStore(sessionStore);
  const [showRefusal, setShowRefusal] = useState(arrivedFromClosedBetaRefusal);
  const [dismissed, setDismissed] = useState(false);

  useEffect(removeClosedBetaFromAddress, []);

  if (dismissed) {
    return null;
  }

  const blocked = isBlockedByClosedBeta(session);

  if (!blocked && !showRefusal) {
    return null;
  }

  const close = () => {
    setShowRefusal(false);
    setDismissed(true);
  };

  return (
    <div
      role={blocked ? 'status' : 'alert'}
      aria-label="Closed beta"
      className="fixed top-16 left-4 right-4 mx-auto max-w-md z-50 rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 shadow-lg p-4"
    >
      <div className="flex items-start gap-3">
        <div className="i-ph:lock-key-duotone text-xl shrink-0 text-accent-500" />

        <div className="min-w-0 flex-1">
          <p className="text-sm text-bolt-elements-textPrimary">
            {blocked ? CLOSED_BETA_MESSAGE : CLOSED_BETA_SIGNUP_MESSAGE}
          </p>

          {blocked && session.user?.email && (
            <p className="mt-1 text-xs text-bolt-elements-textSecondary truncate">Signed in as {session.user.email}</p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {blocked && (
              <button type="button" onClick={() => void signOut()} className={PRIMARY_BUTTON}>
                Sign out
              </button>
            )}
            <button type="button" onClick={close} className={SECONDARY_BUTTON}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
