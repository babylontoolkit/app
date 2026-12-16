/**
 * Calls the admin routes of the kit's `codewrx` Edge Function in the developer's Supabase (supabase-game-backend
 * T5, T26): `/admin/discord-secret`, the shop's keys, products, orders and real payments, and imports.
 *
 * The admin key is read from the developer's Vault (`codewrx:admin_key`) for each call and never kept. Logs
 * method, path, status and project id only — never a body, the key, or an answer. A refusal passes on only the
 * details the panel shows (check names, a product id, capped text), never the rest of the answer.
 */
import { BackendRefusal, functionUrlOf, requireBackendRef, type BackendRequest } from './backend-request';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-backend.function-admin');

/** The header the function checks admin calls by. */
export const ADMIN_KEY_HEADER = 'x-codewrx-admin-key';

/** The Vault name of the admin key. */
export const ADMIN_KEY_VAULT_NAME = 'codewrx:admin_key';

/** The SQL that reads the admin key from Vault. The name is a constant, so nothing is interpolated. */
const READ_ADMIN_KEY_SQL = `select decrypted_secret from vault.decrypted_secrets where name = '${ADMIN_KEY_VAULT_NAME}'`;

/** What every function route answers. */
type FunctionAnswer = { ok: true } & Record<string, unknown>;

/** The function's refusal statuses passed on as they are: the caller's own mistake, a missing thing, a conflict. */
const PASSED_ON_STATUSES = new Set([400, 404, 409]);

/** The status of every other refusal: the function, or Xsolla behind it, failed. */
const FUNCTION_FAILED_STATUS = 502;

/** The longest refusal text passed on (`syncReason`, `message`), in characters. */
const MAXIMUM_DETAIL_TEXT_LENGTH = 500;

/** The most names `failed` passes on. */
const MAXIMUM_FAILED_NAMES = 10;

/** A refusal or check name: snake_case, as the function writes them. */
const SNAKE_CASE_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** A product id, as the kit requires it. */
const PRODUCT_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** The sentence the panel shows for each refusal of the function's admin routes; others get the general one. */
const REFUSAL_SENTENCES: Readonly<Record<string, string>> = {
  invalid_request:
    'Your Supabase found something missing or out of range in the change, so nothing was changed. Check every field and try again.',
  checks_failed: 'Real payments need every check to pass first.',
  product_exists: 'This game already has a product with that ID.',
  product_sold: 'This product was sold, so it stays as a payment record. Take it off sale instead.',
  product_in_use: 'A bundle or pack holds this product. Take it out of there first.',
  kind_cannot_change: "A product's kind cannot change. Make a new product instead.",
  content_unknown: 'A bundle or pack holds a product this game does not have.',
  product_unknown: 'That product is not in this game.',
  player_unknown: 'No player with that Discord id has signed in to this game yet.',
  already_resolved: 'That order was already granted.',
  shop_not_configured: 'Save your Xsolla keys in Set up Xsolla first.',
  out_of_step:
    'Xsolla took the change but your Supabase did not, and putting Xsolla back failed. Use Fix on the product.',
  xsolla_refused: 'Xsolla refused the change.',
  xsolla_key_refused: 'Xsolla refused the API key. Replace the keys.',
  xsolla_unreachable: 'Xsolla could not be reached. Try again in a moment.',
  database_failed: 'Your Supabase did not take the change, so nothing was changed. Try again.',
  backend_offline: "This game's online services are offline. Renew your plan to make changes.",
};

/** The sentence of a refusal without one of its own. */
const GENERAL_REFUSAL_SENTENCE = 'The codewrx function in Supabase refused the change.';

/**
 * Reads the admin key from the developer's Vault.
 * @param backend - The guarded request.
 * @param projectRef - The Supabase project ref.
 * @returns The key.
 * @throws BackendRefusal (409 `setup_incomplete`) when the key is missing (setup has not finished).
 */
async function readAdminKey(backend: BackendRequest, projectRef: string): Promise<string> {
  const rows = await backend.api.runSql(projectRef, READ_ADMIN_KEY_SQL);
  const adminKey = rows[0]?.decrypted_secret;

  if (typeof adminKey !== 'string' || adminKey.length === 0) {
    throw new BackendRefusal(409, 'setup_incomplete', 'Setup has not finished. Run Set up again to repair it.');
  }

  return adminKey;
}

/**
 * Reads a function answer, which is `{ ok: true, … }` or `{ ok: false, reason }`.
 * @param response - The function's response.
 * @returns The decoded body, or `null` when it is not JSON.
 */
async function readFunctionBody(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Calls the function's admin routes; the admin key is read from Vault per call (`codewrx:admin_key`) and never kept.
 * @param backend - The guarded request of a project with a backend.
 * @param path - The admin route, e.g. `/admin/discord-secret`.
 * @param body - The JSON body. Never logged.
 * @returns The function's `{ ok: true, … }` answer.
 * @throws BackendRefusal (502 `function_unreachable`, or the function's own `reason` with its 400/404/409 status
 *   and its safe details — see `functionRefusalOf`) when it refuses or fails.
 */
export async function callFunctionAdmin<T>(
  backend: BackendRequest,
  path: `/admin/${string}`,
  body: unknown,
): Promise<T> {
  const projectRef = requireBackendRef(backend.project);

  // Reading the key goes through the Management API, which refuses the platform's own project before any call.
  const adminKey = await readAdminKey(backend, projectRef);
  let response: Response;

  try {
    response = await fetch(`${functionUrlOf(projectRef)}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ADMIN_KEY_HEADER]: adminKey },
      body: JSON.stringify(body),
    });
  } catch {
    logger.warn(`POST ${path} → unreachable (project ${backend.project.id})`);
    throw new BackendRefusal(502, 'function_unreachable', 'The codewrx function in Supabase could not be reached.');
  }

  logger.info(`POST ${path} → ${response.status} (project ${backend.project.id})`);

  const answer = await readFunctionBody(response);

  if (!response.ok || answer?.ok !== true) {
    throw functionRefusalOf(response.status, answer);
  }

  return answer as FunctionAnswer as T;
}

/**
 * Turns a function refusal into the route's: our own sentence, the function's `reason`, a 400/404/409 kept as it is
 * (anything else is 502), and only the refusal details the panel shows — `failed` check names, the `productId` and
 * `syncReason` of a product out of step, Xsolla's `message` (as `xsollaMessage`) — each checked and capped. No other field of the body
 * is ever passed on.
 * @param status - The function's HTTP status.
 * @param answer - Its decoded body, or `null`.
 * @returns The refusal.
 */
export function functionRefusalOf(status: number, answer: Record<string, unknown> | null): BackendRefusal {
  const reason =
    typeof answer?.reason === 'string' && SNAKE_CASE_NAME.test(answer.reason) ? answer.reason : 'function_failed';
  const statusCode = PASSED_ON_STATUSES.has(status) ? status : FUNCTION_FAILED_STATUS;
  const sentence = REFUSAL_SENTENCES[reason] ?? GENERAL_REFUSAL_SENTENCE;

  return new BackendRefusal(statusCode, reason, sentence, safeRefusalDetails(answer));
}

/**
 * The refusal details the panel may show, each checked: names, a product id, and capped text.
 * @param answer - The function's body, or `null`.
 * @returns The details; empty when there are none.
 */
function safeRefusalDetails(answer: Record<string, unknown> | null): Record<string, unknown> {
  const details: Record<string, unknown> = {};

  if (Array.isArray(answer?.failed)) {
    details.failed = answer.failed
      .filter((name): name is string => typeof name === 'string' && SNAKE_CASE_NAME.test(name))
      .slice(0, MAXIMUM_FAILED_NAMES);
  }

  if (typeof answer?.productId === 'string' && PRODUCT_ID_PATTERN.test(answer.productId)) {
    details.productId = answer.productId;
  }

  const syncReason = cappedTextOf(answer?.syncReason);
  const xsollaMessage = cappedTextOf(answer?.message);

  if (syncReason !== null) {
    details.syncReason = syncReason;
  }

  // Renamed: `message` of a route's answer is our own sentence, which the details must never replace.
  if (xsollaMessage !== null) {
    details.xsollaMessage = xsollaMessage;
  }

  return details;
}

/**
 * Text of a refusal, trimmed and capped.
 * @param value - The field.
 * @returns The text, or `null` when there is none.
 */
function cappedTextOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }

  return value.trim().slice(0, MAXIMUM_DETAIL_TEXT_LENGTH);
}
