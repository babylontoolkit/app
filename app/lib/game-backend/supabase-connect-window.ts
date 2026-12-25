/**
 * **Connect with Supabase** in a window of its own (SPEC §4.15).
 *
 * Supabase's approval page used to replace the App Builder in its tab, so coming back loaded the project again and
 * ran its install again. It now opens in a small window, and the App Builder stays as it was.
 *
 * The App Builder's pages are isolated (`Cross-Origin-Opener-Policy`), so once Supabase's page is shown the window and
 * the App Builder can no longer reach each other. The window therefore ends on a small page of the App Builder,
 * `SUPABASE_CONNECTED_PATH`, which says on a `BroadcastChannel` how it went and closes itself. The message carries no
 * token: the access is in an HttpOnly cookie, and the panel asks the server for the connection.
 */

/** The page the window ends on. */
export const SUPABASE_CONNECTED_PATH = '/api/game-backend/supabase/connected';

/** The query parameter that names a connection that did not happen: `denied` or `failed`. */
export const SUPABASE_OUTCOME_PARAMETER = 'supabaseAccess';

/** The channel the window's last page and the App Builder's tabs talk on. */
export const SUPABASE_CONNECT_CHANNEL = 'codewrx-supabase-connect';

/** The window's name. */
const CONNECT_WINDOW_NAME = 'codewrx-supabase-connect';

/** The window's size, in pixels: Supabase's approval page fits without scrolling sideways. */
const CONNECT_WINDOW_WIDTH = 640;
const CONNECT_WINDOW_HEIGHT = 800;

/** How connecting went: kept, cancelled on Supabase's page, or not finished. */
export type SupabaseConnectOutcome = 'connected' | 'denied' | 'failed';

/**
 * Reads an outcome from an untrusted value.
 * @param value - The query value or the message.
 * @returns The outcome, or `null` when it is none of the three.
 */
export function supabaseConnectOutcomeOf(value: unknown): SupabaseConnectOutcome | null {
  return value === 'connected' || value === 'denied' || value === 'failed' ? value : null;
}

/**
 * Opens the approval page in its own window, over the middle of the App Builder.
 * @param address - The address that starts the connection.
 * @returns Whether the window opened; `false` when the browser blocked it.
 */
export function openSupabaseConnectWindow(address: string): boolean {
  const left = Math.max(0, window.screenX + (window.outerWidth - CONNECT_WINDOW_WIDTH) / 2);
  const top = Math.max(0, window.screenY + (window.outerHeight - CONNECT_WINDOW_HEIGHT) / 2);
  const features = [
    'popup',
    `width=${CONNECT_WINDOW_WIDTH}`,
    `height=${CONNECT_WINDOW_HEIGHT}`,
    `left=${Math.round(left)}`,
    `top=${Math.round(top)}`,
  ].join(',');

  return window.open(address, CONNECT_WINDOW_NAME, features) !== null;
}

/**
 * Listens for the window's outcome.
 * @param onOutcome - Called with each outcome.
 * @returns Stops listening.
 */
export function listenForSupabaseConnect(onOutcome: (outcome: SupabaseConnectOutcome) => void): () => void {
  const channel = new BroadcastChannel(SUPABASE_CONNECT_CHANNEL);

  channel.onmessage = (event: MessageEvent<unknown>) => {
    const outcome = supabaseConnectOutcomeOf(event.data);

    if (outcome !== null) {
      onOutcome(outcome);
    }
  };

  return () => channel.close();
}
