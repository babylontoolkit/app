/**
 * The function's calls to Xsolla (*API usage*): payment tokens for an item or a subscription, and the Pay Station
 * address that opens one. Ported from the game server's `XsollaGateway.ts`, with `btoa` in place of `Buffer`.
 *
 * Xsolla is only ever called from the function, with the game's keys from Vault (D48). Neither a key nor a token
 * is ever logged, and a failure never carries Xsolla's raw answer — only its own short message.
 */

/** Pay Station for real payments. */
export const XSOLLA_PAY_STATION_LIVE_HOST = 'https://secure.xsolla.com';

/** Pay Station for test payments (Xsolla's test cards). */
export const XSOLLA_PAY_STATION_SANDBOX_HOST = 'https://sandbox-secure.xsolla.com';

/** Pay Station 4's path; the token goes in the `token` query parameter. */
export const XSOLLA_PAY_STATION_PATH = '/paystation4/';

/** The item token lives at `<root>/<project id>/admin/payment/token`. */
export const XSOLLA_STORE_PROJECT_API_ROOT = 'https://store.xsolla.com/api/v3/project';

/** The subscription token lives at `<root>/<merchant id>/token`. */
export const XSOLLA_MERCHANT_API_ROOT = 'https://api.xsolla.com/merchant/v2/merchants';

/** The custom parameter that carries the checkout id to Xsolla and back in its messages. */
export const XSOLLA_CHECKOUT_PARAMETER = 'checkout_id';

/** The header that tells Xsolla the buyer's IPv4 address on an item token (it picks the currency from it). */
export const XSOLLA_BUYER_ADDRESS_HEADER = 'X-User-Ip';

/** How long one token request may take, in milliseconds. A player is waiting on it. */
export const XSOLLA_REQUEST_TIMEOUT_MS = 15000;

/** The subscription token's `settings.mode` in test mode. */
const SUBSCRIPTION_SANDBOX_MODE = 'sandbox';

/** The longest Xsolla message passed on, in characters. */
const MAXIMUM_ERROR_MESSAGE_LENGTH = 300;

/** Failure messages of the gateway itself. */
const TIMEOUT_MESSAGE = 'Xsolla did not answer in time.';
const UNREACHABLE_MESSAGE = 'Xsolla could not be reached.';
const MISSING_TOKEN_MESSAGE = 'Xsolla answered without a payment token.';

/** A game's Xsolla account, as `codewrx_private.xsolla_keys` answers it. */
export interface XsollaGatewayConfig {
  /** The Xsolla project id (digits). */
  projectId: string;

  /** The Xsolla merchant (company) id (digits). */
  merchantId: string | null;

  /** The API key, limited to this project: item tokens. Secret. */
  apiKey: string;

  /** The company-wide API key subscription tokens need, or `null` to try `apiKey`. Secret. */
  companyApiKey: string | null;

  /** `true` for test payments (sandbox tokens on the sandbox Pay Station). */
  sandbox: boolean;
}

/** The player a token is made for. */
export interface XsollaBuyer {
  /** `discord:<id>`; Xsolla sends it back in its messages. */
  userId: string;

  /** The name Pay Station shows. */
  displayName: string;

  /** The player's email address, or `null` to let Pay Station ask for it. */
  email: string | null;

  /** The buyer's country as two letters, or `null` when unknown. */
  country: string | null;

  /** The buyer's public IPv4 address, or `null`. Sent with item tokens only. */
  ipv4Address: string | null;
}

/** An item token request. */
export interface XsollaItemTokenRequest {
  buyer: XsollaBuyer;

  /** The item's Xsolla SKU. */
  sku: string;

  /** How many (1 or more). */
  quantity: number;

  /** The kit's checkout id, sent as the external id and as a custom parameter. */
  checkoutId: string;
}

/** A subscription token request. */
export interface XsollaSubscriptionTokenRequest {
  buyer: XsollaBuyer;

  /** The Xsolla plan id. */
  planId: string;

  /** The kit's checkout id, sent as the external id and as a custom parameter. */
  checkoutId: string;
}

/** What a token request answered. */
export type XsollaTokenResult =
  | { outcome: 'ok'; token: string; payStationUrl: string }
  | {
      outcome: 'failed';

      /** A short reason: Xsolla's own message, or the gateway's. Never Xsolla's raw body. */
      message: string;

      /** Xsolla's HTTP status, or `null` when it did not answer. */
      status: number | null;
    };

/** A JSON object as sent to or read from Xsolla. */
type JsonObject = Record<string, unknown>;

/**
 * The Pay Station address of a token.
 *
 * @param token - The payment token.
 * @param sandbox - `true` for the test host.
 * @returns `https://[sandbox-]secure.xsolla.com/paystation4/?token=<token>`.
 */
export function payStationUrlOf(token: string, sandbox: boolean): string {
  const host = sandbox ? XSOLLA_PAY_STATION_SANDBOX_HOST : XSOLLA_PAY_STATION_LIVE_HOST;

  return `${host}${XSOLLA_PAY_STATION_PATH}?token=${encodeURIComponent(token)}`;
}

/**
 * Xsolla's own message in an error body: `errorMessage` (Store), then `message` and `extended_message` (merchant
 * API). Never the raw body.
 *
 * @param bodyText - The answer's body.
 * @param status - Its HTTP status, used when the body names no message.
 * @returns A short message.
 */
export function xsollaErrorMessageOf(bodyText: string, status: number): string {
  const body = parseJsonObject(bodyText);
  const candidates: unknown[] = body ? [body.errorMessage, body.message, body.extended_message] : [];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate.trim().slice(0, MAXIMUM_ERROR_MESSAGE_LENGTH);
    }
  }

  return `Xsolla refused the request (HTTP ${status}).`;
}

/** Makes Xsolla payment tokens for one game. */
export class XsollaGateway {
  /** The game's Xsolla account. */
  readonly #config: XsollaGatewayConfig;

  /** How the gateway reaches Xsolla: `globalThis.fetch`, or a fake in tests. */
  readonly #fetchFunction: typeof fetch;

  /**
   * @param config - The game's Xsolla account.
   * @param fetchFunction - The fetch every call goes through.
   */
  constructor(config: XsollaGatewayConfig, fetchFunction: typeof fetch) {
    this.#config = config;
    this.#fetchFunction = fetchFunction;
  }

  /**
   * Makes an item token (Store): authorised with `project_id:api_key`, the project-limited key.
   *
   * @param request - The buyer, SKU, quantity and checkout id.
   * @returns The token and its Pay Station address, or a failure. Never throws.
   */
  async createItemToken(request: XsollaItemTokenRequest): Promise<XsollaTokenResult> {
    const url = `${XSOLLA_STORE_PROJECT_API_ROOT}/${encodeURIComponent(this.#config.projectId)}/admin/payment/token`;
    const body: JsonObject = {
      user: userOf(request.buyer),
      purchase: { items: [{ sku: request.sku, quantity: request.quantity }] },
      sandbox: this.#config.sandbox,
      settings: { external_id: request.checkoutId },
      custom_parameters: { [XSOLLA_CHECKOUT_PARAMETER]: request.checkoutId },
    };
    const addressHeaders: Record<string, string> = request.buyer.ipv4Address
      ? { [XSOLLA_BUYER_ADDRESS_HEADER]: request.buyer.ipv4Address }
      : {};

    return this.#postToken(
      url,
      body,
      basicAuthorizationOf(this.#config.projectId, this.#config.apiKey),
      addressHeaders,
    );
  }

  /**
   * Makes a subscription token (merchant API): authorised with `merchant_id:<company-wide key>`.
   *
   * @param request - The buyer, plan id and checkout id.
   * @returns The token and its Pay Station address, or a failure. Never throws.
   */
  async createSubscriptionToken(request: XsollaSubscriptionTokenRequest): Promise<XsollaTokenResult> {
    const merchantId = this.#config.merchantId ?? '';
    const url = `${XSOLLA_MERCHANT_API_ROOT}/${encodeURIComponent(merchantId)}/token`;
    const settings: JsonObject = { project_id: numericIdOf(this.#config.projectId), external_id: request.checkoutId };

    if (this.#config.sandbox) {
      settings.mode = SUBSCRIPTION_SANDBOX_MODE;
    }

    const body: JsonObject = {
      user: userOf(request.buyer),
      settings,
      purchase: { subscription: { plan_id: request.planId } },
      custom_parameters: { [XSOLLA_CHECKOUT_PARAMETER]: request.checkoutId },
    };
    const companyKey = this.#config.companyApiKey ?? this.#config.apiKey;

    return this.#postToken(url, body, basicAuthorizationOf(merchantId, companyKey));
  }

  /**
   * Posts a token request and reads the answer.
   *
   * @param url - The token address.
   * @param body - The request body.
   * @param authorization - The `Authorization` header.
   * @param extraHeaders - Headers only this request carries.
   * @returns The result. Never throws.
   */
  async #postToken(
    url: string,
    body: JsonObject,
    authorization: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<XsollaTokenResult> {
    let response: Response;
    let responseText: string;

    try {
      response = await this.#fetchFunction(url, {
        method: 'POST',
        headers: {
          ...extraHeaders,
          Authorization: authorization,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(XSOLLA_REQUEST_TIMEOUT_MS),
      });
      responseText = await response.text();
    } catch (error) {
      return { outcome: 'failed', message: isTimeout(error) ? TIMEOUT_MESSAGE : UNREACHABLE_MESSAGE, status: null };
    }

    if (!response.ok) {
      return {
        outcome: 'failed',
        message: xsollaErrorMessageOf(responseText, response.status),
        status: response.status,
      };
    }

    const token = parseJsonObject(responseText)?.token;

    if (typeof token !== 'string' || token === '') {
      return { outcome: 'failed', message: MISSING_TOKEN_MESSAGE, status: response.status };
    }

    return { outcome: 'ok', token, payStationUrl: payStationUrlOf(token, this.#config.sandbox) };
  }
}

/**
 * The token's `user` object: id and name, plus the email and country when known.
 *
 * @param buyer - The buyer.
 * @returns Xsolla's user object.
 */
function userOf(buyer: XsollaBuyer): JsonObject {
  const user: JsonObject = { id: { value: buyer.userId }, name: { value: buyer.displayName } };

  if (buyer.email) {
    user.email = { value: buyer.email };
  }

  if (buyer.country) {
    user.country = { value: buyer.country };
  }

  return user;
}

/**
 * A Basic `Authorization` header.
 *
 * @param userName - The user part (a project or merchant id).
 * @param password - The key.
 * @returns `Basic <base64 of user:password>`.
 */
function basicAuthorizationOf(userName: string, password: string): string {
  const bytes = new TextEncoder().encode(`${userName}:${password}`);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

  return `Basic ${btoa(binary)}`;
}

/**
 * Sends a digits-only id as a JSON number (the subscription token expects an integer `project_id`).
 *
 * @param id - The id.
 * @returns The number, or the id unchanged when it is not all digits.
 */
function numericIdOf(id: string): number | string {
  return /^\d+$/.test(id) ? Number(id) : id;
}

/**
 * Parses text as a JSON object.
 *
 * @param text - The text.
 * @returns The object, or `null`.
 */
function parseJsonObject(text: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(text);

    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
  } catch {
    return null;
  }
}

/**
 * Whether a fetch error is the request timing out.
 *
 * @param error - What the fetch threw.
 * @returns `true` for a timeout or an abort.
 */
function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}
