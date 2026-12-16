/**
 * Keeps the backend's pass fresh (D36): the signed permit from codewrx that keeps player calls running.
 *
 * The cron job `codewrx-pass` calls `POST /pass/refresh` every 10 minutes. codewrx is asked only when it is
 * needed — the last attempt failed, the stored state is not `active`, or the pass is `PASS_RENEW_AFTER_HOURS`
 * old — so a renewed plan takes effect within minutes and an active backend asks about once a day.
 *
 * A pass is stored only when its signature, issuer, key id, project and nonce are all right. A refusal with
 * a `code` takes the backend offline at once; anything else (codewrx unreachable, busy, a bad answer) keeps
 * the pass it has, so a codewrx outage never stops the games while their pass lasts.
 *
 * 🔴 The backend key and every pass are secrets: never logged, never answered.
 */
import { decodeBase64, encodeBase64Url, HTTP_STATUS } from './answers';
import { projectRefOf, type FunctionEnvironment } from './environment';
import { callRpc } from './postgrest';

/** A stored active pass younger than this is not renewed. */
export const PASS_RENEW_AFTER_HOURS = 23;

/** Who signs a pass. Any other issuer is refused. */
const PASS_ISSUER = 'codewrx-app-builder';

/** Random bytes in a nonce. */
const NONCE_BYTES = 32;

/** Length of a key id, in base64url characters (as `passKeyId` in the App Builder computes it). */
const KEY_ID_LENGTH = 16;

/** The longest validity codewrx gives a pass: 7 days, in seconds. */
const MAXIMUM_VALID_SECONDS = 604800;

/** Seconds in an hour. */
const SECONDS_PER_HOUR = 3600;

/** A codewrx refusal code: snake_case, as `unknown_backend` or `subscription_required`. */
const REFUSAL_CODE_PATTERN = /^[a-z_]{1,64}$/;

/** The algorithm a pass is signed with. */
const PASS_SIGNATURE_ALGORITHM = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

/** What a refresh did. */
export type PassRefreshResult =
  | { ok: true; skipped: true }
  | { ok: true; skipped: false; state: PassState; validForSeconds: number }
  | { ok: false; reason: string };

/** The states a pass can be stored in. */
export type PassState = 'active' | 'notice';

/** The stored pass, as `codewrx_private.read_pass()` answers. */
interface StoredPass {
  state: string;
  lastAttemptOk: boolean | null;
  secondsSinceReceived: number | null;
  online: boolean;
}

/** The claims of a pass this backend accepts. */
interface PassClaims {
  state: PassState;
  validForSeconds: number;
  noticeEndsAt: string | null;
}

/** What codewrx answered. */
type PassAnswer = { kind: 'pass'; pass: string } | { kind: 'refused'; code: string } | { kind: 'unavailable' };

/**
 * Renews the pass when it is needed.
 *
 * @param environment - The function's settings.
 * @returns `skipped` when the stored pass is fresh; the stored state; or why nothing was stored.
 */
export async function refreshPass(environment: FunctionEnvironment): Promise<PassRefreshResult> {
  const stored = await callRpc<StoredPass>(environment, 'codewrx_private', 'read_pass', {}, environment.secretKey);

  if (!stored.ok) {
    return { ok: false, reason: 'database_unavailable' };
  }

  if (isFresh(stored.data)) {
    return { ok: true, skipped: true };
  }

  const nonce = encodeBase64Url(crypto.getRandomValues(new Uint8Array(NONCE_BYTES)));
  const answer = await askForPass(environment, nonce);

  if (answer.kind === 'refused') {
    await callServiceFunction(environment, 'store_pass_refusal', { code: answer.code });
    return { ok: false, reason: answer.code };
  }

  const claims = answer.kind === 'pass' ? await verifyPass(environment, answer.pass, nonce) : null;

  if (!claims) {
    await callServiceFunction(environment, 'note_pass_attempt', { ok: false });
    return { ok: false, reason: answer.kind === 'pass' ? 'pass_invalid' : 'codewrx_unavailable' };
  }

  const isStored = await callServiceFunction(environment, 'store_pass', {
    state: claims.state,
    valid_for_seconds: claims.validForSeconds,
    notice_ends_at: claims.noticeEndsAt,
  });

  return isStored
    ? { ok: true, skipped: false, state: claims.state, validForSeconds: claims.validForSeconds }
    : { ok: false, reason: 'database_unavailable' };
}

/**
 * Whether the stored pass needs no renewal: the last attempt worked, it is `active`, and it is younger than
 * `PASS_RENEW_AFTER_HOURS` by the database's own clock.
 *
 * @param stored - The stored pass.
 * @returns `true` to skip asking codewrx.
 */
function isFresh(stored: StoredPass): boolean {
  const renewAfterSeconds = PASS_RENEW_AFTER_HOURS * SECONDS_PER_HOUR;

  return (
    stored.lastAttemptOk === true &&
    stored.state === 'active' &&
    stored.secondsSinceReceived !== null &&
    stored.secondsSinceReceived < renewAfterSeconds
  );
}

/**
 * Calls one of the kit's service functions.
 *
 * @param environment - The function's settings.
 * @param name - The function in `codewrx_private`.
 * @param args - Its arguments.
 * @returns `true` when it ran.
 */
async function callServiceFunction(
  environment: FunctionEnvironment,
  name: string,
  args: Record<string, unknown>,
): Promise<boolean> {
  const result = await callRpc<null>(environment, 'codewrx_private', name, args, environment.secretKey);

  return result.ok;
}

/**
 * Asks codewrx for a pass (`POST <appUrl>/api/game-backend/pass`).
 *
 * @param environment - The function's settings.
 * @param nonce - This request's nonce; the pass must repeat it.
 * @returns The pass, a refusal with its code, or `unavailable` (try again on the next run).
 */
async function askForPass(environment: FunctionEnvironment, nonce: string): Promise<PassAnswer> {
  let response: Response;

  try {
    response = await environment.fetchFunction(`${environment.appUrl}/api/game-backend/pass`, {
      method: 'POST',
      headers: { authorization: `Bearer ${environment.backendKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ projectRef: projectRefOf(environment.supabaseUrl), nonce }),
    });
  } catch {
    return { kind: 'unavailable' };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const isRefusalStatus = response.status === HTTP_STATUS.unauthorized || response.status === HTTP_STATUS.forbidden;

  if (response.ok && typeof answer?.pass === 'string') {
    return { kind: 'pass', pass: answer.pass };
  }

  if (isRefusalStatus && typeof answer?.code === 'string' && REFUSAL_CODE_PATTERN.test(answer.code)) {
    return { kind: 'refused', code: answer.code };
  }

  return { kind: 'unavailable' };
}

/**
 * Checks a pass: signature with the pass public key, issuer, key id, project ref and nonce, then the shape of
 * what it grants.
 *
 * @param environment - The function's settings.
 * @param pass - The pass: `base64url(JSON) + '.' + base64url(signature)`.
 * @param nonce - The nonce this backend sent.
 * @returns Its claims, or `null` when any check fails.
 */
async function verifyPass(environment: FunctionEnvironment, pass: string, nonce: string): Promise<PassClaims | null> {
  try {
    const [encodedPayload, encodedSignature, ...extraParts] = pass.split('.');

    if (!encodedPayload || !encodedSignature || extraParts.length > 0) {
      return null;
    }

    const publicKeyBytes = decodeBase64(environment.passPublicKey);
    const publicKey = await crypto.subtle.importKey('spki', publicKeyBytes, PASS_SIGNATURE_ALGORITHM, false, [
      'verify',
    ]);
    const isSigned = await crypto.subtle.verify(
      PASS_SIGNATURE_ALGORITHM.name,
      publicKey,
      decodeBase64(encodedSignature),
      new TextEncoder().encode(encodedPayload),
    );

    if (!isSigned) {
      return null;
    }

    const payload = JSON.parse(new TextDecoder().decode(decodeBase64(encodedPayload))) as Record<string, unknown>;
    const isFromCodewrx = payload.issuer === PASS_ISSUER && payload.keyId === (await keyIdOf(publicKeyBytes));
    const isForThisRequest = payload.projectRef === projectRefOf(environment.supabaseUrl) && payload.nonce === nonce;

    return isFromCodewrx && isForThisRequest ? claimsOf(payload) : null;
  } catch {
    return null;
  }
}

/**
 * The id of the pass key: the first 16 characters of the base64url SHA-256 of its SPKI bytes.
 *
 * @param publicKeyBytes - The public key, SPKI DER.
 * @returns The key id.
 */
async function keyIdOf(publicKeyBytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', publicKeyBytes));

  return encodeBase64Url(digest).slice(0, KEY_ID_LENGTH);
}

/**
 * Reads what a signed pass grants.
 *
 * @param payload - The pass's claims.
 * @returns The claims, or `null` when one is missing or out of range.
 */
function claimsOf(payload: Record<string, unknown>): PassClaims | null {
  const { state, validForSeconds, noticeEndsAt } = payload;
  const isState = state === 'active' || state === 'notice';
  const isValidity =
    typeof validForSeconds === 'number' &&
    Number.isInteger(validForSeconds) &&
    validForSeconds > 0 &&
    validForSeconds <= MAXIMUM_VALID_SECONDS;
  const isNoticeEnd = noticeEndsAt === null || noticeEndsAt === undefined || typeof noticeEndsAt === 'string';

  if (!isState || !isValidity || !isNoticeEnd) {
    return null;
  }

  return { state, validForSeconds, noticeEndsAt: typeof noticeEndsAt === 'string' ? noticeEndsAt : null };
}
