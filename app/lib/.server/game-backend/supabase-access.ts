/**
 * The developer's Supabase access, kept in an encrypted session cookie (supabase-game-backend D31).
 *
 * `cwx_sb_access` is `HttpOnly; Secure; SameSite=Lax; Path=/api` with no `Max-Age`, so every App Builder tab
 * shares it, no page script can read it, and it ends with the browser. Its value is
 * `base64url(iv ‖ AES-256-GCM ciphertext)` under the server key `GAME_BACKEND_ACCESS_COOKIE_KEY`; a value that
 * does not decrypt reads as absent. The access is never stored in `localStorage`, `sessionStorage` or our
 * database (D15), never logged, and never sent back to the browser.
 *
 * OAuth (Supabase's approval page) is offered when `SUPABASE_OAUTH_CLIENT_ID` and `SUPABASE_OAUTH_CLIENT_SECRET`
 * are set; pasting a personal access token is the fallback. An OAuth access about to expire is refreshed here.
 * WebCrypto (`crypto.subtle`) is used so this runs unchanged under workerd and Node.
 */
import { env, NotConfiguredError } from '~/lib/.server/env';
import { SupabaseAccessRequiredError } from '~/lib/.server/game-backend/errors';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.access');

/** What the encrypted `cwx_sb_access` cookie holds. Never logged, never sent to the browser. */
export interface SupabaseAccess {
  /** `oauth` from Supabase's approval page, `token` from a pasted personal access token. */
  kind: 'oauth' | 'token';

  /** The bearer token for the Management API. */
  accessToken: string;

  /** Only for `oauth`. */
  refreshToken: string | null;

  /** Epoch milliseconds when `accessToken` expires; `null` for a personal access token. */
  expiresAt: number | null;

  /** What the panel shows, e.g. the Supabase organisation names; never the token. */
  accountLabel: string;
}

/** What the short-lived `cwx_sb_oauth` cookie holds between the authorize redirect and the callback. */
export interface OAuthPending {
  /** The PKCE code verifier whose SHA-256 was sent as the code challenge. */
  verifier: string;

  /** The random `state` sent to Supabase; the callback must get the same one back. */
  state: string;

  /** The same-site path the developer returns to after approving. */
  returnTo: string;
}

/** Tokens Supabase's OAuth token endpoint answered with, converted to our names. */
export interface OAuthTokens {
  accessToken: string;
  refreshToken: string | null;

  /** Epoch milliseconds when `accessToken` expires; `null` when Supabase named no lifetime. */
  expiresAt: number | null;
}

/** Name of the session cookie (D31). */
export const SUPABASE_ACCESS_COOKIE = 'cwx_sb_access';

/** Name of the cookie that carries the PKCE verifier and state through the OAuth round trip. */
export const SUPABASE_OAUTH_COOKIE = 'cwx_sb_oauth';

/** The server key that encrypts both cookies: 32 random bytes in base64. */
export const ACCESS_COOKIE_KEY_ENV = 'GAME_BACKEND_ACCESS_COOKIE_KEY';

/** Supabase's OAuth authorize page. */
export const SUPABASE_OAUTH_AUTHORIZE_URL = 'https://api.supabase.com/v1/oauth/authorize';

/** Supabase's OAuth token endpoint (code exchange and refresh). */
export const SUPABASE_OAUTH_TOKEN_URL = 'https://api.supabase.com/v1/oauth/token';

/** The App Builder path Supabase sends the developer back to after approving. */
export const SUPABASE_OAUTH_CALLBACK_PATH = '/api/game-backend/supabase/callback';

/** How long the OAuth round trip may take, in seconds, before `cwx_sb_oauth` expires. */
export const OAUTH_PENDING_MAX_AGE_SECONDS = 600;

/** An OAuth access expiring within this many milliseconds is refreshed before it is used. */
const REFRESH_WINDOW_MS = 60_000;

/** AES-256 needs exactly 32 key bytes. */
const KEY_LENGTH_BYTES = 32;

/** The AES-GCM nonce length recommended by NIST, in bytes. */
const IV_LENGTH_BYTES = 12;

/** Attributes shared by both cookies; `Path=/api` keeps them off every page request. */
const COOKIE_ATTRIBUTES = 'HttpOnly; Secure; SameSite=Lax; Path=/api';

/**
 * Encodes bytes as unpadded base64url.
 * @param bytes - The bytes to encode.
 * @returns The base64url text.
 */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decodes base64 or base64url text into bytes.
 * @param text - The encoded text, padded or not.
 * @returns The bytes, or `null` when the text is not base64.
 */
function fromBase64(text: string): Uint8Array | null {
  const standard = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);

  try {
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * Imports the cookie key from `GAME_BACKEND_ACCESS_COOKIE_KEY`.
 * @param context - The Remix load context.
 * @returns The AES-GCM key.
 * @throws {NotConfiguredError} When the variable is unset or does not decode to 32 bytes.
 */
async function importCookieKey(context: unknown): Promise<CryptoKey> {
  const encoded = env(context, ACCESS_COOKIE_KEY_ENV)?.trim();
  const keyBytes = encoded ? fromBase64(encoded) : null;

  if (!keyBytes || keyBytes.length !== KEY_LENGTH_BYTES) {
    throw new NotConfiguredError('Game Backend', `Set ${ACCESS_COOKIE_KEY_ENV} to 32 random bytes in base64.`);
  }

  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * Encrypts a value for a cookie.
 * @param payload - Any JSON-serialisable value.
 * @param context - The Remix load context (carries the key).
 * @returns `base64url(iv ‖ ciphertext)`.
 * @throws {NotConfiguredError} When the cookie key is not configured.
 */
export async function sealCookieValue(payload: unknown, context: unknown): Promise<string> {
  const key = await importCookieKey(context);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH_BYTES));
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
  const sealed = new Uint8Array(iv.length + ciphertext.length);

  sealed.set(iv, 0);
  sealed.set(ciphertext, iv.length);

  return toBase64Url(sealed);
}

/**
 * Decrypts a cookie value written by `sealCookieValue`.
 * @param value - The cookie value.
 * @param context - The Remix load context (carries the key).
 * @returns The decoded JSON, or `null` when the value was tampered with, written under another key, or garbled.
 * @throws {NotConfiguredError} When the cookie key is not configured.
 */
export async function openCookieValue(value: string, context: unknown): Promise<unknown> {
  const key = await importCookieKey(context);
  const sealed = fromBase64(value);

  if (!sealed || sealed.length <= IV_LENGTH_BYTES) {
    return null;
  }

  try {
    const iv = sealed.slice(0, IV_LENGTH_BYTES);
    const ciphertext = sealed.slice(IV_LENGTH_BYTES);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);

    return JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    return null;
  }
}

/**
 * Reads one cookie from a request.
 * @param request - The incoming request.
 * @param name - The cookie name.
 * @returns The raw cookie value, or `null` when the request does not carry it.
 */
export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');

  if (!header) {
    return null;
  }

  for (const part of header.split(';')) {
    const separator = part.indexOf('=');

    if (separator !== -1 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }

  return null;
}

/**
 * True when a decrypted cookie has the shape of a `SupabaseAccess`.
 * @param value - The decrypted cookie content.
 * @returns Whether it can be used as an access.
 */
function isSupabaseAccess(value: unknown): value is SupabaseAccess {
  const candidate = value as Partial<SupabaseAccess> | null;

  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    (candidate.kind === 'oauth' || candidate.kind === 'token') &&
    typeof candidate.accessToken === 'string' &&
    candidate.accessToken.length > 0 &&
    typeof candidate.accountLabel === 'string'
  );
}

/**
 * True when Supabase OAuth is configured, i.e. **Connect with Supabase** opens Supabase's approval page.
 * @param context - The Remix load context.
 * @returns Whether both OAuth client settings are present.
 */
export function isOAuthConfigured(context: unknown): boolean {
  return Boolean(env(context, 'SUPABASE_OAUTH_CLIENT_ID') && env(context, 'SUPABASE_OAUTH_CLIENT_SECRET'));
}

/**
 * Calls Supabase's OAuth token endpoint with the client's Basic credentials.
 * @param form - The form fields (`grant_type` and its companions).
 * @param context - The Remix load context.
 * @param fetcher - The `fetch` to use; tests pass a fake.
 * @returns The tokens Supabase issued.
 * @throws {NotConfiguredError} When OAuth is not configured.
 * @throws {SupabaseAccessRequiredError} When Supabase refuses the grant.
 */
async function requestOAuthTokens(
  form: Record<string, string>,
  context: unknown,
  fetcher: typeof fetch,
): Promise<OAuthTokens> {
  const clientId = env(context, 'SUPABASE_OAUTH_CLIENT_ID');
  const clientSecret = env(context, 'SUPABASE_OAUTH_CLIENT_SECRET');

  if (!clientId || !clientSecret) {
    throw new NotConfiguredError(
      'Supabase sign-in',
      'Set SUPABASE_OAUTH_CLIENT_ID and SUPABASE_OAUTH_CLIENT_SECRET, or paste a Supabase access token instead.',
    );
  }

  const response = await fetcher(SUPABASE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(form).toString(),
  });

  logger.info(`POST /v1/oauth/token (${form.grant_type}) → ${response.status}`);

  if (!response.ok) {
    throw new SupabaseAccessRequiredError('Supabase did not accept the sign-in. Connect again.');
  }

  const body = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };

  if (typeof body.access_token !== 'string' || body.access_token.length === 0) {
    throw new SupabaseAccessRequiredError('Supabase did not return an access token. Connect again.');
  }

  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
    expiresAt: typeof body.expires_in === 'number' ? Date.now() + body.expires_in * 1000 : null,
  };
}

/**
 * Exchanges the code Supabase sent to the callback for tokens (PKCE).
 * @param code - The authorization code from the callback's query.
 * @param verifier - The PKCE verifier kept in `cwx_sb_oauth`.
 * @param redirectUri - The exact `redirect_uri` the authorize request used.
 * @param context - The Remix load context.
 * @param fetcher - The `fetch` to use; tests pass a fake.
 * @returns The tokens Supabase issued.
 * @throws {SupabaseAccessRequiredError} When Supabase refuses the code.
 */
export function exchangeOAuthCode(
  code: string,
  verifier: string,
  redirectUri: string,
  context: unknown,
  fetcher: typeof fetch = fetch,
): Promise<OAuthTokens> {
  return requestOAuthTokens(
    { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier },
    context,
    fetcher,
  );
}

/**
 * Renews an OAuth access with its refresh token.
 * @param access - The OAuth access about to expire.
 * @param context - The Remix load context.
 * @param fetcher - The `fetch` to use; tests pass a fake.
 * @returns The renewed access (same kind and label), or `null` when Supabase refused the refresh.
 */
async function refreshOAuthAccess(
  access: SupabaseAccess,
  context: unknown,
  fetcher: typeof fetch,
): Promise<SupabaseAccess | null> {
  if (!access.refreshToken) {
    return null;
  }

  try {
    const tokens = await requestOAuthTokens(
      { grant_type: 'refresh_token', refresh_token: access.refreshToken },
      context,
      fetcher,
    );

    return { ...access, ...tokens, refreshToken: tokens.refreshToken ?? access.refreshToken };
  } catch (error) {
    logger.warn(`Supabase access could not be refreshed: ${(error as Error).name}`);
    return null;
  }
}

/**
 * True when an OAuth access expires within the refresh window.
 * @param access - The decrypted access.
 * @returns Whether it must be refreshed before use.
 */
function isAboutToExpire(access: SupabaseAccess): boolean {
  return access.kind === 'oauth' && access.expiresAt !== null && access.expiresAt - Date.now() < REFRESH_WINDOW_MS;
}

/**
 * Reads and decrypts the cookie; refreshes an OAuth token that expires within 60 s.
 * @param request - The incoming request.
 * @param context - The Remix load context.
 * @param fetcher - The `fetch` used for a refresh; tests pass a fake.
 * @returns The access and, after a refresh, the `Set-Cookie` value the response must carry; `null` when absent,
 *   unreadable, or expired beyond renewal.
 * @throws {NotConfiguredError} When the cookie key is not configured.
 */
export async function readSupabaseAccess(
  request: Request,
  context: unknown,
  fetcher: typeof fetch = fetch,
): Promise<{ access: SupabaseAccess; setCookie: string | null } | null> {
  const value = readCookie(request, SUPABASE_ACCESS_COOKIE);

  if (!value) {
    return null;
  }

  const access = await openCookieValue(value, context);

  if (!isSupabaseAccess(access)) {
    return null;
  }

  if (!isAboutToExpire(access)) {
    return { access, setCookie: null };
  }

  const renewed = await refreshOAuthAccess(access, context, fetcher);

  if (!renewed) {
    return null;
  }

  return { access: renewed, setCookie: await writeSupabaseAccess(renewed, context) };
}

/**
 * Encrypts `access` into a `Set-Cookie` header value.
 * @param access - The access to keep for this browser session.
 * @param context - The Remix load context.
 * @returns The header value; it has no `Max-Age` or `Expires`, so the cookie ends with the browser.
 * @throws {NotConfiguredError} When the cookie key is not configured.
 */
export async function writeSupabaseAccess(access: SupabaseAccess, context: unknown): Promise<string> {
  return `${SUPABASE_ACCESS_COOKIE}=${await sealCookieValue(access, context)}; ${COOKIE_ATTRIBUTES}`;
}

/**
 * A `Set-Cookie` header value that removes the cookie.
 * @returns The header value.
 */
export function clearSupabaseAccess(): string {
  return `${SUPABASE_ACCESS_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`;
}

/**
 * Like `readSupabaseAccess`, but throws when there is no usable access.
 * @param request - The incoming request.
 * @param context - The Remix load context.
 * @param fetcher - The `fetch` used for a refresh; tests pass a fake.
 * @returns The access and an optional `Set-Cookie` value to send back.
 * @throws {SupabaseAccessRequiredError} When this browser session has no usable Supabase access.
 */
export async function requireSupabaseAccess(
  request: Request,
  context: unknown,
  fetcher: typeof fetch = fetch,
): Promise<{ access: SupabaseAccess; setCookie: string | null }> {
  const found = await readSupabaseAccess(request, context, fetcher);

  if (!found) {
    throw new SupabaseAccessRequiredError();
  }

  return found;
}

/**
 * Encrypts the OAuth round-trip state into the short-lived `cwx_sb_oauth` cookie.
 * @param pending - Verifier, state and return path.
 * @param context - The Remix load context.
 * @returns The `Set-Cookie` header value (`Max-Age=600`).
 */
export async function writeOAuthPending(pending: OAuthPending, context: unknown): Promise<string> {
  const value = await sealCookieValue(pending, context);

  return `${SUPABASE_OAUTH_COOKIE}=${value}; ${COOKIE_ATTRIBUTES}; Max-Age=${OAUTH_PENDING_MAX_AGE_SECONDS}`;
}

/**
 * Reads the OAuth round-trip state the authorize route left.
 * @param request - The callback request.
 * @param context - The Remix load context.
 * @returns The pending state, or `null` when absent, expired or unreadable.
 */
export async function readOAuthPending(request: Request, context: unknown): Promise<OAuthPending | null> {
  const value = readCookie(request, SUPABASE_OAUTH_COOKIE);

  if (!value) {
    return null;
  }

  const pending = (await openCookieValue(value, context)) as Partial<OAuthPending> | null;
  const isComplete =
    typeof pending?.verifier === 'string' && typeof pending.state === 'string' && typeof pending.returnTo === 'string';

  return isComplete ? (pending as OAuthPending) : null;
}

/**
 * A `Set-Cookie` header value that removes `cwx_sb_oauth`.
 * @returns The header value.
 */
export function clearOAuthPending(): string {
  return `${SUPABASE_OAUTH_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`;
}
