/**
 * The shop's admin routes besides products (D16, D17, D21, D58): the game's Xsolla keys, its orders read live,
 * grants by hand and taking them back, unmatched orders granted by hand, and the switch to real payments.
 *
 * - `POST /admin/xsolla-keys` keeps the keys in Vault and answers only their Vault names.
 * - `POST /admin/orders` reads one page of orders (each Xsolla order with its Publisher Account link), the
 *   subscriptions that still count, and the real totals by currency. A read: it works with the backend offline.
 * - `POST /admin/grant`, `/admin/revoke`, `/admin/unmatched/resolve` grant and take back by hand
 *   (`source_ref = manual:<uuid>`).
 * - `POST /admin/live-payments` turns real payments on only when the keys work (a test token from Xsolla), a product
 *   is for sale and in step, and the payment address has received a message; it warns about a free Supabase plan.
 *
 * The router checks the admin key and, for every change, that the backend is online. No key is ever logged or
 * answered.
 */
import { answerOk, HTTP_STATUS, readJsonObject, refuse, type RouteAnswer } from './answers';
import type { FunctionEnvironment } from './environment';
import {
  callKitService,
  gameIdOf,
  readXsollaKeys,
  refuseKitCode,
  type ProductKind,
  type XsollaKeys,
} from './admin-products';
import { XsollaGateway, type XsollaBuyer, type XsollaTokenResult } from './xsolla-gateway';
import { recordPaymentEvent } from './xsolla-messages';

/** A transaction's page in Xsolla's Publisher Account: `<root>/<merchant>/projects/<project>/transactions/<id>`. */
export const XSOLLA_PUBLISHER_ROOT = 'https://publisher.xsolla.com';

/** The checks real payments need, in the order they are reported. */
export type LivePaymentsCheck = 'keys_work' | 'product_for_sale' | 'message_received';

/** The Supabase plans the App Builder can report for the developer's organisation. */
const SUPABASE_PLANS = new Set(['free', 'pro', 'team', 'enterprise', 'unknown']);

/** The warning given when real payments go on in a project on Supabase's free plan (it pauses when unused). */
const FREE_PLAN_WARNING = 'supabase_free_plan';

/** The Xsolla statuses that mean the API key was refused. */
const KEY_REFUSED_STATUSES = new Set<number>([HTTP_STATUS.unauthorized, HTTP_STATUS.forbidden]);

/** HTTP 409, a change refused because of the game's state. */
const HTTP_CONFLICT = 409;

/** The keys `save_xsolla_keys` takes, by their body names. */
const XSOLLA_KEY_FIELDS = ['projectId', 'merchantId', 'apiKey', 'companyApiKey', 'webhookSecret'] as const;

/** The longest Discord id taken. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** A product id, as the kit requires it. */
const PRODUCT_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** A grant's source, as the kit writes it. */
const SOURCE_REF_PATTERN = /^(manual|order|subscription|import):[A-Za-z0-9:_.-]{1,200}$/;

/** The buyer of the key check's test token: no real player. */
const KEY_CHECK_BUYER: XsollaBuyer = {
  userId: 'codewrx-key-check',
  displayName: 'codewrx key check',
  email: null,
  country: 'US',
  ipv4Address: null,
};

/** One order as `codewrx_private.admin_orders` answers it. */
interface OrderRow {
  provider: string;
  orderId: string;
  transactionId: string | null;
  [field: string]: unknown;
}

/** What `codewrx_private.admin_orders` answers. */
interface OrdersPage {
  orders: OrderRow[];
  subscriptions: unknown[];
  totals: unknown[];
  total: number;
}

/** What `codewrx_private.live_payment_checks` answers. */
interface LivePaymentFacts {
  productForSale: boolean;
  messageReceived: boolean;
  checkProduct: { kind: ProductKind; xsollaSku: string; xsollaPlanId: string } | null;
}

/** A hand grant's request: who, what, how many. */
interface GrantRequest {
  discordId: string;
  productId: string;
  quantity: number;
}

/**
 * Handles `POST /admin/xsolla-keys` with `{ gameId, keys: { projectId?, merchantId?, apiKey?, companyApiKey?,
 * webhookSecret? } }`. An empty or missing key keeps the stored one. The keys go to Vault and never come back.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, stored: string[] }` — the Vault names written, never a value. Refusals: `invalid_request`,
 * `not_found`.
 */
export async function saveXsollaKeys(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);
  const keys = body?.keys;

  if (!gameId || typeof keys !== 'object' || keys === null || Array.isArray(keys)) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const givenKeys: Record<string, string> = {};

  for (const field of XSOLLA_KEY_FIELDS) {
    const value = (keys as Record<string, unknown>)[field];

    if (value !== undefined && value !== null && typeof value !== 'string') {
      return refuse(HTTP_STATUS.badRequest, 'invalid_request');
    }

    if (typeof value === 'string') {
      givenKeys[field] = value;
    }
  }

  const saved = await callKitService<{ stored: string[] }>(environment, 'save_xsolla_keys', {
    game_id: gameId,
    keys: givenKeys,
  });

  return saved.ok ? answerOk({ stored: saved.data.stored }) : refuseKitCode(saved.code);
}

/**
 * Handles `POST /admin/orders` with `{ gameId, page?, pageSize? }`. A read: works with the backend offline (D58).
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, orders, subscriptions, totals, total }`; each order carries `xsollaLink` (its Publisher
 * Account page, or `null` when it is not an Xsolla order or the ids are unknown). Refusals: `invalid_request`,
 * `not_found`.
 */
export async function listOrders(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);

  if (!gameId) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const page = await callKitService<OrdersPage>(environment, 'admin_orders', {
    game_id: gameId,
    page: wholeNumberOrNull(body?.page),
    page_size: wholeNumberOrNull(body?.pageSize),
  });

  if (!page.ok) {
    return refuseKitCode(page.code);
  }

  const keys = await readXsollaKeys(environment, gameId);
  const linkIds = keys.ok ? keys.data : null;

  return answerOk({
    orders: page.data.orders.map((order) => ({ ...order, xsollaLink: xsollaLinkOf(order, linkIds) })),
    subscriptions: page.data.subscriptions,
    totals: page.data.totals,
    total: page.data.total,
  });
}

/**
 * Handles `POST /admin/grant` with `{ gameId, discordId, productId, quantity }`: grants a product by hand.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, sourceRef }` (`manual:<uuid>`). Refusals: `invalid_request`, `not_found`, `player_unknown`,
 * `product_unknown`.
 */
export async function grantByHand(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);
  const grant = grantRequestOf(body);

  if (!gameId || !grant) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const granted = await callKitService<{ sourceRef: string }>(environment, 'grant_manually', {
    game_id: gameId,
    discord_id: grant.discordId,
    product_id: grant.productId,
    quantity: grant.quantity,
  });

  return granted.ok ? answerOk({ sourceRef: granted.data.sourceRef }) : refuseKitCode(granted.code);
}

/**
 * Handles `POST /admin/revoke` with `{ gameId, sourceRef }`: takes back every grant of that source.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, revoked: <rows> }`. Refusals: `invalid_request`, `not_found` (nothing of it still counts).
 */
export async function revokeGrant(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);
  const sourceRef = body?.sourceRef;

  if (!gameId || typeof sourceRef !== 'string' || !SOURCE_REF_PATTERN.test(sourceRef)) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const revoked = await callKitService<{ revoked: number }>(environment, 'revoke_manually', {
    game_id: gameId,
    source_ref: sourceRef,
  });

  return revoked.ok ? answerOk({ revoked: revoked.data.revoked }) : refuseKitCode(revoked.code);
}

/**
 * Handles `POST /admin/unmatched/resolve` with `{ gameId, unmatchedId, discordId, productId, quantity }`: grants an
 * unmatched paid order by hand and marks it resolved.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, sourceRef }`. Refusals: `invalid_request`, `not_found`, `already_resolved`,
 * `player_unknown`, `product_unknown`.
 */
export async function resolveUnmatchedOrder(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);
  const grant = grantRequestOf(body);
  const unmatchedId = wholeNumberOrNull(body?.unmatchedId);

  if (!gameId || !grant || unmatchedId === null || unmatchedId < 1) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const resolved = await callKitService<{ sourceRef: string }>(environment, 'resolve_unmatched', {
    game_id: gameId,
    unmatched_id: unmatchedId,
    discord_id: grant.discordId,
    product_id: grant.productId,
    quantity: grant.quantity,
  });

  return resolved.ok ? answerOk({ sourceRef: resolved.data.sourceRef }) : refuseKitCode(resolved.code);
}

/**
 * Handles `POST /admin/live-payments` with `{ gameId, on: boolean, supabasePlan }`. Turning on runs every check
 * first; turning off always works.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, livePayments, warnings }` (`warnings` holds `supabase_free_plan` when turned on in a
 * project on Supabase's free plan), or `409 { ok: false, reason: 'checks_failed', failed: LivePaymentsCheck[] }`.
 * Other refusals: `invalid_request`, `not_found`.
 */
export async function setLivePayments(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const gameId = gameIdOf(body);
  const supabasePlan = body?.supabasePlan ?? 'unknown';

  if (
    !gameId ||
    typeof body?.on !== 'boolean' ||
    typeof supabasePlan !== 'string' ||
    !SUPABASE_PLANS.has(supabasePlan)
  ) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  if (body.on) {
    const failed = await failedLivePaymentChecks(environment, gameId);

    if (!Array.isArray(failed)) {
      return failed;
    }

    if (failed.length > 0) {
      return { status: HTTP_CONFLICT, body: { ok: false, reason: 'checks_failed', failed } };
    }
  }

  const switched = await callKitService<{ livePayments: boolean }>(environment, 'set_live_payments', {
    game_id: gameId,
    turned_on: body.on,
  });

  if (!switched.ok) {
    return refuseKitCode(switched.code);
  }

  const warnings = body.on && supabasePlan === 'free' ? [FREE_PLAN_WARNING] : [];

  return answerOk({ livePayments: switched.data.livePayments, warnings });
}

/**
 * Runs the checks real payments need: the keys are stored and Xsolla makes a test token with them, a product is for
 * sale and in step, and the payment address has received a verified message.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @returns The checks that failed (empty when all pass), or a refusal when they could not be run.
 */
async function failedLivePaymentChecks(
  environment: FunctionEnvironment,
  gameId: string,
): Promise<LivePaymentsCheck[] | RouteAnswer> {
  const facts = await callKitService<LivePaymentFacts>(environment, 'live_payment_checks', { game_id: gameId });

  if (!facts.ok) {
    return refuseKitCode(facts.code);
  }

  const keys = await readXsollaKeys(environment, gameId);

  if (!keys.ok) {
    return refuseKitCode(keys.code);
  }

  const failed: LivePaymentsCheck[] = [];

  if (!(await keysWork(environment, gameId, keys.data, facts.data))) {
    failed.push('keys_work');
  }

  if (!facts.data.productForSale) {
    failed.push('product_for_sale');
  }

  if (!facts.data.messageReceived) {
    failed.push('message_received');
  }

  return failed;
}

/**
 * Whether the game's keys work: all four are stored and, when a product is for sale, Xsolla makes a test (sandbox)
 * token for it. A refused key is recorded as the last payment failure.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param keys - The stored keys.
 * @param facts - What the database knows (the product to make a token for).
 * @returns `true` when the keys work.
 */
async function keysWork(
  environment: FunctionEnvironment,
  gameId: string,
  keys: XsollaKeys,
  facts: LivePaymentFacts,
): Promise<boolean> {
  if (!keys.projectId || !keys.merchantId || !keys.apiKey || !keys.webhookSecret) {
    return false;
  }

  if (!facts.checkProduct) {
    return true;
  }

  const token = await requestCheckToken(environment, keys, facts.checkProduct);

  if (token.outcome === 'failed' && token.status !== null && KEY_REFUSED_STATUSES.has(token.status)) {
    await recordPaymentEvent(environment, gameId, null, 'xsolla_key_refused');
  }

  return token.outcome === 'ok';
}

/**
 * Asks Xsolla for a sandbox token for one product, as a checkout would, without recording a checkout.
 *
 * @param environment - The function's settings.
 * @param keys - The stored keys.
 * @param product - The product.
 * @returns The token result.
 */
function requestCheckToken(
  environment: FunctionEnvironment,
  keys: XsollaKeys,
  product: NonNullable<LivePaymentFacts['checkProduct']>,
): Promise<XsollaTokenResult> {
  const gateway = new XsollaGateway(
    {
      projectId: keys.projectId ?? '',
      merchantId: keys.merchantId,
      apiKey: keys.apiKey ?? '',
      companyApiKey: keys.companyApiKey,
      sandbox: true,
    },
    environment.fetchFunction,
  );
  const checkoutId = `key-check-${crypto.randomUUID()}`;

  if (product.kind === 'subscription') {
    return gateway.createSubscriptionToken({ buyer: KEY_CHECK_BUYER, planId: product.xsollaPlanId, checkoutId });
  }

  return gateway.createItemToken({ buyer: KEY_CHECK_BUYER, sku: product.xsollaSku, quantity: 1, checkoutId });
}

/**
 * An order's page in Xsolla's Publisher Account.
 *
 * @param order - The order.
 * @param keys - The game's keys (only the merchant and project ids are used), or `null` when unreadable.
 * @returns The address, or `null` when it is not an Xsolla order or an id is unknown.
 */
function xsollaLinkOf(order: OrderRow, keys: XsollaKeys | null): string | null {
  if (order.provider !== 'xsolla' || !order.transactionId || !keys?.merchantId || !keys.projectId) {
    return null;
  }

  const path = [keys.merchantId, 'projects', keys.projectId, 'transactions', order.transactionId]
    .map(encodeURIComponent)
    .join('/');

  return `${XSOLLA_PUBLISHER_ROOT}/${path}`;
}

/**
 * Checks a hand grant's player, product and quantity shapes; the database checks the values.
 *
 * @param body - The parsed body, or `null`.
 * @returns The grant, or `null`.
 */
function grantRequestOf(body: Record<string, unknown> | null): GrantRequest | null {
  const quantity = wholeNumberOrNull(body?.quantity ?? 1);

  if (
    typeof body?.discordId !== 'string' ||
    !DISCORD_ID_PATTERN.test(body.discordId) ||
    typeof body.productId !== 'string' ||
    !PRODUCT_ID_PATTERN.test(body.productId) ||
    quantity === null
  ) {
    return null;
  }

  return { discordId: body.discordId, productId: body.productId, quantity };
}

/**
 * A whole number from a body field.
 *
 * @param value - The field.
 * @returns The number, or `null` when it is missing or not a whole number.
 */
function wholeNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}
