/**
 * The refusals of the Game Backend routes (supabase-game-backend T1).
 *
 * Each error carries a `name` listed in `SAFE_ERRORS` (`app/lib/.server/http.ts`), the HTTP `statusCode`
 * it answers with, and a machine-readable `reason` that `errorResponse` copies into the JSON body, so the
 * panel can react to the cause (offer **Connect again**, link to the plans page) instead of parsing a sentence.
 * No message here ever carries a request body, SQL text, a token or a key.
 */

/** No Supabase access in this browser session, or Supabase refused it: 401 `supabase_access_required`. */
export class SupabaseAccessRequiredError extends Error {
  readonly name = 'SupabaseAccessRequiredError';
  readonly statusCode = 401;
  readonly reason = 'supabase_access_required';

  /** @param message - The sentence the panel shows. */
  constructor(message = 'Connect your Supabase account to continue.') {
    super(message);
  }
}

/** The platform's own Supabase project was named: 403 `platform_project`. */
export class PlatformProjectError extends Error {
  readonly name = 'PlatformProjectError';
  readonly statusCode = 403;
  readonly reason = 'platform_project';

  /** @param message - The sentence the panel shows. */
  constructor(message = 'This Supabase project belongs to codewrx and cannot be used as a game backend.') {
    super(message);
  }
}

/** A change without an active plan: 403 `plan_required`; the panel links to `/settings/credits`. */
export class PlanRequiredError extends Error {
  readonly name = 'PlanRequiredError';
  readonly statusCode = 403;
  readonly reason = 'plan_required';

  /** @param message - The sentence the panel shows. */
  constructor(message = 'A monthly plan is needed to set up a game backend.') {
    super(message);
  }
}

/** The plan could not be read (codewrx or Stripe at fault): 503 `plan_unavailable`; never a "no". */
export class PlanUnavailableError extends Error {
  readonly name = 'PlanUnavailableError';
  readonly statusCode = 503;
  readonly reason = 'plan_unavailable';
  readonly isRetryable = true;

  /** @param message - The sentence the panel shows. */
  constructor(message = 'Your plan could not be checked right now. Please try again in a moment.') {
    super(message);
  }
}

/** Why the Supabase Management API refused a request, read from its HTTP status. */
export type ManagementApiFailure = 'unauthorized' | 'forbidden' | 'not_found' | 'paused' | 'rate_limited' | 'failed';

/** The HTTP status and body `reason` an App Builder route answers with for each Management API failure. */
const MANAGEMENT_FAILURE_RESPONSES: Record<ManagementApiFailure, { statusCode: number; responseReason: string }> = {
  unauthorized: { statusCode: 401, responseReason: 'supabase_access_required' },
  forbidden: { statusCode: 403, responseReason: 'supabase_forbidden' },
  not_found: { statusCode: 404, responseReason: 'supabase_not_found' },
  paused: { statusCode: 409, responseReason: 'supabase_paused' },
  rate_limited: { statusCode: 429, responseReason: 'supabase_rate_limited' },
  failed: { statusCode: 502, responseReason: 'supabase_failed' },
};

/**
 * Thrown for any non-2xx answer of the Supabase Management API, or when Supabase could not be reached.
 * It keeps the status, method and path only — never the body of the request or of the answer.
 * `reason` is the Supabase-side cause; `responseReason` is what `errorResponse` puts in the body.
 */
export class ManagementApiError extends Error {
  readonly name = 'ManagementApiError';

  /** The HTTP status this App Builder route answers with. */
  readonly statusCode: number;

  /** The body `reason` the panel reads, e.g. `supabase_paused`. */
  readonly responseReason: string;

  /**
   * @param status - Supabase's HTTP status; `0` when Supabase could not be reached at all.
   * @param path - The Management API path that was called, e.g. `/v1/projects`.
   * @param reason - The Supabase-side cause read from the status.
   * @param method - The HTTP method that was called.
   */
  constructor(
    readonly status: number,
    readonly path: string,
    readonly reason: ManagementApiFailure,
    readonly method = 'GET',
  ) {
    super(`Supabase answered ${status} for ${method} ${path}`);

    const response = MANAGEMENT_FAILURE_RESPONSES[reason];
    this.statusCode = response.statusCode;
    this.responseReason = response.responseReason;
  }
}
