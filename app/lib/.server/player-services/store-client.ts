/**
 * The HTTP side of the player-services store (codewrx-player-services D12): database functions through
 * PostgREST (`POST /rest/v1/rpc/<name>`) and accounts through the Auth admin API.
 *
 * Every call carries the store's secret key, so it runs as `service_role`. The wire format is the kit's own
 * (`game-backend-kit/functions/codewrx/postgrest.ts`). Nothing here throws and nothing here logs: the key and
 * the bodies never leave this module.
 */
import type { PlayerServicesConfig } from './config';

/** What a store call answers: the function's result, or the snake_case code saying why not. */
export type StoreResult<Value> = { ok: true; data: Value } | { ok: false; code: string };

/** The two schemas a store call can name. */
export type StoreSchema = 'codewrx' | 'codewrx_private';

/** The code of an exception the store raises itself (`raise exception using errcode = 'P0001'`). */
const STORE_ERROR_CODE = 'P0001';

/** The code answered when the store could not be reached at all. */
const UNREACHABLE_CODE = 'unreachable';

/** The code answered when PostgREST said yes with a body that is not JSON. */
const INVALID_ANSWER_CODE = 'invalid_answer';

/** The path of the Auth admin API's accounts. */
const ACCOUNTS_PATH = '/auth/v1/admin/users';

/** The status Supabase Auth answers when an address already has an account. */
const EMAIL_TAKEN_STATUS = 422;

/** The error codes Supabase Auth uses for an address that already has an account. */
const EMAIL_TAKEN_CODES: ReadonlySet<string> = new Set(['email_exists', 'user_already_exists']);

/** How creating a store account ended. */
export type StoreAccountResult =
  | { status: 'created'; accountId: string }
  | { status: 'email_taken' }
  | { status: 'failed' };

/** The body Supabase Auth sends when it refuses an account. */
interface AuthRefusal {
  error_code?: unknown;
  msg?: unknown;
}

/** The body PostgREST sends with an error. */
interface PostgrestError {
  code?: string;
  message?: string;
}

/** The fetch a test injected, or `undefined` for the real one. */
let injectedFetch: typeof fetch | undefined;

/**
 * Test seam: every store request uses this fetch until it is reset with `undefined`.
 * @param fetchFunction - The fetch to use, or `undefined` for `globalThis.fetch`.
 */
export function setPlayerServicesFetch(fetchFunction: typeof fetch | undefined): void {
  injectedFetch = fetchFunction;
}

/**
 * Calls one database function of the store (`POST /rest/v1/rpc/<name>`), as `service_role`. Never throws.
 * @param config - The Player Services settings.
 * @param schema - The schema the function lives in.
 * @param name - The function's name.
 * @param args - Its arguments by their SQL parameter names.
 * @returns The result; on a store refusal `code` is the snake_case code the database raised (e.g.
 * `sign_in_required`), on any other failure a PostgREST code (`PGRST202`), `http_<status>`, `invalid_answer`
 * or `unreachable`.
 */
export async function callStore<Value>(
  config: PlayerServicesConfig,
  schema: StoreSchema,
  name: string,
  args: Record<string, unknown>,
): Promise<StoreResult<Value>> {
  const response = await sendToStore(config, `/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { 'content-profile': schema, 'accept-profile': schema },
    body: JSON.stringify(args),
  });

  if (!response) {
    return { ok: false, code: UNREACHABLE_CODE };
  }

  const text = await response.text().catch(() => '');

  if (!response.ok) {
    return { ok: false, code: errorCodeOf(text, response.status) };
  }

  try {
    return { ok: true, data: (text.length === 0 ? null : JSON.parse(text)) as Value };
  } catch {
    return { ok: false, code: INVALID_ANSWER_CODE };
  }
}

/**
 * Creates a confirmed store account.
 * @param config - The Player Services settings.
 * @param email - The account's address (a placeholder: the store never sends mail).
 * @param appMetadata - What the account says about the player; players cannot edit it.
 * @returns `created` with the account's id; `email_taken` when the address already has an account (another
 * request is making, or made, the same one); `failed` when Auth refused otherwise or could not be reached.
 */
export async function createStoreAccount(
  config: PlayerServicesConfig,
  email: string,
  appMetadata: Record<string, unknown>,
): Promise<StoreAccountResult> {
  const response = await sendToStore(config, ACCOUNTS_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, email_confirm: true, app_metadata: appMetadata }),
  });

  if (!response) {
    return { status: 'failed' };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (!response.ok) {
    return isEmailTaken(response.status, answer) ? { status: 'email_taken' } : { status: 'failed' };
  }

  return typeof answer?.id === 'string' ? { status: 'created', accountId: answer.id } : { status: 'failed' };
}

/**
 * Whether Supabase Auth refused an account because its address already has one, recognised the way the kit's own
 * `createAccount` does (`game-backend-kit/functions/codewrx/auth-admin.ts`).
 * @param status - The HTTP status of the refusal.
 * @param refusal - The refusal's JSON body, or `null` when it had none.
 * @returns True for an address that is taken.
 */
function isEmailTaken(status: number, refusal: AuthRefusal | null): boolean {
  const errorCode = typeof refusal?.error_code === 'string' ? refusal.error_code : '';
  const errorMessage = typeof refusal?.msg === 'string' ? refusal.msg : '';

  return EMAIL_TAKEN_CODES.has(errorCode) || (status === EMAIL_TAKEN_STATUS && /already/i.test(errorMessage));
}

/**
 * Deletes a store account.
 * @param config - The Player Services settings.
 * @param accountId - The account's id.
 * @returns True when it is gone.
 */
export async function deleteStoreAccount(config: PlayerServicesConfig, accountId: string): Promise<boolean> {
  const response = await sendToStore(config, `${ACCOUNTS_PATH}/${encodeURIComponent(accountId)}`, {
    method: 'DELETE',
  });

  return response?.ok === true;
}

/**
 * Sends one request to the store with the secret key, through the injected fetch when a test set one.
 * @param config - The Player Services settings.
 * @param path - The path on the store, starting with a slash.
 * @param request - The method, the body and any headers beyond the key and the content type.
 * @returns The response, or `null` when the store could not be reached.
 */
async function sendToStore(config: PlayerServicesConfig, path: string, request: RequestInit): Promise<Response | null> {
  const fetchFunction = injectedFetch ?? globalThis.fetch;

  try {
    return await fetchFunction(`${config.storeUrl}${path}`, {
      ...request,
      headers: {
        apikey: config.storeSecretKey,
        authorization: `Bearer ${config.storeSecretKey}`,
        'content-type': 'application/json',
        ...(request.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    return null;
  }
}

/**
 * The code of a PostgREST error body.
 * @param text - The body.
 * @param status - The HTTP status, used when the body says nothing.
 * @returns The store's own code, PostgREST's code, or `http_<status>`.
 */
function errorCodeOf(text: string, status: number): string {
  let error: PostgrestError = {};

  try {
    // A body of `null` parses but names nothing, so it is read like an empty one.
    error = (JSON.parse(text) as PostgrestError | null) ?? {};
  } catch {
    return `http_${status}`;
  }

  if (error.code === STORE_ERROR_CODE && error.message) {
    return error.message;
  }

  return error.code || `http_${status}`;
}
