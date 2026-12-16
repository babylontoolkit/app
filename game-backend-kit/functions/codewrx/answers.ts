/**
 * What every route of the `codewrx` function answers, and the small request readers they share.
 *
 * Every answer is JSON: `{ ok: true, … }` or `{ ok: false, reason: '<snake_case>' }` (*Function routes*).
 * Handlers return a `RouteAnswer`; the router turns it into a `Response` and adds CORS where allowed.
 */

/** A route's answer before it becomes a `Response`. */
export interface RouteAnswer {
  /** The HTTP status. */
  status: number;

  /** The JSON body. Never carries a secret. */
  body: { ok: boolean } & Record<string, unknown>;
}

/** HTTP statuses the routes answer with, by meaning. */
export const HTTP_STATUS = {
  ok: 200,
  noContent: 204,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  tooManyRequests: 429,
  serviceUnavailable: 503,
  serverError: 500,
} as const;

/** The largest request body a route reads, in bytes. */
const MAXIMUM_BODY_BYTES = 65536;

/**
 * A successful answer.
 *
 * @param fields - What the answer carries besides `ok: true`.
 * @returns A 200 answer.
 */
export function answerOk(fields: Record<string, unknown> = {}): RouteAnswer {
  return { status: HTTP_STATUS.ok, body: { ok: true, ...fields } };
}

/**
 * A refusal.
 *
 * @param status - The HTTP status.
 * @param reason - The snake_case reason, e.g. `sign_in_required`.
 * @returns The answer.
 */
export function refuse(status: number, reason: string): RouteAnswer {
  return { status, body: { ok: false, reason } };
}

/**
 * The status a database refusal is answered with: `backend_offline` is 503, a caller problem is 4xx.
 *
 * @param code - The code `callRpc` returned.
 * @returns The HTTP status.
 */
export function statusForDatabaseCode(code: string): number {
  const statusByCode: Record<string, number> = {
    backend_offline: HTTP_STATUS.serviceUnavailable,
    sign_in_required: HTTP_STATUS.unauthorized,
    invalid_request: HTTP_STATUS.badRequest,
    not_found: HTTP_STATUS.notFound,
  };

  return statusByCode[code] ?? HTTP_STATUS.serverError;
}

/**
 * Reads a request body that must be a JSON object.
 *
 * @param request - The request.
 * @returns The object, or `null` when the body is missing, too large, not JSON or not an object.
 */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => '');

  if (text.length === 0 || text.length > MAXIMUM_BODY_BYTES) {
    return null;
  }

  try {
    const value: unknown = JSON.parse(text);

    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The token in an `Authorization: Bearer <token>` header.
 *
 * @param request - The request.
 * @returns The token, or `null` when there is none.
 */
export function bearerTokenOf(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());

  return match ? match[1] : null;
}

/**
 * Compares a key a caller sent with the expected one in constant time (both are hashed first, so neither the
 * content nor the length leaks through timing).
 *
 * @param givenKey - What the caller sent, or `null`.
 * @param expectedKey - The key it must equal.
 * @returns `true` when they are equal.
 */
export async function keysMatch(givenKey: string | null, expectedKey: string): Promise<boolean> {
  if (givenKey === null) {
    return false;
  }

  const encoder = new TextEncoder();
  const [givenDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(givenKey)),
    crypto.subtle.digest('SHA-256', encoder.encode(expectedKey)),
  ]);
  const givenBytes = new Uint8Array(givenDigest);
  const expectedBytes = new Uint8Array(expectedDigest);
  let difference = 0;

  for (let i = 0; i < givenBytes.length; i++) {
    difference |= givenBytes[i] ^ expectedBytes[i];
  }

  return difference === 0;
}

/**
 * Decodes base64 or base64url text.
 *
 * @param text - The encoded text.
 * @returns The bytes.
 * @throws Error when the text is not base64.
 */
export function decodeBase64(text: string): Uint8Array {
  const standard = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  const binary = atob(padded);

  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/**
 * Encodes bytes as base64url without padding.
 *
 * @param bytes - The bytes.
 * @returns The text.
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
