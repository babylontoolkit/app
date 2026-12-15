/**
 * The warning that credits end soon (SPEC §4.6).
 *
 * The server decides when there is something to warn about, and it keeps track of what was closed, so a
 * notice closed here stays closed on every device and comes back only for other credits.
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from '@remix-run/react';
import { useStore } from '@nanostores/react';
import { sessionStore } from '~/lib/stores/session';
import type { ExpiryNotice as ExpiryNoticeData } from '~/types/billing';
import { classNames } from '~/utils/classNames';
import { formatCredits, formatDay } from './format-billing';

/** The page that already shows the same fact, so the notice would only repeat it there. */
const BILLING_PAGE_PATH = '/settings/credits';

/** The notice in words. Batches that end on the same day are one date to the reader. */
function describeExpiry({ credits, firstExpiresAt, lastExpiresAt }: ExpiryNoticeData): string {
  const amount = formatCredits(credits);
  const firstDate = formatDay(firstExpiresAt);

  if (firstDate === formatDay(lastExpiresAt)) {
    return `${amount} of your credits expire on ${firstDate}.`;
  }

  return `${amount} of your credits expire soon, the first on ${firstDate}.`;
}

/**
 * Tells the server that this notice was closed.
 *
 * @param upTo The notice's `lastExpiresAt`, exactly as it was received: the server compares the moment.
 * @returns Whether the server saved it.
 */
async function dismissOnServer(upTo: string): Promise<boolean> {
  try {
    const response = await fetch('/api/credits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'dismiss-expiry-notice', upTo }),
    });

    return response.ok;
  } catch {
    return false;
  }
}

/** Removes a closed notice from the session, unless a refresh has already brought a different one. */
function clearFromSession(closed: ExpiryNoticeData) {
  const session = sessionStore.get();

  if (session.credits.expiryNotice?.lastExpiresAt !== closed.lastExpiresAt) {
    return;
  }

  sessionStore.set({ ...session, credits: { ...session.credits, expiryNotice: null } });
}

/** The notice at the bottom right. Renders nothing when there is nothing to warn about. */
export function ExpiryNotice() {
  const { credits } = useStore(sessionStore);
  const { pathname } = useLocation();
  const [isClosing, setIsClosing] = useState(false);
  const [hasCloseFailed, setHasCloseFailed] = useState(false);

  const notice = credits.expiryNotice;

  if (!notice || pathname === BILLING_PAGE_PATH) {
    return null;
  }

  const close = async () => {
    setIsClosing(true);
    setHasCloseFailed(false);

    const isSaved = await dismissOnServer(notice.lastExpiresAt);

    if (isSaved) {
      clearFromSession(notice);
    }

    setHasCloseFailed(!isSaved);
    setIsClosing(false);
  };

  // The header is always dark. This card sits on the page, so it is drawn in `body` to follow the page's theme.
  return createPortal(
    <aside
      aria-label="Credits that expire soon"
      className="fixed bottom-4 right-4 left-4 sm:left-auto z-50 max-w-sm rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 shadow-lg p-4"
    >
      <div className="flex items-start gap-3">
        <div className="i-ph:clock-countdown-duotone text-xl shrink-0 text-amber-500" />

        <div className="min-w-0 flex-1">
          <p className="text-sm text-bolt-elements-textPrimary">{describeExpiry(notice)}</p>

          {hasCloseFailed && (
            <p role="alert" className="mt-1 text-xs text-bolt-elements-icon-error">
              The notice could not be closed. Please try again.
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <a
              href={BILLING_PAGE_PATH}
              className={classNames(
                'px-2 py-1.5 rounded-md text-sm font-medium transition-colors',
                'bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text',
                'hover:bg-bolt-elements-button-primary-backgroundHover',
              )}
            >
              See your credits
            </a>
            <button
              type="button"
              disabled={isClosing}
              onClick={close}
              className={classNames(
                'px-2 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-50',
                'bg-bolt-elements-button-secondary-background text-bolt-elements-button-secondary-text',
                'hover:bg-bolt-elements-button-secondary-backgroundHover',
              )}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </aside>,
    document.body,
  );
}
