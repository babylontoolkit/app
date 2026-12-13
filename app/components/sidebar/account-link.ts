/**
 * A link to the account settings. Settings is a panel of the sidebar and has no page of its own, so the link
 * opens the dashboard and the sidebar there opens the panel (`Menu.client.tsx`).
 */
const ACCOUNT_HASH = '#account';

export const ACCOUNT_PATH = `/dashboard${ACCOUNT_HASH}`;

/**
 * Open the account settings when the address asks for them, now or later while the page stays open.
 * @returns Stops listening.
 */
export function onAccountLink(openSettings: () => void): () => void {
  const check = (): void => {
    if (window.location.hash !== ACCOUNT_HASH) {
      return;
    }

    // Read once, so a reload does not open the panel again.
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    openSettings();
  };

  window.addEventListener('hashchange', check);
  check();

  return () => window.removeEventListener('hashchange', check);
}
