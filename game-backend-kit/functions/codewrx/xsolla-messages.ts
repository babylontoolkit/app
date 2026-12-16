/**
 * `POST /xsolla/<game_id>` — the game's payment address: Xsolla's signed messages about orders, refunds and
 * subscriptions (D48). Ported from the game server's `XsollaWebhook.ts` (reading a message) and
 * `PaymentsPublicApi.ts` (what each message does), with the four fixes in:
 *
 * 1. `order.mode === 'sandbox'` makes a test order;
 * 2. every line of `items` counts, not only the first;
 * 3. the transaction is read from `transaction` and from `billing.transaction`;
 * 4. `partial_refund` is recorded and the items are kept.
 *
 * The signature is checked over the exact bytes before anything is parsed; a wrong one is answered
 * `400 INVALID_SIGNATURE` and recorded as the game's last failure (`signature`), so the panel can say the secret
 * is stale. What a message grants is decided in the database (`apply_paid_order` & co., one transaction each),
 * and Xsolla gets `200` only after that transaction committed; a database failure is `500`, so Xsolla sends
 * again. Works while the backend is offline (D58): a payment is always recorded. No CORS: a browser never calls it.
 */
import { HTTP_STATUS, type RouteAnswer } from './answers';
import type { FunctionEnvironment } from './environment';
import { callRpc, type RpcResult } from './postgrest';
import { XSOLLA_CHECKOUT_PARAMETER } from './xsolla-gateway';
import { verifyXsollaSignature } from './xsolla-signature';

/** The largest message read, in bytes. */
export const XSOLLA_MAXIMUM_MESSAGE_BYTES = 262144;

/** Xsolla's error codes. */
const INVALID_SIGNATURE = 'INVALID_SIGNATURE';
const INVALID_USER = 'INVALID_USER';
const INVALID_PARAMETER = 'INVALID_PARAMETER';
const SERVER_ERROR = 'SERVER_ERROR';

/** HTTP 413, for a message over the size limit. */
const PAYLOAD_TOO_LARGE = 413;

/** A game id as the kit allows it. */
const GAME_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The longest game id. */
const MAXIMUM_GAME_ID_LENGTH = 64;

/** The player id Xsolla carries: `discord:<snowflake>`. */
const PLAYER_ID_PATTERN = /^discord:(\d{1,25})$/;

/** The subscription message types. */
const SUBSCRIPTION_TYPES = [
  'create_subscription',
  'update_subscription',
  'cancel_subscription',
  'non_renewal_subscription',
] as const;

/** A subscription message type. */
export type XsollaSubscriptionType = (typeof SUBSCRIPTION_TYPES)[number];

/** What names an order in a message. */
export interface XsollaOrderReference {
  /** The player Xsolla names, or `null`. */
  playerId: string | null;

  /** Xsolla's order id, or `null`. */
  orderId: string | null;

  /** Xsolla's transaction id (`transaction`, `billing.transaction` or the order's invoice), or `null`. */
  transactionId: string | null;

  /** The kit's checkout id sent back (`custom_parameters.checkout_id`, else an `external_id`), or `null`. */
  checkoutId: string | null;
}

/** One line of a paid order. */
export interface XsollaOrderLine {
  sku: string;

  /** How many (1 when Xsolla names no whole positive number). */
  quantity: number;
}

/** A paid order. */
export interface XsollaPaidOrder extends XsollaOrderReference {
  /** `sandbox` for a test order. */
  mode: string | null;

  amount: number | null;
  currency: string | null;

  /** Every line with a SKU. */
  items: XsollaOrderLine[];
}

/** A subscription change. */
export interface XsollaSubscriptionChange {
  playerId: string | null;
  planId: string | null;
  subscriptionId: string | null;
  checkoutId: string | null;

  /** The end date, else the next charge, as ISO 8601; `null` when neither is a date. */
  activeUntil: string | null;
}

/** A message, read. */
export type XsollaMessage =
  | { type: 'user_validation'; playerId: string | null }
  | { type: 'order_paid'; order: XsollaPaidOrder }
  | { type: 'refund' | 'order_canceled'; reference: XsollaOrderReference }
  | { type: 'partial_refund'; reference: XsollaOrderReference; amount: number | null; currency: string | null }
  | { type: XsollaSubscriptionType; subscription: XsollaSubscriptionChange }
  | { type: 'other'; notificationType: string }
  | { type: 'invalid' };

/** What an `apply_*` database function answers. */
interface AppliedMessage {
  outcome: string;
  reason?: string;
}

/** What handling one message decided, before it is answered. */
interface HandledMessage {
  answer: RouteAnswer;

  /** `false` when the database failed, so nothing more is written. */
  databaseAnswered: boolean;
}

/** A JSON object of a message. */
type JsonObject = Record<string, unknown>;

/**
 * Handles `POST /xsolla/<game_id>` with Xsolla's `Authorization: Signature <hex>`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @param parameters - `{ gameId }` from the path.
 * @returns `200 { ok: true, outcome }`, or Xsolla's error shape `{ error: { code, message } }` with `400`
 * (`INVALID_SIGNATURE`, `INVALID_USER`, `INVALID_PARAMETER`), `413` or `500` (`SERVER_ERROR`: Xsolla sends again).
 */
export async function receiveXsollaMessage(
  request: Request,
  environment: FunctionEnvironment,
  parameters: Record<string, string>,
): Promise<RouteAnswer> {
  const gameId = parameters.gameId ?? '';

  if (!GAME_ID_PATTERN.test(gameId) || gameId.length > MAXIMUM_GAME_ID_LENGTH) {
    return { status: HTTP_STATUS.notFound, body: { ok: false, reason: 'not_found' } };
  }

  const rawBytes = await readBodyBytes(request);

  if (rawBytes === null) {
    return refuseMessage(PAYLOAD_TOO_LARGE, INVALID_PARAMETER, 'The message is too large.');
  }

  const keys = await callService<{ webhookSecret: string | null }>(environment, 'xsolla_keys', { game_id: gameId });

  if (!keys.ok) {
    return refuseMessage(HTTP_STATUS.serverError, SERVER_ERROR, 'The backend could not read the payment settings.');
  }

  const isSigned = await verifyXsollaSignature(rawBytes, request.headers.get('authorization'), keys.data.webhookSecret);

  if (!isSigned) {
    await recordPaymentEvent(environment, gameId, null, 'signature');

    return refuseMessage(HTTP_STATUS.badRequest, INVALID_SIGNATURE, 'The signature does not match.');
  }

  const message = parseXsollaMessage(new TextDecoder().decode(rawBytes));
  const handled = await handleMessage(environment, gameId, message);

  if (handled.databaseAnswered) {
    await recordPaymentEvent(environment, gameId, typeOf(message), null);
  }

  return handled.answer;
}

/**
 * Reads a message body as text into a typed message. Lenient about missing fields; never throws.
 *
 * @param rawText - The body.
 * @returns The message, `other` for a type the kit does not act on, or `invalid` for a body that is not a JSON
 * object.
 */
export function parseXsollaMessage(rawText: string): XsollaMessage {
  const body = parseJsonObject(rawText);

  if (body === null) {
    return { type: 'invalid' };
  }

  const notificationType = textOf(body.notification_type) ?? '';
  const subscriptionType = SUBSCRIPTION_TYPES.find((type) => type === notificationType);

  if (notificationType === 'user_validation') {
    return { type: 'user_validation', playerId: textOf(objectOf(body.user)?.id) };
  }

  if (notificationType === 'order_paid') {
    return { type: 'order_paid', order: paidOrderOf(body) };
  }

  if (notificationType === 'refund' || notificationType === 'order_canceled') {
    return { type: notificationType, reference: orderReferenceOf(body) };
  }

  if (notificationType === 'partial_refund') {
    const refundDetails = objectOf(body.refund_details);

    return {
      type: 'partial_refund',
      reference: orderReferenceOf(body),
      amount: numberOf(refundDetails?.amount),
      currency: textOf(refundDetails?.currency),
    };
  }

  if (subscriptionType) {
    return { type: subscriptionType, subscription: subscriptionChangeOf(body) };
  }

  return { type: 'other', notificationType };
}

/**
 * Runs one verified message.
 *
 * @param environment - The function's settings.
 * @param gameId - The game of the payment address.
 * @param message - The message.
 * @returns The answer, and whether the database answered.
 */
async function handleMessage(
  environment: FunctionEnvironment,
  gameId: string,
  message: XsollaMessage,
): Promise<HandledMessage> {
  switch (message.type) {
    case 'user_validation':
      return validateUser(environment, message.playerId);
    case 'order_paid':
      return applyMessage(environment, 'apply_paid_order', { game_id: gameId, order: { ...message.order } });
    case 'refund':
    case 'order_canceled':
      return applyMessage(environment, 'apply_refund', {
        game_id: gameId,
        refund: { ...message.reference, kind: message.type },
      });
    case 'partial_refund':
      return applyMessage(environment, 'apply_partial_refund', {
        game_id: gameId,
        refund: { ...message.reference, amount: message.amount, currency: message.currency },
      });
    case 'invalid':
      return {
        answer: refuseMessage(HTTP_STATUS.badRequest, INVALID_PARAMETER, 'The message is not a JSON object.'),
        databaseAnswered: true,
      };
    case 'other':
      return { answer: acceptMessage('acknowledged'), databaseAnswered: true };
    default:
      return applyMessage(environment, 'apply_subscription', {
        game_id: gameId,
        subscription: {
          ...message.subscription,
          type: message.type,
          discordId: discordIdOf(message.subscription.playerId),
        },
      });
  }
}

/**
 * `user_validation`: Xsolla asks whether the player exists. A `discord:<id>` this backend knows is accepted.
 *
 * @param environment - The function's settings.
 * @param playerId - The id Xsolla names.
 * @returns `200`, or `400 INVALID_USER`.
 */
async function validateUser(environment: FunctionEnvironment, playerId: string | null): Promise<HandledMessage> {
  const discordId = discordIdOf(playerId);

  if (discordId === null) {
    return { answer: refuseMessage(HTTP_STATUS.badRequest, INVALID_USER, 'Unknown player.'), databaseAnswered: true };
  }

  const account = await callService<string | null>(environment, 'user_id_for_discord', { discord_id: discordId });

  if (!account.ok) {
    return databaseFailed();
  }

  return account.data
    ? { answer: acceptMessage('acknowledged'), databaseAnswered: true }
    : { answer: refuseMessage(HTTP_STATUS.badRequest, INVALID_USER, 'Unknown player.'), databaseAnswered: true };
}

/**
 * Hands a message to one of the database's `apply_*` functions, which do all of it in one transaction.
 *
 * @param environment - The function's settings.
 * @param functionName - `apply_paid_order`, `apply_refund`, `apply_partial_refund` or `apply_subscription`.
 * @param args - Its arguments.
 * @returns `200` with the outcome once stored; `400 INVALID_PARAMETER` for a paid order or subscription that can
 * never be matched (kept in `unmatched_orders`); `500` when the database failed.
 */
async function applyMessage(
  environment: FunctionEnvironment,
  functionName: string,
  args: Record<string, unknown>,
): Promise<HandledMessage> {
  const applied = await callService<AppliedMessage>(environment, functionName, args);

  if (!applied.ok) {
    return databaseFailed();
  }

  const isNeverGrantable = applied.data.outcome === 'unmatched' && functionName !== 'apply_partial_refund';

  if (isNeverGrantable) {
    return {
      answer: refuseMessage(HTTP_STATUS.badRequest, INVALID_PARAMETER, `Not matched: ${applied.data.reason ?? ''}`),
      databaseAnswered: true,
    };
  }

  return { answer: acceptMessage(applied.data.outcome), databaseAnswered: true };
}

/**
 * Records what the payment address saw, for the Shop status. A failure to record changes no answer.
 *
 * @param environment - The function's settings.
 * @param gameId - The game.
 * @param messageType - The verified message's type, or `null`.
 * @param failure - `signature`, `xsolla_key_refused`, or `null`.
 */
export async function recordPaymentEvent(
  environment: FunctionEnvironment,
  gameId: string,
  messageType: string | null,
  failure: string | null,
): Promise<void> {
  await callService<null>(environment, 'record_payment_event', {
    game_id: gameId,
    message_type: messageType,
    failure,
  });
}

/**
 * Calls a service function of the kit.
 *
 * @param environment - The function's settings.
 * @param name - The function in `codewrx_private`.
 * @param args - Its arguments.
 * @returns Its result.
 */
function callService<T>(
  environment: FunctionEnvironment,
  name: string,
  args: Record<string, unknown>,
): Promise<RpcResult<T>> {
  return callRpc<T>(environment, 'codewrx_private', name, args, environment.secretKey);
}

/**
 * The answer when the database did not store a message: Xsolla sends it again.
 *
 * @returns `500 SERVER_ERROR`.
 */
function databaseFailed(): HandledMessage {
  return {
    answer: refuseMessage(HTTP_STATUS.serverError, SERVER_ERROR, 'The backend could not store the message.'),
    databaseAnswered: false,
  };
}

/**
 * A message handled (or a duplicate).
 *
 * @param outcome - What the database did, e.g. `granted` or `duplicate`.
 * @returns `200 { ok: true, outcome }`.
 */
function acceptMessage(outcome: string): RouteAnswer {
  return { status: HTTP_STATUS.ok, body: { ok: true, outcome } };
}

/**
 * Xsolla's error shape, inside the kit's answer contract.
 *
 * @param status - The HTTP status.
 * @param code - Xsolla's code, e.g. `INVALID_SIGNATURE`.
 * @param errorMessage - A short message (never a secret).
 * @returns `{ ok: false, reason, error: { code, message } }`.
 */
function refuseMessage(status: number, code: string, errorMessage: string): RouteAnswer {
  return { status, body: { ok: false, reason: code.toLowerCase(), error: { code, message: errorMessage } } };
}

/**
 * Reads the body's exact bytes.
 *
 * @param request - The request.
 * @returns The bytes, or `null` when over `XSOLLA_MAXIMUM_MESSAGE_BYTES`.
 */
async function readBodyBytes(request: Request): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(await request.arrayBuffer().catch(() => new ArrayBuffer(0)));

  return bytes.length > XSOLLA_MAXIMUM_MESSAGE_BYTES ? null : bytes;
}

/**
 * The type recorded as the game's last message.
 *
 * @param message - The message.
 * @returns Xsolla's `notification_type`, or `invalid`.
 */
function typeOf(message: XsollaMessage): string {
  return message.type === 'other' ? message.notificationType || 'unknown' : message.type;
}

/**
 * The Discord id in a `discord:<id>` player id.
 *
 * @param playerId - The player id, or `null`.
 * @returns The digits, or `null` when it is not a Discord player id.
 */
function discordIdOf(playerId: string | null): string | null {
  return playerId === null ? null : (PLAYER_ID_PATTERN.exec(playerId)?.[1] ?? null);
}

/**
 * The transaction objects of a message: `transaction`, then `billing.transaction` (fix 3).
 *
 * @param body - The message.
 * @returns Both, each `null` when missing.
 */
function transactionsOf(body: JsonObject): (JsonObject | null)[] {
  return [objectOf(body.transaction), objectOf(objectOf(body.billing)?.transaction)];
}

/**
 * The first non-null text among values.
 *
 * @param values - Candidate values, in order.
 * @returns The first that reads as text, or `null`.
 */
function firstTextOf(values: unknown[]): string | null {
  for (const value of values) {
    const text = textOf(value);

    if (text !== null) {
      return text;
    }
  }

  return null;
}

/**
 * Reads what names an order: player, order id, transaction id and checkout id.
 *
 * @param body - The message.
 * @returns The reference.
 */
function orderReferenceOf(body: JsonObject): XsollaOrderReference {
  const order = objectOf(body.order);
  const user = objectOf(body.user);
  const transactions = transactionsOf(body);

  return {
    playerId: firstTextOf([user?.external_id, user?.id]),
    orderId: firstTextOf([
      order?.id,
      objectOf(body.purchase)?.order_id,
      ...transactions.map((transaction) => transaction?.order_id),
    ]),
    transactionId: firstTextOf([...transactions.map((transaction) => transaction?.id), order?.invoice_id]),
    checkoutId: firstTextOf([
      objectOf(body.custom_parameters)?.[XSOLLA_CHECKOUT_PARAMETER],
      ...transactions.map((transaction) => transaction?.external_id),
      order?.external_id,
    ]),
  };
}

/**
 * Reads a paid order: its reference, mode, every line, amount and currency.
 *
 * @param body - The message.
 * @returns The order.
 */
function paidOrderOf(body: JsonObject): XsollaPaidOrder {
  const order = objectOf(body.order);
  const purchaseTotal = objectOf(objectOf(body.purchase)?.total);
  const paymentTotal = objectOf(objectOf(objectOf(body.transaction)?.payment_details)?.payment);

  return {
    ...orderReferenceOf(body),
    mode: textOf(order?.mode),
    items: orderLinesOf(body.items),
    amount: numberOf(order?.amount) ?? numberOf(purchaseTotal?.amount) ?? numberOf(paymentTotal?.amount),
    currency: textOf(order?.currency) ?? textOf(purchaseTotal?.currency) ?? textOf(paymentTotal?.currency),
  };
}

/**
 * Reads a subscription change.
 *
 * @param body - The message.
 * @returns The change.
 */
function subscriptionChangeOf(body: JsonObject): XsollaSubscriptionChange {
  const subscription = objectOf(body.subscription);
  const user = objectOf(body.user);
  const activeUntilText = firstTextOf([subscription?.date_end, subscription?.date_next_charge]);
  const activeUntilMilliseconds = activeUntilText === null ? Number.NaN : Date.parse(activeUntilText);

  return {
    playerId: firstTextOf([user?.id, user?.external_id]),
    planId: textOf(subscription?.plan_id),
    subscriptionId: textOf(subscription?.subscription_id),
    checkoutId: orderReferenceOf(body).checkoutId,
    activeUntil: Number.isFinite(activeUntilMilliseconds) ? new Date(activeUntilMilliseconds).toISOString() : null,
  };
}

/**
 * Reads every line of an order (fix 2), skipping entries without a SKU.
 *
 * @param value - The `items` field.
 * @returns The lines.
 */
function orderLinesOf(value: unknown): XsollaOrderLine[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const lines: XsollaOrderLine[] = [];

  for (const entry of value) {
    const item = objectOf(entry);
    const sku = textOf(item?.sku);

    if (sku === null) {
      continue;
    }

    const quantity = numberOf(item?.quantity);
    const isWholeQuantity = quantity !== null && Number.isInteger(quantity) && quantity > 0;
    lines.push({ sku, quantity: isWholeQuantity ? quantity : 1 });
  }

  return lines;
}

/**
 * Parses text as a JSON object.
 *
 * @param text - The text.
 * @returns The object, or `null`.
 */
function parseJsonObject(text: string): JsonObject | null {
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * Narrows a value to a plain object.
 *
 * @param value - Any value.
 * @returns The object, or `null` (arrays included).
 */
function objectOf(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
}

/**
 * Reads an id or text field: a non-empty trimmed string, or a finite number as a string.
 *
 * @param value - Any value.
 * @returns The text, or `null`.
 */
function textOf(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  if (typeof value !== 'string') {
    return null;
  }

  const text = value.trim();

  return text === '' ? null : text;
}

/**
 * Reads a number sent as a number or a numeric string.
 *
 * @param value - Any value.
 * @returns The number, or `null`.
 */
function numberOf(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : null;
}
