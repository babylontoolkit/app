/**
 * Where a CODEWRX sign-in may send a player back to (codewrx-player-services D18, D19).
 *
 * A sign-in ends by returning to the game's own page with a single-use code, so the page it returns to must be one
 * the game's developer controls. Addresses are matched by origin, never by path (the preview's path changes).
 * Allowed for a game:
 *
 * - the App Builder's own origin (the preview) and its two local servers (`FIXED_ALLOWED_ADDRESSES`);
 * - origins the developer added in the Sign-in section, at most 50;
 * - a `*.codewrx.games` origin whose published game belongs to the game's owner and was not removed by staff.
 *
 * A published game names no project (SPEC §4.8), so a published address is tied to the owner, not to one project.
 * These helpers read the registry row they are given and the published game store, never the project store.
 */
import { FIXED_ALLOWED_ADDRESSES } from '~/lib/.server/game-backend/status';
import { shareIdFromText } from '~/lib/.server/share/gallery';
import { getPublishedGameStore, type PublishedGame } from '~/lib/.server/share/published-games';
import type { PlayerServicesGame } from './games';

/** The most origins a developer may add. */
export const MAXIMUM_RETURN_ADDRESSES = 50;

/**
 * An address a developer may add: any `https://` address or a `http://localhost:<port>` one. The same rule as the
 * allowed addresses of a Game Backend's sign-in (`ALLOWED_ADDRESS_PATTERN` in the backend sign-in route).
 */
const RETURN_ADDRESS_PATTERN = /^(?:https:\/\/[^\s,]+|http:\/\/localhost:\d{1,5}(?:\/[^\s,]*)?)$/;

/** The only host a sign-in may return to without `https:`. */
const LOCAL_HOST_NAME = 'localhost';

/**
 * The origin of an address a sign-in could return to at all.
 *
 * @param address - Any address.
 * @returns Its origin, or `null` when it does not parse or is neither `https:` nor `http:` on `localhost`.
 */
function returnableOriginOf(address: string): string | null {
  let parsedAddress: URL;

  try {
    parsedAddress = new URL(address);
  } catch {
    return null;
  }

  const isLocalServer = parsedAddress.protocol === 'http:' && parsedAddress.hostname === LOCAL_HOST_NAME;

  return parsedAddress.protocol === 'https:' || isLocalServer ? parsedAddress.origin : null;
}

/**
 * Checks and normalises a developer's address to its origin.
 *
 * @param address - What the developer typed, e.g. `https://play.example.com/game`.
 * @returns The origin, e.g. `https://play.example.com`, or `null` when the address is not `https://…` or
 *   `http://localhost:<port>`.
 */
export function returnOriginOf(address: unknown): string | null {
  const trimmedAddress = typeof address === 'string' ? address.trim() : '';

  if (!RETURN_ADDRESS_PATTERN.test(trimmedAddress)) {
    return null;
  }

  return returnableOriginOf(trimmedAddress);
}

/**
 * The owner's published game at an origin.
 *
 * @param game - The game being signed in to.
 * @param origin - An origin, e.g. `https://kart-racer-k7m2p9qx4nrt.codewrx.games`.
 * @param context - The Remix load context.
 * @returns The published game, or `null` when the origin is not a published game's, the game belongs to another
 *   account, or staff removed it.
 */
async function ownPublishedGameAt(
  game: PlayerServicesGame,
  origin: string,
  context: unknown,
): Promise<PublishedGame | null> {
  // Only the origin is read, so a share id in the path of somebody else's site can never be mistaken for a game.
  const shareId = shareIdFromText(origin, context);

  if (!shareId) {
    return null;
  }

  const published = await getPublishedGameStore(context).get(shareId);

  if (!published || published.userId !== game.ownerId || published.removedAt) {
    return null;
  }

  return published;
}

/**
 * Whether a sign-in for this game may return to this address (D18).
 *
 * @param game - The game being signed in to.
 * @param returnTo - The address the game's page asked to return to. Only its origin is compared.
 * @param appOrigin - The App Builder's own origin, e.g. `https://codewrx.ai`.
 * @param context - The Remix load context.
 * @returns True for the App Builder's origin, its local servers, an origin the developer added and the owner's own
 *   published games; false for anything else.
 */
export async function isReturnAddressAllowed(
  game: PlayerServicesGame,
  returnTo: string,
  appOrigin: string,
  context: unknown,
): Promise<boolean> {
  const origin = returnableOriginOf(returnTo);

  if (origin === null) {
    return false;
  }

  const alwaysAllowedOrigins: readonly string[] = [
    returnableOriginOf(appOrigin) ?? appOrigin,
    ...FIXED_ALLOWED_ADDRESSES,
  ];

  if (alwaysAllowedOrigins.includes(origin) || game.returnAddresses.includes(origin)) {
    return true;
  }

  return (await ownPublishedGameAt(game, origin, context)) !== null;
}

/**
 * The title of the owner's published game at this address, for the question page of a game with no name (D19).
 *
 * @param game - The game being signed in to.
 * @param returnTo - The address the sign-in came from.
 * @param context - The Remix load context.
 * @returns The published game's title, or `null` when the address is not one of the owner's published games or the
 *   game has no title.
 */
export async function publishedTitleAt(
  game: PlayerServicesGame,
  returnTo: string,
  context: unknown,
): Promise<string | null> {
  const origin = returnableOriginOf(returnTo);

  if (origin === null) {
    return null;
  }

  const published = await ownPublishedGameAt(game, origin, context);
  const title = published?.title.trim() ?? '';

  return title.length > 0 ? title : null;
}
