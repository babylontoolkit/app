/**
 * The answers of the public CODEWRX Player Services routes, and the small helpers those routes share
 * (codewrx-player-services D11).
 *
 * A game calls these routes from its own origin: the preview, a local server, a published game on codewrx.games or
 * the developer's own site. So every answer allows any origin, is never cached, reads no cookie and sets none. The
 * caller is identified only by what it sends: a game key in the body and, once a player has signed in, the game's
 * token in the `authorization` header.
 *
 * 🔴 A refusal says why in one snake_case word and nothing more. A fault of the store or of PostgREST is answered
 * as `server_error`, so no internal code reaches a game.
 */
import { callerFingerprint } from '~/lib/.server/licensing/unity-api-key';
import { getUserRateLimitStore, type UserRateLimitRule } from '~/lib/.server/security/user-rate-limit';

/** Why a public call was refused. */
export type PublicRefusalReason =
  | 'invalid_request'
  | 'not_found'
  | 'not_set_up'
  | 'backend_offline'
  | 'sign_in_required'
  | 'code_invalid'
  | 'rate_limited'
  | 'discord_busy'
  | 'limit_reached'
  | 'competitive_board'
  | 'score_out_of_range'
  | 'server_error';

/** What lets a game's page on any origin call a public route. */
export const PUBLIC_CORS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '600',
});

/** The largest body a public route reads, in bytes. */
const MAXIMUM_PUBLIC_BODY_BYTES = 16384;

const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;
const HTTP_UNAVAILABLE = 503;

/** The reason every fault on our side is answered with. */
const SERVER_ERROR_REASON: PublicRefusalReason = 'server_error';

/** The status of each refusal that is answered as written. A reason not listed here is a 400. */
const STATUS_BY_REASON: Readonly<Record<string, number>> = {
  invalid_request: HTTP_BAD_REQUEST,
  code_invalid: HTTP_BAD_REQUEST,
  limit_reached: HTTP_BAD_REQUEST,
  competitive_board: HTTP_BAD_REQUEST,
  score_out_of_range: HTTP_BAD_REQUEST,
  board_id_taken: HTTP_BAD_REQUEST,
  sign_in_required: HTTP_UNAUTHORIZED,
  not_found: HTTP_NOT_FOUND,
  rate_limited: HTTP_TOO_MANY_REQUESTS,
  backend_offline: HTTP_UNAVAILABLE,
  not_set_up: HTTP_UNAVAILABLE,
  discord_busy: HTTP_UNAVAILABLE,
};

/** Codes that mean the store could not be reached or failed: `unreachable`, a PostgREST code, an HTTP status. */
const STORE_FAULT_PATTERN = /^(?:server_error|unreachable|PGRST.*|http_.*)$/;

/** How a bearer token is written in the `authorization` header. */
const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

/**
 * Builds a public JSON answer with the headers every public answer carries.
 *
 * @param body - The JSON body.
 * @param status - The HTTP status.
 * @returns The response: any origin allowed, never cached.
 */
function publicJson(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...PUBLIC_CORS_HEADERS, 'cache-control': 'no-store', 'content-type': 'application/json' },
  });
}

/**
 * Answers a public call that succeeded.
 *
 * @param fields - What the call answers with. An `ok` field among them is replaced.
 * @returns 200 `{ ok: true, ...fields }`.
 */
export function publicOk(fields: Record<string, unknown> = {}): Response {
  return publicJson({ ...fields, ok: true }, HTTP_OK);
}

/**
 * Answers a public call that was refused.
 *
 * @param reason - Why, as one snake_case word: a `PublicRefusalReason`, or a code the store answered.
 * @returns `{ ok: false, reason }` with the reason's status. A store fault (`unreachable`, a `PGRST…` or `http_…`
 *   code) is answered as 500 `server_error`; any other reason not in the table is answered as written with 400.
 */
export function publicRefusal(reason: string): Response {
  if (STORE_FAULT_PATTERN.test(reason)) {
    return publicJson({ ok: false, reason: SERVER_ERROR_REASON }, HTTP_SERVER_ERROR);
  }

  return publicJson({ ok: false, reason }, STATUS_BY_REASON[reason] ?? HTTP_BAD_REQUEST);
}

/**
 * Answers the browser's question before a cross-origin POST (`OPTIONS`).
 *
 * @returns 204 with the headers that allow the call.
 */
export function preflightAnswer(): Response {
  return new Response(null, {
    status: HTTP_NO_CONTENT,
    headers: { ...PUBLIC_CORS_HEADERS, 'cache-control': 'no-store' },
  });
}

/**
 * Reads the JSON object a public call sent.
 *
 * @param request - The call.
 * @returns The object, or `null` when the body is larger than 16384 bytes, is not JSON or is not an object.
 */
export async function readPublicBody(request: Request): Promise<Record<string, unknown> | null> {
  const declaredByteCount = Number(request.headers.get('content-length') ?? '0');

  if (declaredByteCount > MAXIMUM_PUBLIC_BODY_BYTES) {
    return null;
  }

  let bodyText: string;

  try {
    bodyText = await request.text();
  } catch {
    return null;
  }

  if (new TextEncoder().encode(bodyText).byteLength > MAXIMUM_PUBLIC_BODY_BYTES) {
    return null;
  }

  let parsedBody: unknown;

  try {
    parsedBody = JSON.parse(bodyText);
  } catch {
    return null;
  }

  const isJsonObject = typeof parsedBody === 'object' && parsedBody !== null && !Array.isArray(parsedBody);

  return isJsonObject ? (parsedBody as Record<string, unknown>) : null;
}

/**
 * Reads the token a game presents for its signed-in player.
 *
 * @param request - The call.
 * @returns The token of `authorization: Bearer <token>`, or `null` when the header is missing or not that shape.
 */
export function bearerTokenOf(request: Request): string | null {
  const authorization = request.headers.get('authorization')?.trim() ?? '';

  return BEARER_PATTERN.exec(authorization)?.[1] ?? null;
}

/**
 * Counts one call by the caller's address.
 *
 * @param request - The call.
 * @param bucket - What is being limited, e.g. `sign-in`; callers of different buckets never share a count.
 * @param rule - The window and how many calls it allows.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns True when the caller is over the limit.
 */
export async function isOverPublicLimit(
  request: Request,
  bucket: string,
  rule: UserRateLimitRule,
  now: number,
): Promise<boolean> {
  const limitKey = `player-services:${bucket}:${callerFingerprint(request)}`;
  const decision = await getUserRateLimitStore().hit(limitKey, rule, now);

  return !decision.allowed;
}

/**
 * The SHA-256 of a text as lowercase hex. WebCrypto, like `hashBackendKey`, so it runs the same under workerd and
 * Node.
 *
 * @param text - The text to hash, e.g. a game's token. Never logged or stored.
 * @returns 64 hex characters.
 */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Makes a random token nobody can guess.
 *
 * @param byteCount - How many random bytes it carries; 32 bytes give 43 characters.
 * @returns The bytes as base64url without padding.
 */
export function randomToken(byteCount: number): string {
  const randomBytes = crypto.getRandomValues(new Uint8Array(byteCount));

  return Buffer.from(randomBytes).toString('base64url');
}
