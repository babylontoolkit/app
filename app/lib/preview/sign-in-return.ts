/**
 * Brings a player's CODEWRX sign-in back into the game that is running in the preview (SPEC §4.15).
 *
 * A game in the preview runs in a frame of the App Builder, so its sign-in opens Discord in a popup. The popup cannot
 * go back to the game by itself, for two reasons:
 *
 * - The preview hides its own prefix (`/__virtual__/<pod>/<port>`) from the game, so the address the game asks to
 *   return to is a path of the App Builder, not of the game.
 * - The App Builder's pages are isolated (`Cross-Origin-Opener-Policy`), so once Discord's page is shown, the popup and
 *   the game can no longer reach each other.
 *
 * So the server sends the popup to one small page of the App Builder, `SIGN_IN_RETURN_PATH`. That page says on a
 * `BroadcastChannel` which game's sign-in came back; the App Builder tab that has this game open loads the game again
 * at its real preview address with the sign-in's fields, exactly as a normal web page is loaded after Discord, and
 * answers, and the popup closes. The game's own client then finishes the sign-in.
 *
 * A game that was opened in a browser tab of its own leaves that tab for Discord and lands on the same page. The page
 * cannot tell the two apart (a popup that was cut off no longer reports itself as one), so it always hands the sign-in
 * to the App Builder tab and tries to close; a window that stays open offers a link to the game, which reads the
 * finished sign-in from the storage both share.
 */
import { previewUrlWithPath } from '~/lib/stores/preview-url';

/** The page a sign-in for a game in the preview returns to. */
export const SIGN_IN_RETURN_PATH = '/players/sign-in/preview';

/** The channel the return page and the App Builder's tabs talk on. */
export const SIGN_IN_RETURN_CHANNEL = 'codewrx-preview-sign-in';

/** The message type of a sign-in that came back. */
export const SIGN_IN_ARRIVED = 'sign-in-arrived';

/** The message type of a tab's answer: this tab has the game and loads it now. It carries the game's own address. */
export const SIGN_IN_TAKEN = 'sign-in-taken';

/** The fields a finished sign-in carries, as the game's client reads them. Nothing else is handed to the game. */
export const SIGN_IN_RETURN_FIELDS = ['cwx_code', 'cwx_error', 'cwx_state'] as const;

/** The preview's own prefix, which a game's address carries only when it was read before the preview hid it. */
const PREVIEW_PREFIX_PATTERN = /^\/__(?:virtual|preview)__\/[A-Za-z0-9_-]+(?:\/\d+)?(?=\/|$)/;

/** What the return page says when a sign-in came back. */
export interface ArrivedSignIn {
  type: typeof SIGN_IN_ARRIVED;

  /** One per return page, so a repeated message is acted on once. */
  id: string;

  /** The game that was signed in to. */
  gameKey: string;

  /** The game's page the sign-in started on: a path with its query, e.g. `/menu?tab=2`. */
  page: string;

  /** The sign-in's `cwx_…` fields. */
  fields: Record<string, string>;
}

/** What a tab needs to say about the game it has open. */
export interface OpenPreview {
  /** The game key of the open project, or `null`. */
  gameKey: string | null;

  /** The running preview's address, or nothing while no preview runs. */
  baseUrl: string | undefined;
}

/**
 * The address a sign-in returns to instead of the page the game asked for.
 *
 * @param appOrigin - The App Builder's own origin.
 * @param gameKey - The game being signed in to.
 * @param returnTo - The address the game asked to return to, on the App Builder's origin.
 * @returns The return page's address, which names the game and its page.
 */
export function signInReturnAddress(appOrigin: string, gameKey: string, returnTo: string): string {
  const { pathname, search } = new URL(returnTo);
  const address = new URL(SIGN_IN_RETURN_PATH, appOrigin);
  address.searchParams.set('game', gameKey);
  address.searchParams.set('page', `${pathname}${search}`);

  return address.toString();
}

/**
 * The game's real preview address with a sign-in's fields.
 *
 * @param baseUrl - The running preview's address.
 * @param page - The game's page, as a path with its query.
 * @param fields - The sign-in's fields; any other field is left out.
 * @returns The address and the path in it, or `null` when either part is malformed.
 */
export function previewSignInAddress(
  baseUrl: string,
  page: string,
  fields: Record<string, string>,
): { url: string; path: string } | null {
  if (!page.startsWith('/')) {
    return null;
  }

  try {
    // Only the path and the query are read, so a page such as `//other.example` can never name another site.
    const asked = new URL(`http://game.invalid${page}`);
    const path = asked.pathname.replace(PREVIEW_PREFIX_PATTERN, '') || '/';
    const address = new URL(previewUrlWithPath(baseUrl, path));

    asked.searchParams.forEach((value, name) => address.searchParams.set(name, value));

    for (const name of SIGN_IN_RETURN_FIELDS) {
      if (typeof fields[name] === 'string') {
        address.searchParams.set(name, fields[name]);
      }
    }

    return { url: address.toString(), path };
  } catch {
    return null;
  }
}

/**
 * Whether a channel message is a sign-in that came back.
 *
 * @param message - What the channel delivered.
 * @returns True when every part has the right type.
 */
function isArrivedSignIn(message: unknown): message is ArrivedSignIn {
  if (typeof message !== 'object' || message === null) {
    return false;
  }

  const { type, id, gameKey, page, fields } = message as Partial<Record<keyof ArrivedSignIn, unknown>>;

  return (
    type === SIGN_IN_ARRIVED &&
    typeof id === 'string' &&
    typeof gameKey === 'string' &&
    typeof page === 'string' &&
    typeof fields === 'object' &&
    fields !== null
  );
}

/**
 * Listens for sign-ins that come back for the game this tab has open.
 *
 * @param readPreview - Reads the open game and its preview at the moment a sign-in arrives.
 * @param showInPreview - Loads an address in the preview's frame; false when there is no frame to load it in, which
 *   leaves the sign-in to another tab.
 * @returns Stops listening.
 */
export function listenForSignInReturns(
  readPreview: () => OpenPreview,
  showInPreview: (address: { url: string; path: string }) => boolean,
): () => void {
  if (typeof BroadcastChannel === 'undefined') {
    return () => undefined;
  }

  const channel = new BroadcastChannel(SIGN_IN_RETURN_CHANNEL);
  const takenIds = new Set<string>();

  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isArrivedSignIn(data) || takenIds.has(data.id)) {
      return;
    }

    const { gameKey, baseUrl } = readPreview();

    if (gameKey !== data.gameKey || !baseUrl) {
      return;
    }

    const address = previewSignInAddress(baseUrl, data.page, data.fields);

    if (!address || !showInPreview(address)) {
      return;
    }

    takenIds.add(data.id);
    channel.postMessage({ type: SIGN_IN_TAKEN, id: data.id, address: previewUrlWithPath(baseUrl, address.path) });
  };

  return () => channel.close();
}
