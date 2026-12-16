/**
 * `POST /shop/checkout` — a player starts a purchase (D48, *Control flow* "Purchase"): the player's token is
 * checked, `codewrx.read_profile` runs with it (so the backend must be online and the game's play mode must let
 * them play, exactly as for every player call), `begin_checkout` records who buys what, and Xsolla makes a payment
 * token carrying the checkout id. The answer is the Pay Station address; nothing is granted here — only Xsolla's
 * paid message does that.
 *
 * Buying is refused inside a Discord Activity (an `origin` ending in `.discordsays.com`): Pay Station cannot open
 * there. When Xsolla refuses the game's API key (401 or 403) the answer names it, `xsolla_key_refused`, and it is
 * recorded as the game's last payment failure for the Shop status. Browsers call it, so it answers CORS.
 */
import {
  answerOk,
  bearerTokenOf,
  HTTP_STATUS,
  readJsonObject,
  refuse,
  statusForDatabaseCode,
  type RouteAnswer,
} from './answers';
import { readAccountOfToken } from './auth-admin';
import type { FunctionEnvironment } from './environment';
import { callRpc } from './postgrest';
import { XsollaGateway, type XsollaBuyer, type XsollaTokenResult } from './xsolla-gateway';
import { recordPaymentEvent } from './xsolla-messages';

/** The host suffix of a Discord Activity's address. */
const ACTIVITY_HOST_SUFFIX = '.discordsays.com';

/** The Xsolla statuses that mean the API key was refused. */
const KEY_REFUSED_STATUSES = new Set<number>([HTTP_STATUS.unauthorized, HTTP_STATUS.forbidden]);

/** HTTP 502, when Xsolla failed to make a token. */
const BAD_GATEWAY = 502;

/** The domain of the placeholder address an Activity-made account carries; never sent to Xsolla. */
const PLACEHOLDER_EMAIL_SUFFIX = '.invalid';

/** Cloudflare's country header; `XX` (unknown) and `T1` (Tor) say nothing. */
const COUNTRY_HEADER = 'cf-ipcountry';
const UNKNOWN_COUNTRIES = new Set(['XX', 'T1']);

/** Refusals about the purchase itself, and their statuses. */
const SHOP_REFUSAL_STATUS: Record<string, number> = {
  product_unknown: HTTP_STATUS.notFound,
  not_for_sale: HTTP_STATUS.badRequest,
  not_on_invite_list: HTTP_STATUS.forbidden,
  not_allowed_to_play: HTTP_STATUS.forbidden,
};

/** The checkout request's body, checked. */
interface CheckoutRequest {
  gameId: string;
  productId: string;
  quantity: number;
}

/** What `codewrx.read_profile` answers that the buyer needs. */
interface PlayerProfile {
  playerId: string;
  displayName: string;
}

/** What `codewrx_private.begin_checkout` answers. */
interface BegunCheckout {
  checkoutId: string;
  kind: string;
  xsollaSku: string;
  xsollaPlanId: string;
  quantity: number;
  isTest: boolean;
}

/** What `codewrx_private.xsolla_keys` answers (secrets: never logged, never answered). */
interface XsollaKeys {
  projectId: string | null;
  merchantId: string | null;
  apiKey: string | null;
  companyApiKey: string | null;
}

/**
 * Handles `POST /shop/checkout` with `Authorization: Bearer <player token>` and `{ gameId, productId, quantity? }`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, payStationUrl, checkoutId }`. Refusals: `unavailable_in_activity` (403),
 * `sign_in_required` (401), `invalid_request`, `backend_offline` (503), `not_on_invite_list`, `not_found`,
 * `product_unknown`, `not_for_sale`, `shop_not_configured` (503: no Xsolla keys), `xsolla_key_refused` (502),
 * `xsolla_unavailable` (502).
 */
export async function startCheckout(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  if (isActivityOrigin(request.headers.get('origin'))) {
    return refuse(HTTP_STATUS.forbidden, 'unavailable_in_activity');
  }

  const accessToken = bearerTokenOf(request);
  const account = accessToken ? await readAccountOfToken(environment, accessToken) : null;

  if (!accessToken || !account) {
    return refuse(HTTP_STATUS.unauthorized, 'sign_in_required');
  }

  const purchase = checkoutRequestOf(await readJsonObject(request));

  if (!purchase) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const profile = await callRpc<PlayerProfile>(
    environment,
    'codewrx',
    'read_profile',
    { game_id: purchase.gameId },
    accessToken,
  );

  if (!profile.ok) {
    return refuse(statusForShopCode(profile.code), profile.code);
  }

  const keys = await callRpc<XsollaKeys>(
    environment,
    'codewrx_private',
    'xsolla_keys',
    { game_id: purchase.gameId },
    environment.secretKey,
  );

  if (!keys.ok) {
    return refuse(statusForShopCode(keys.code), keys.code);
  }

  const checkout = await callRpc<BegunCheckout>(
    environment,
    'codewrx_private',
    'begin_checkout',
    { game_id: purchase.gameId, user_id: account.id, product_id: purchase.productId, quantity: purchase.quantity },
    environment.secretKey,
  );

  if (!checkout.ok) {
    return refuse(statusForShopCode(checkout.code), checkout.code);
  }

  const isSubscription = checkout.data.kind === 'subscription';

  if (!hasKeysFor(keys.data, isSubscription)) {
    return refuse(HTTP_STATUS.serviceUnavailable, 'shop_not_configured');
  }

  const buyer: XsollaBuyer = {
    userId: profile.data.playerId,
    displayName: profile.data.displayName,
    email: account.email && !account.email.endsWith(PLACEHOLDER_EMAIL_SUFFIX) ? account.email : null,
    country: countryOf(request),
    ipv4Address: buyerIpv4AddressOf(request),
  };
  const token = await requestToken(environment, keys.data, checkout.data, buyer);

  if (token.outcome === 'ok') {
    return answerOk({ payStationUrl: token.payStationUrl, checkoutId: checkout.data.checkoutId });
  }

  if (token.status !== null && KEY_REFUSED_STATUSES.has(token.status)) {
    await recordPaymentEvent(environment, purchase.gameId, null, 'xsolla_key_refused');

    return refuse(BAD_GATEWAY, 'xsolla_key_refused');
  }

  return refuse(BAD_GATEWAY, 'xsolla_unavailable');
}

/**
 * Asks Xsolla for the checkout's token: a subscription token for a subscription, an item token otherwise.
 *
 * @param environment - The function's settings.
 * @param keys - The game's Xsolla keys (checked by `hasKeysFor`).
 * @param checkout - The checkout.
 * @param buyer - The buyer.
 * @returns The token result.
 */
function requestToken(
  environment: FunctionEnvironment,
  keys: XsollaKeys,
  checkout: BegunCheckout,
  buyer: XsollaBuyer,
): Promise<XsollaTokenResult> {
  const gateway = new XsollaGateway(
    {
      projectId: keys.projectId ?? '',
      merchantId: keys.merchantId,
      apiKey: keys.apiKey ?? '',
      companyApiKey: keys.companyApiKey,
      sandbox: checkout.isTest,
    },
    environment.fetchFunction,
  );

  if (checkout.kind === 'subscription') {
    return gateway.createSubscriptionToken({ buyer, planId: checkout.xsollaPlanId, checkoutId: checkout.checkoutId });
  }

  return gateway.createItemToken({
    buyer,
    sku: checkout.xsollaSku,
    quantity: checkout.quantity,
    checkoutId: checkout.checkoutId,
  });
}

/**
 * Whether the game has the keys this purchase needs: project id and API key, plus the merchant id for a
 * subscription.
 *
 * @param keys - The stored keys.
 * @param isSubscription - Whether a subscription is bought.
 * @returns `true` when the token can be asked for.
 */
function hasKeysFor(keys: XsollaKeys, isSubscription: boolean): boolean {
  const hasItemKeys = Boolean(keys.projectId && keys.apiKey);

  return isSubscription ? hasItemKeys && Boolean(keys.merchantId) : hasItemKeys;
}

/**
 * Checks the checkout body's shape; the database checks the values.
 *
 * @param body - The parsed body, or `null`.
 * @returns The request, or `null`.
 */
function checkoutRequestOf(body: Record<string, unknown> | null): CheckoutRequest | null {
  const quantity = body?.quantity ?? 1;

  if (typeof body?.gameId !== 'string' || typeof body.productId !== 'string') {
    return null;
  }

  if (typeof quantity !== 'number' || !Number.isInteger(quantity)) {
    return null;
  }

  return { gameId: body.gameId, productId: body.productId, quantity };
}

/**
 * Whether a request comes from a Discord Activity.
 *
 * @param origin - The `Origin` header, or `null`.
 * @returns `true` for an `https://<id>.discordsays.com` origin.
 */
function isActivityOrigin(origin: string | null): boolean {
  if (!origin) {
    return false;
  }

  try {
    return new URL(origin).hostname.endsWith(ACTIVITY_HOST_SUFFIX);
  } catch {
    return false;
  }
}

/**
 * The buyer's country from Cloudflare's header (Supabase's edge sits behind it).
 *
 * @param request - The request.
 * @returns Two upper-case letters, or `null`.
 */
function countryOf(request: Request): string | null {
  const country = (request.headers.get(COUNTRY_HEADER) ?? '').trim().toUpperCase();

  return /^[A-Z]{2}$/.test(country) && !UNKNOWN_COUNTRIES.has(country) ? country : null;
}

/**
 * The buyer's public IPv4 address: the first one in `x-forwarded-for`. Xsolla takes no IPv6, and a private
 * address says nothing about the country.
 *
 * @param request - The request.
 * @returns The address, or `null`.
 */
function buyerIpv4AddressOf(request: Request): string | null {
  const addresses = (request.headers.get('x-forwarded-for') ?? '').split(',').map((address) => address.trim());

  return addresses.find(isPublicIpv4Address) ?? null;
}

/**
 * Whether an address is a public IPv4 address.
 *
 * @param address - The address.
 * @returns `false` for anything not dotted-quad, and for private, loopback, link-local and shared ranges.
 */
function isPublicIpv4Address(address: string): boolean {
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address)?.slice(1).map(Number);

  if (!octets || octets.some((octet) => octet > 255)) {
    return false;
  }

  const [first, second] = octets;
  const isPrivate =
    first === 10 ||
    first === 127 ||
    first === 0 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127) ||
    first >= 224;

  return !isPrivate;
}

/**
 * The status a shop refusal is answered with.
 *
 * @param code - The code `callRpc` returned.
 * @returns The HTTP status.
 */
function statusForShopCode(code: string): number {
  return SHOP_REFUSAL_STATUS[code] ?? statusForDatabaseCode(code);
}
