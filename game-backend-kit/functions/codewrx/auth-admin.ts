/**
 * The Supabase Auth calls the function makes (*API usage*): read the account behind a player's token, and
 * the admin calls — create an account, read one, make a one-time sign-in link, refresh an account's
 * `app_metadata`, delete an account.
 *
 * Admin calls carry the secret key; nothing here logs a token, a key or an answer body.
 */
import type { FunctionEnvironment } from './environment';

/** An account as the function needs it. */
export interface AuthAccount {
  /** The account id (`auth.users.id`). */
  id: string;

  /** The account's email address, or `null` when it has none. */
  email: string | null;
}

/** What `createAccount` answers. */
export type CreateAccountResult =
  | { status: 'created'; account: AuthAccount }
  | { status: 'email_taken' }
  | { status: 'failed' };

/** The HTTP status older GoTrue versions answer (with an "already registered" message) for a taken address. */
const EMAIL_TAKEN_STATUS = 422;

/** The error codes GoTrue uses for an email address that already has an account. */
const EMAIL_TAKEN_CODES = new Set(['email_exists', 'user_already_exists']);

/**
 * Sends one request to Supabase Auth.
 *
 * @param environment - The function's settings.
 * @param path - The path under `/auth/v1`, e.g. `/admin/users`.
 * @param init - Method and body.
 * @param bearer - The token to send (the secret key for admin calls).
 * @returns The response, or `null` when Auth could not be reached.
 */
async function sendAuthRequest(
  environment: FunctionEnvironment,
  path: string,
  init: { method: string; body?: unknown },
  bearer: string,
): Promise<Response | null> {
  try {
    return await environment.fetchFunction(`${environment.supabaseUrl}/auth/v1${path}`, {
      method: init.method,
      headers: {
        apikey: environment.secretKey,
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return null;
  }
}

/**
 * Reads a JSON answer, or `null` when it is not JSON.
 *
 * @param response - The response.
 * @returns The parsed body.
 */
async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Turns a GoTrue user object into an `AuthAccount`.
 *
 * @param user - The user object.
 * @returns The account, or `null` when it has no id.
 */
function accountOf(user: Record<string, unknown> | null): AuthAccount | null {
  if (!user || typeof user.id !== 'string') {
    return null;
  }

  return { id: user.id, email: typeof user.email === 'string' && user.email.length > 0 ? user.email : null };
}

/**
 * The account a player's access token belongs to (`GET /auth/v1/user`).
 *
 * @param environment - The function's settings.
 * @param accessToken - The player's token.
 * @returns The account, or `null` when the token is not valid.
 */
export async function readAccountOfToken(
  environment: FunctionEnvironment,
  accessToken: string,
): Promise<AuthAccount | null> {
  const response = await sendAuthRequest(environment, '/user', { method: 'GET' }, accessToken);

  return response?.ok ? accountOf(await readJson(response)) : null;
}

/**
 * Reads one account (`GET /auth/v1/admin/users/{id}`).
 *
 * @param environment - The function's settings.
 * @param accountId - The account id.
 * @returns The account, or `null` when there is none or Auth failed.
 */
export async function readAccount(environment: FunctionEnvironment, accountId: string): Promise<AuthAccount | null> {
  const path = `/admin/users/${encodeURIComponent(accountId)}`;
  const response = await sendAuthRequest(environment, path, { method: 'GET' }, environment.secretKey);

  return response?.ok ? accountOf(await readJson(response)) : null;
}

/**
 * Creates a confirmed account (`POST /auth/v1/admin/users`).
 *
 * @param environment - The function's settings.
 * @param email - Its email address.
 * @param appMetadata - Its `app_metadata`, which only the service can write.
 * @returns The new account, `email_taken`, or `failed`.
 */
export async function createAccount(
  environment: FunctionEnvironment,
  email: string,
  appMetadata: Record<string, unknown>,
): Promise<CreateAccountResult> {
  const body = { email, email_confirm: true, app_metadata: appMetadata };
  const response = await sendAuthRequest(environment, '/admin/users', { method: 'POST', body }, environment.secretKey);

  if (!response) {
    return { status: 'failed' };
  }

  const answer = await readJson(response);

  if (response.ok) {
    const account = accountOf(answer);
    return account ? { status: 'created', account } : { status: 'failed' };
  }

  const errorCode = typeof answer?.error_code === 'string' ? answer.error_code : '';
  const errorMessage = typeof answer?.msg === 'string' ? answer.msg : '';
  const isEmailTaken =
    EMAIL_TAKEN_CODES.has(errorCode) || (response.status === EMAIL_TAKEN_STATUS && /already/i.test(errorMessage));

  return isEmailTaken ? { status: 'email_taken' } : { status: 'failed' };
}

/**
 * Makes a one-time sign-in link for an address (`POST /auth/v1/admin/generate_link`, type `magiclink`).
 *
 * @param environment - The function's settings.
 * @param email - The account's address.
 * @returns The hashed token the client redeems with `verifyOtp`, or `null` when Auth refused. Never log it.
 */
export async function createSignInTokenHash(environment: FunctionEnvironment, email: string): Promise<string | null> {
  const response = await sendAuthRequest(
    environment,
    '/admin/generate_link',
    { method: 'POST', body: { type: 'magiclink', email } },
    environment.secretKey,
  );

  if (!response?.ok) {
    return null;
  }

  const answer = await readJson(response);
  const properties = answer?.properties as Record<string, unknown> | undefined;
  const tokenHash = answer?.hashed_token ?? properties?.hashed_token;

  return typeof tokenHash === 'string' && tokenHash.length > 0 ? tokenHash : null;
}

/**
 * Merges fields into an account's `app_metadata` (`PUT /auth/v1/admin/users/{id}`). Auth keeps every field
 * the body does not name, so only the given ones change.
 *
 * @param environment - The function's settings.
 * @param accountId - The account id.
 * @param appMetadata - The fields to write. Only the service can write `app_metadata`.
 * @returns `true` when Auth stored them.
 */
export async function updateAccountMetadata(
  environment: FunctionEnvironment,
  accountId: string,
  appMetadata: Record<string, unknown>,
): Promise<boolean> {
  const path = `/admin/users/${encodeURIComponent(accountId)}`;
  const body = { app_metadata: appMetadata };
  const response = await sendAuthRequest(environment, path, { method: 'PUT', body }, environment.secretKey);

  return response?.ok ?? false;
}

/**
 * Deletes an account (`DELETE /auth/v1/admin/users/{id}`).
 *
 * @param environment - The function's settings.
 * @param accountId - The account id.
 * @returns `true` when Auth deleted it.
 */
export async function deleteAccount(environment: FunctionEnvironment, accountId: string): Promise<boolean> {
  const path = `/admin/users/${encodeURIComponent(accountId)}`;
  const response = await sendAuthRequest(environment, path, { method: 'DELETE' }, environment.secretKey);

  return response?.ok ?? false;
}
