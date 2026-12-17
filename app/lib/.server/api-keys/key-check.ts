/**
 * The developer API key check (codewrx-api-key D5, D9): a game server or the Unity Pro Tools present the owner's
 * `CODEWRX_API_KEY` and get a signed pass while the owner's monthly plan is active.
 *
 * The order is fixed, and each step runs only when the one before it passed:
 *
 * 1. Read the key (the route reads it from the headers, never the URL).
 * 2. Rate limit, per caller address and per key hash, before anything is read or looked up.
 * 3. Read and check the body: `service` is one of the two services; `nonce` is 43 base64url characters.
 * 4. Find the key's owner, decide with `decideOwnerAccess` (the same decision as Game Backend passes, so the two
 *    never disagree), then sign the pass with `signPass`.
 * 5. Record the key's use (at most once a minute).
 *
 * Answers: 200 `{ state, validForSeconds, noticeEndsAt, pass }`, plus `plan: 'SmallBusiness'` for the Unity Pro
 * Tools and `backends` for a game server; 401 `unknown_key` (the same bytes for an unknown and a revoked key);
 * 403 `subscription_required`; 400, 429 (with `Retry-After`) and 503, which mean "try again later".
 *
 * 🔴 A fault on our side — a store that is down, a plan that cannot be read, a missing signing key — is a 503,
 * never a refusal. The key, its hash and the pass are secrets: nothing here logs any of them.
 */
import {
  getUserRateLimitStore,
  type UserRateLimitDecision,
  type UserRateLimitRule,
} from '~/lib/.server/security/user-rate-limit';
import { getGameBackendStore } from '~/lib/.server/game-backend/backends';
import { decideOwnerAccess, type OwnerAccess } from '~/lib/.server/game-backend/owner-access';
import { signPass } from '~/lib/.server/game-backend/signed-pass';
import { createScopedLogger } from '~/utils/logger';
import { API_KEY_SERVICES, findActiveKeyOwner, hashApiKey, noteKeyUse, type ApiKeyService } from './api-keys';

const logger = createScopedLogger('api-keys.key-check');

const HOUR_MS = 60 * 60 * 1000;
const MS_PER_SECOND = 1000;

/** Checks one key may make in an hour. A game server checks once a day, an Editor once a session. */
export const KEY_CHECK_RATE_LIMIT: UserRateLimitRule = { windowMs: HOUR_MS, max: 60 };

/**
 * Checks one caller address may make in an hour, over all keys. Wider than the per-key limit, because a studio
 * behind one address runs several Editors and servers; it bounds a flood of made-up keys from one address.
 */
export const KEY_CHECK_ADDRESS_RATE_LIMIT: UserRateLimitRule = { windowMs: HOUR_MS, max: 600 };

/** The licence level a key grants the Unity Pro Tools (D7). */
export const UNITY_PRO_TOOLS_PLAN = 'SmallBusiness';

/** Base64url characters in a nonce: 32 random bytes without padding. */
const NONCE_LENGTH = 43;
const NONCE_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${NONCE_LENGTH}}$`);

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_UNAVAILABLE = 503;

/** What a caller sent, as the route read it. The body is read only after the key and the rate limit. */
export interface KeyCheckRequest {
  /** The key from `Authorization: Bearer` (or `X-Api-Key`), or `null`. Never logged. */
  presentedKey: string | null;

  /** The caller's address, for the per-address rate limit (`callerFingerprint`). */
  fingerprint: string;

  /** Reads the JSON body. Called at most once, after the rate limit. */
  readBody: () => Promise<unknown>;
}

/** A backend a game server serves (D9): every value is public. */
export interface ServedBackend {
  projectRef: string;
  supabaseUrl: string;
  publishableKey: string;
}

/** The HTTP answer of a check: the route sends it as JSON, with `no-store`. */
export interface KeyCheckAnswer {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

/** The checked body. */
interface KeyCheckBody {
  service: ApiKeyService;
  nonce: string;
}

const UNKNOWN_KEY: KeyCheckAnswer = { status: HTTP_UNAUTHORIZED, body: { code: 'unknown_key' }, headers: {} };
const SUBSCRIPTION_REQUIRED: KeyCheckAnswer = {
  status: HTTP_FORBIDDEN,
  body: { code: 'subscription_required' },
  headers: {},
};
const BAD_REQUEST: KeyCheckAnswer = { status: HTTP_BAD_REQUEST, body: { code: 'bad_request' }, headers: {} };
const TRY_AGAIN_LATER: KeyCheckAnswer = { status: HTTP_UNAVAILABLE, body: { code: 'try_again_later' }, headers: {} };

/** Whether a value is one of the services that present a key. */
function isApiKeyService(value: unknown): value is ApiKeyService {
  return API_KEY_SERVICES.some((service) => service === value);
}

/** The body as a check, or `null` when it is not one a caller could have sent. */
function checkedBody(body: unknown): KeyCheckBody | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }

  const { service, nonce } = body as Record<string, unknown>;

  if (!isApiKeyService(service) || typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) {
    return null;
  }

  return { service, nonce };
}

/** The 429 answer of a refused rate-limit decision, with the whole seconds to wait. */
function rateLimited(decision: UserRateLimitDecision, now: number): KeyCheckAnswer {
  const retryAfterSeconds = Math.max(1, Math.ceil((decision.resetAt - now) / MS_PER_SECOND));

  return {
    status: HTTP_TOO_MANY_REQUESTS,
    body: { code: 'rate_limited' },
    headers: { 'Retry-After': String(retryAfterSeconds) },
  };
}

/**
 * Counts one check against both limits.
 *
 * @returns The 429 answer, or `null` when the check may go on.
 */
async function overRateLimit(presentedKey: string, fingerprint: string, now: number): Promise<KeyCheckAnswer | null> {
  const store = getUserRateLimitStore();
  const byAddress = await store.hit(`codewrx-key-check:address:${fingerprint}`, KEY_CHECK_ADDRESS_RATE_LIMIT, now);

  if (!byAddress.allowed) {
    logger.warn(`Rate limited key checks from ${fingerprint}`);
    return rateLimited(byAddress, now);
  }

  const byKey = await store.hit(`codewrx-key-check:key:${await hashApiKey(presentedKey)}`, KEY_CHECK_RATE_LIMIT, now);

  return byKey.allowed ? null : rateLimited(byKey, now);
}

/** Reads the body, treating one that is not JSON as no body. */
async function readBodySafely(readBody: () => Promise<unknown>): Promise<unknown> {
  try {
    return await readBody();
  } catch {
    return null;
  }
}

/**
 * The owner's backends a game server serves: those with a recorded address only (D9, D10).
 *
 * @throws When the backend store cannot be read.
 */
async function servedBackends(ownerId: string, context: unknown): Promise<ServedBackend[]> {
  const records = await getGameBackendStore(context).listByUser(ownerId);
  const served: ServedBackend[] = [];

  for (const record of records) {
    if (record.supabaseUrl && record.publishableKey) {
      served.push({
        projectRef: record.projectRef,
        supabaseUrl: record.supabaseUrl,
        publishableKey: record.publishableKey,
      });
    }
  }

  return served;
}

/**
 * Signs the pass of an owner whose services keep running, and answers it.
 *
 * @throws When the backend store cannot be read.
 */
async function grantedAnswer(
  access: Extract<OwnerAccess, { state: 'active' | 'notice' }>,
  body: KeyCheckBody,
  ownerId: string,
  context: unknown,
  now: number,
): Promise<KeyCheckAnswer> {
  const noticeEndsAt = access.state === 'notice' ? access.noticeEndsAt : null;
  const decision = { state: access.state, validForSeconds: access.validForSeconds, noticeEndsAt };
  const backends = body.service === 'game_server' ? await servedBackends(ownerId, context) : null;
  const gameServerClaims = backends
    ? { projectRefs: backends.map((backend) => backend.projectRef), issuedAt: new Date(now).toISOString() }
    : {};
  let pass: string;

  try {
    pass = signPass({ service: body.service, nonce: body.nonce, ...decision, ...gameServerClaims }, context);
  } catch (error) {
    logger.error(`Could not sign a key check pass: ${(error as Error).message}`);
    return TRY_AGAIN_LATER;
  }

  const serviceFields = backends ? { backends } : { plan: UNITY_PRO_TOOLS_PLAN };

  return { status: HTTP_OK, body: { ...decision, ...serviceFields, pass }, headers: {} };
}

/**
 * Answers a developer API key check. Never throws: every fault is a 503 the caller retries.
 *
 * @param request - The key, the caller's address and the body reader, as the route read them.
 * @param context - The Remix load context.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns The status, the JSON body and extra headers (`Retry-After` on a 429).
 */
export async function checkApiKey(
  request: KeyCheckRequest,
  context: unknown,
  now: number = Date.now(),
): Promise<KeyCheckAnswer> {
  try {
    const presentedKey = request.presentedKey ?? '';
    const limited = await overRateLimit(presentedKey, request.fingerprint, now);

    if (limited) {
      return limited;
    }

    const body = checkedBody(await readBodySafely(request.readBody));

    if (!body) {
      return BAD_REQUEST;
    }

    const owner = await findActiveKeyOwner(presentedKey, context);

    if (!owner) {
      return UNKNOWN_KEY;
    }

    const access = await decideOwnerAccess(owner.userId, context, now);

    if (access.state === 'retry') {
      return TRY_AGAIN_LATER;
    }

    await noteKeyUse(owner.keyId, body.service, context, now);

    if (access.state === 'refused') {
      return SUBSCRIPTION_REQUIRED;
    }

    return await grantedAnswer(access, body, owner.userId, context, now);
  } catch (error) {
    logger.error(`Could not answer a key check: ${(error as Error).message}`);
    return TRY_AGAIN_LATER;
  }
}
