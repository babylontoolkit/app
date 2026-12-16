/**
 * Uniform error responses for server routes (SPEC §4.5.3, §5).
 *
 * Every route that touches a project throws the same small set of errors, and they must all come back
 * to the client with the same shape — so a 404 for "not yours" is indistinguishable from a 404 for
 * "does not exist" (see `requireOwnedProject`: telling them apart would turn the API into an
 * enumeration oracle).
 *
 * The other rule: **never leak an internal error message to the client.** A Postgres error text can
 * carry table names, column names, and constraint names. Log the detail; return a sentence.
 */
import { json } from '@remix-run/cloudflare';
import { createScopedLogger } from '~/utils/logger';
import { requireVerifiedUser } from '~/lib/.server/supabase/auth';

const logger = createScopedLogger('http');

interface CodedError {
  statusCode?: number;
  isRetryable?: boolean;
  message?: string;
  name?: string;

  /** Set by `RateLimitedError`; becomes the `Retry-After` header below. */
  retryAfterSeconds?: number;

  /** A machine-readable cause the client can act on (e.g. `plan_required`); copied into the body. */
  reason?: string;

  /**
   * The body `reason` when it differs from `reason` — `ManagementApiError` keeps Supabase's own cause in
   * `reason` (`paused`) and answers the panel with `responseReason` (`supabase_paused`).
   */
  responseReason?: string;
}

/**
 * Errors we RAISE on purpose and whose messages are safe (and useful) to show the user.
 *
 * Exported as a `ReadonlySet` so a spec can pin membership — "this refusal is describable" is a real
 * property of a thrown class, and a message assertion cannot see it (a plain `Error` with perfect
 * wording becomes a generic 500). Readonly because an importer that could `.add()` here would be
 * widening what the server discloses, from a module that never intended to offer that.
 */
export const SAFE_ERRORS: ReadonlySet<string> = new Set([
  'UnauthorizedError',
  'ForbiddenError',
  'NotFoundError',
  'NotConfiguredError',
  'DuplicateGrantError',
  'DuplicatePaymentError',
  'BuildTooLargeError',
  'SeedTooLargeError',

  /*
   * The import refusals (§4.13, `git/clone.ts`). Each names the limitation it hit — an unsupported
   * host, the size cap and its env var, the LFS paths — and a refusal that names no cause is read as
   * the button being broken (`share/build-failure.ts`, the same lesson one door over).
   */
  'RateLimitedError',

  /* A delete or chat move refused until a managed session's billing is secured (no-unbilled-usage R1-b). */
  'ManagedSettlementUnconfirmedError',
  'UnsupportedGitHostError',
  'CloneTooLargeError',
  'LfsPointerError',
  'RootAbsoluteAssetError',
  'UnmountableRouterBasenameError',
  'AccountDeletionError',

  /*
   * The Unity subscription check (§4.18a). A Unity Editor has no browser to read a generic 500 in, so
   * "your email parameter is unusable" has to arrive as those words or it reads as the endpoint being
   * down — and the developer files it against the wrong thing.
   */
  'InvalidEmailError',

  /*
   * The Unity Bridge refusals (§4.17): an expired install code, the device cap, a refused operation. The
   * Desktop Agent and the Unity Bridge dialog both show the sentence verbatim.
   */
  'BridgeRefusedError',

  /*
   * Buying and plan changes (§4.6). The first says why it is not allowed, the second that the payment
   * company did not answer. The company's own words never reach the buyer.
   */
  'PurchaseRefusedError',
  'PaymentProviderError',

  /*
   * The closed beta (`closed-beta-whitelist`, 2026-12-14). The first asks the caller to try again when
   * the invite list cannot be read; the other two tell an admin which pasted entries were refused or that
   * the list is full. A refusal of an unlisted email is a `ForbiddenError`, already above.
   */
  'WhitelistUnavailableError',
  'WhitelistEntryError',
  'WhitelistFullError',

  /*
   * The Game Backend (supabase-game-backend T1, `game-backend/errors.ts`). Each names what the developer
   * must do next — connect Supabase, pick another project, subscribe — and carries a `reason` the panel
   * reads. `ManagementApiError`'s message is `Supabase answered <status> for <method> <path>`: never a body.
   */
  'SupabaseAccessRequiredError',
  'PlatformProjectError',
  'PlanRequiredError',
  'PlanUnavailableError',
  'ManagementApiError',
]);

/**
 * Turns any thrown error into the uniform JSON error response.
 * The message is kept only for errors named in `SAFE_ERRORS`; a string `reason` (or `responseReason`)
 * on the error becomes the body's `reason` field, and an error without one has no `reason` field at all.
 * @param error - Whatever a route handler threw.
 * @returns The JSON response with the error's `statusCode` (500 when it has none).
 */
export function errorResponse(error: unknown): Response {
  const coded = error as CodedError;
  const status = coded?.statusCode ?? 500;

  if (status >= 500) {
    logger.error(`${coded?.name ?? 'Error'}: ${coded?.message}`);
  }

  const safe = coded?.name && SAFE_ERRORS.has(coded.name);

  /*
   * `Retry-After` was PROMISED AND NEVER SENT (found 2026-08-14 by curling a real 429).
   *
   * `RateLimitedError`'s doc comment has always described itself as "429 + `Retry-After`", and it does
   * carry `retryAfterSeconds` — but every throw funnels through here, and here built a body and a
   * status and no headers at all. So the one machine-readable field a client needs in order to back
   * off correctly was computed, documented, and dropped on the floor, for every rate-limited route.
   *
   * It matters most for the callers least able to improvise: a Unity Editor (§4.18a) and any script
   * hitting the import limit will either retry immediately — making the limit worse — or give up. A
   * sentence in prose ("about 1 minute") is for a human; this is for the client.
   *
   * Conditional rather than always-on: `Retry-After` on a 401 or a 404 would be meaningless.
   */
  const headers: Record<string, string> =
    typeof coded?.retryAfterSeconds === 'number' && Number.isFinite(coded.retryAfterSeconds)
      ? { 'Retry-After': String(Math.max(1, Math.ceil(coded.retryAfterSeconds))) }
      : {};

  const reason = typeof coded?.responseReason === 'string' ? coded.responseReason : coded?.reason;

  return json(
    {
      error: true,
      message: safe ? coded.message : 'Something went wrong on our end. Please try again.',
      statusCode: status,
      isRetryable: coded?.isRetryable ?? status >= 500,
      ...(typeof reason === 'string' ? { reason } : {}),
    },
    { status, headers },
  );
}

/** Wrap a route handler so thrown auth/ownership errors become correct responses. */
export async function handle<T>(fn: () => Promise<T>): Promise<T | Response> {
  try {
    return await fn();
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Auth gate for inherited routes that reach OUT on the platform's behalf (git/GitHub/GitLab/Netlify/
 * Vercel/Supabase passthroughs and deploys). Returns a 401/403 `Response` when the caller is not a
 * verified user, or `null` to proceed.
 *
 * These routes were anonymous, and several fall back to a PLATFORM provider token when the caller
 * sends none — so an anonymous request used our token, our quota, and our bandwidth with no way to
 * attribute the spend (SPEC §4.5.4, §5). A verified session is the floor for any outbound call. Use:
 *
 *   const denied = await denyUnlessVerified(request, context);
 *   if (denied) return denied;
 */
export async function denyUnlessVerified(request: Request, context: unknown): Promise<Response | null> {
  try {
    await requireVerifiedUser(request, context);
    return null;
  } catch (error) {
    return errorResponse(error);
  }
}
