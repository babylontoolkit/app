/**
 * Decides and signs the pass a Game Backend asks for (supabase-game-backend D36, SPEC §14).
 *
 * A backend proves who it is with its backend key; codewrx keeps only the key's SHA-256. While the owner's
 * monthly plan is active the pass lasts `PASS_VALID_SECONDS`; during the notice of an ended plan it lasts until
 * the notice ends; after that the answer is a clear "no" (`subscription_required`).
 *
 * 🔴 Anything that is a fault on our side — a plan that cannot be read, a missing signing key, a store that is
 * down — is `retry`, never a "no". A backend goes offline on a "no", so a short outage must never shut down the
 * live games of paying developers. The pass and the backend key are secrets: nothing here logs either.
 */
import { timingSafeEqual } from 'node:crypto';
import { createScopedLogger } from '~/utils/logger';
import { getGameBackendStore, hashBackendKey } from './backends';
import { clearOpenNotice, readOpenNotice } from './notices';
import { checkPlanAccess } from './plan-access';
import { signPass } from './signed-pass';

const logger = createScopedLogger('game-backend.pass-issuer');

/** How long a pass lasts while the plan is active: 7 days, in seconds. */
export const PASS_VALID_SECONDS = 604800;

/** Passes one Supabase project may ask for in an hour, counted in this process. */
export const PASS_RATE_LIMIT_PER_HOUR = 30;

/** Random bytes in a nonce. As base64url without padding that is `NONCE_LENGTH` characters. */
export const NONCE_BYTES = 32;

/** Random bytes in a backend key. */
export const BACKEND_KEY_BYTES = 32;

const NONCE_LENGTH = Math.ceil((NONCE_BYTES * 4) / 3);
const PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;
const NONCE_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${NONCE_LENGTH}}$`);

const HOUR_MS = 60 * 60 * 1000;
const MS_PER_SECOND = 1000;

/** Rate windows kept before the old ones are dropped, so junk refs cannot grow the map without end. */
const MAX_RATE_WINDOWS = 10_000;

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_UNAVAILABLE = 503;

/** What a backend sends: its Supabase project ref, a fresh nonce, and its backend key. */
export interface PassRequest {
  projectRef: string;
  nonce: string;
  backendKey: string;
}

/** What the pass endpoint answers (D36). */
export type PassDecision =
  | { outcome: 'pass'; pass: string }
  | { outcome: 'refused'; status: 401 | 403; code: 'unknown_backend' | 'subscription_required' }
  | { outcome: 'retry'; status: 400 | 429 | 503 };

/** The passes one project ref asked for in the current hour. */
interface RateWindow {
  startedAt: number;
  count: number;
}

const rateWindows = new Map<string, RateWindow>();

const UNKNOWN_BACKEND: PassDecision = { outcome: 'refused', status: HTTP_UNAUTHORIZED, code: 'unknown_backend' };
const SUBSCRIPTION_REQUIRED: PassDecision = {
  outcome: 'refused',
  status: HTTP_FORBIDDEN,
  code: 'subscription_required',
};
const TRY_AGAIN_LATER: PassDecision = { outcome: 'retry', status: HTTP_UNAVAILABLE };

/** Specs only: forgets every rate window. */
export function resetPassRateLimitForTests(): void {
  rateWindows.clear();
}

/** Whether the body is one a backend could have sent. */
function isWellFormed(request: PassRequest): boolean {
  return (
    PROJECT_REF_PATTERN.test(request.projectRef) && NONCE_PATTERN.test(request.nonce) && request.backendKey.length > 0
  );
}

/** Drops the windows that ended, once the map grows large. */
function pruneRateWindows(now: number): void {
  if (rateWindows.size < MAX_RATE_WINDOWS) {
    return;
  }

  for (const [projectRef, window] of rateWindows) {
    if (now - window.startedAt >= HOUR_MS) {
      rateWindows.delete(projectRef);
    }
  }
}

/** Counts one request of this project ref, and says whether it is over the hourly limit. */
function isOverRateLimit(projectRef: string, now: number): boolean {
  pruneRateWindows(now);

  const window = rateWindows.get(projectRef);

  if (!window || now - window.startedAt >= HOUR_MS) {
    rateWindows.set(projectRef, { startedAt: now, count: 1 });
    return false;
  }

  window.count += 1;

  return window.count > PASS_RATE_LIMIT_PER_HOUR;
}

/** Compares two key hashes in constant time. */
function isSameHash(presentedHash: string, storedHash: string): boolean {
  const presented = Buffer.from(presentedHash, 'utf8');
  const stored = Buffer.from(storedHash, 'utf8');

  return presented.length === stored.length && timingSafeEqual(presented, stored);
}

/**
 * Signs a pass, or answers `retry` when the signing key is missing or unusable.
 *
 * @param claims - What the pass says, besides the issuer and key id `signPass` adds.
 */
function signedPass(claims: Record<string, unknown>, context: unknown): PassDecision {
  try {
    return { outcome: 'pass', pass: signPass(claims, context) };
  } catch (error) {
    logger.error(`Could not sign a Game Backend pass: ${(error as Error).message}`);
    return TRY_AGAIN_LATER;
  }
}

/**
 * Decides the pass of a backend whose key is already checked.
 *
 * @throws When the plan or the notice store cannot be read or written.
 */
async function decideForOwner(
  request: PassRequest,
  ownerId: string,
  context: unknown,
  now: number,
): Promise<PassDecision> {
  const access = await checkPlanAccess(ownerId, context);
  const { projectRef, nonce } = request;

  if (access === 'unavailable') {
    return TRY_AGAIN_LATER;
  }

  if (access === 'allowed') {
    await clearOpenNotice(ownerId, context, now);

    return signedPass(
      { projectRef, nonce, state: 'active', validForSeconds: PASS_VALID_SECONDS, noticeEndsAt: null },
      context,
    );
  }

  const notice = await readOpenNotice(ownerId, context, { openIfMissing: true, now });
  const msUntilOffline = notice ? Date.parse(notice.offlineAt) - now : 0;

  if (!notice || msUntilOffline <= 0) {
    return SUBSCRIPTION_REQUIRED;
  }

  const validForSeconds = Math.min(PASS_VALID_SECONDS, Math.floor(msUntilOffline / MS_PER_SECOND));

  return signedPass({ projectRef, nonce, state: 'notice', validForSeconds, noticeEndsAt: notice.offlineAt }, context);
}

/**
 * Decides and signs a pass. Never throws.
 *
 * @param request - What the backend sent. The backend key is hashed and never stored or logged.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns A pass; a refusal (`unknown_backend`, `subscription_required`) the backend acts on; or `retry`.
 */
export async function issuePass(
  request: PassRequest,
  context: unknown,
  now: number = Date.now(),
): Promise<PassDecision> {
  if (!isWellFormed(request)) {
    return { outcome: 'retry', status: HTTP_BAD_REQUEST };
  }

  if (isOverRateLimit(request.projectRef, now)) {
    return { outcome: 'retry', status: HTTP_TOO_MANY_REQUESTS };
  }

  try {
    const backend = await getGameBackendStore(context).get(request.projectRef);

    if (!backend || !isSameHash(await hashBackendKey(request.backendKey), backend.keyHash)) {
      return UNKNOWN_BACKEND;
    }

    return await decideForOwner(request, backend.userId, context, now);
  } catch (error) {
    logger.error(`Could not decide the pass of ${request.projectRef}: ${(error as Error).message}`);
    return TRY_AGAIN_LATER;
  }
}
