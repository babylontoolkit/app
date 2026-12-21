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
 * It also checks the pass a game server sends with a confirmed score (`verifyGameServerPass`, codewrx-api-key
 * D14): the same codewrx signature, for the account that owns this backend.
 *
 * And it reads the statement CODEWRX signs when a player signed in there (`readSignInStatement`,
 * codewrx-player-services D21): the same signature again, for this backend's own project.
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

/** The service a game server's pass is issued for (`POST /api/codewrx/key-check`, codewrx-api-key D14). */
const GAME_SERVER_SERVICE = 'game_server';

/** The service a CODEWRX sign-in statement is issued for (codewrx-player-services D21). */
const PLAYER_SIGN_IN_SERVICE = 'player_sign_in';

/** The longest validity a sign-in statement may claim: 5 minutes, in seconds. CODEWRX signs them for 120. */
const MAXIMUM_STATEMENT_VALID_SECONDS = 300;

/** The domain every hosted Supabase project lives under: `<ref>.supabase.co`. */
const HOSTED_SUPABASE_DOMAIN = '.supabase.co';

/** Milliseconds in a second. */
const MILLISECONDS_PER_SECOND = 1000;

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

/** What a CODEWRX sign-in statement says, once its signature and claims are checked. */
export interface SignInStatement {
  /** The game the player signed in to. */
  gameId: string;

  /** The player's Discord id, as CODEWRX read it from Discord. */
  discordId: string;

  /** Their Discord username. */
  username: string;

  /** The name Discord shows for them. */
  displayName: string;

  /** Their avatar address, or `null` when they have none. */
  avatarUrl: string | null;

  /** The statement's own id: a statement signs a player in once. */
  nonce: string;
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
 * Checks a pass: signature, issuer and key id (`readSignedPass`), then project ref and nonce, then the shape of
 * what it grants.
 *
 * @param environment - The function's settings.
 * @param pass - The pass: `base64url(JSON) + '.' + base64url(signature)`.
 * @param nonce - The nonce this backend sent.
 * @returns Its claims, or `null` when any check fails.
 */
async function verifyPass(environment: FunctionEnvironment, pass: string, nonce: string): Promise<PassClaims | null> {
  const payload = await readSignedPass(environment.passPublicKey, pass);

  if (!payload) {
    return null;
  }

  const isForThisRequest = payload.projectRef === projectRefOf(environment.supabaseUrl) && payload.nonce === nonce;

  return isForThisRequest ? claimsOf(payload) : null;
}

/**
 * Reads a pass codewrx signed: the RSA-SHA256 signature verifies with the pass public key, the issuer is
 * `codewrx-app-builder` and the key id is that key's. Shared by the backend's own pass and a game server's
 * pass (codewrx-api-key D14); each caller then checks the claims it cares about.
 *
 * @param passPublicKey - The pass public key: base64 SPKI DER (`CODEWRX_PASS_PUBLIC_KEY`).
 * @param pass - The pass: `base64url(JSON) + '.' + base64url(signature over the first part's ASCII)`.
 * @returns Its claims, or `null` when it is malformed, unsigned, or not from codewrx. Never throws.
 */
export async function readSignedPass(passPublicKey: string, pass: string): Promise<Record<string, unknown> | null> {
  try {
    const [encodedPayload, encodedSignature, ...extraParts] = pass.split('.');

    if (!encodedPayload || !encodedSignature || extraParts.length > 0) {
      return null;
    }

    const publicKeyBytes = decodeBase64(passPublicKey);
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

    return isFromCodewrx ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Checks the pass a game server got from `POST /api/codewrx/key-check` (codewrx-api-key D14), in this order:
 * signed by codewrx, for the `game_server` service, `active` or `notice`, `issuedAt + validForSeconds` not past,
 * and this backend's project ref in `projectRefs`. It proves the server runs on the key of the account that owns
 * this backend, so it may relay that backend's confirmed scores.
 *
 * @param environment - The function's settings.
 * @param pass - The pass from `x-codewrx-server-pass`. A secret: never logged.
 * @param now - The time to check against, in epoch milliseconds. Default: now.
 * @returns `true` only when every check holds.
 */
export async function verifyGameServerPass(
  environment: FunctionEnvironment,
  pass: string,
  now: number = Date.now(),
): Promise<boolean> {
  const payload = await readSignedPass(environment.passPublicKey, pass);

  if (payload?.service !== GAME_SERVER_SERVICE) {
    return false;
  }

  const claims = claimsOf(payload);

  if (!claims || !isUnexpired(payload.issuedAt, claims.validForSeconds, now)) {
    return false;
  }

  const projectRef = hostedProjectRefOf(environment.supabaseUrl);
  const projectRefs = Array.isArray(payload.projectRefs) ? payload.projectRefs : [];

  return projectRef !== null && projectRefs.includes(projectRef);
}

/**
 * Checks the statement CODEWRX signs when a player signed in there (codewrx-player-services D21), in this
 * order: signed by codewrx, for the `player_sign_in` service, `issuedAt + validForSeconds` not past, and
 * `projectRef` this backend's own. Whether its nonce was used before is the caller's check.
 *
 * @param environment - The function's settings.
 * @param statement - The statement: `base64url(JSON) + '.' + base64url(signature)`. A secret: never logged.
 * @param now - The time to check against, in epoch milliseconds.
 * @returns The statement, or `null` when any check fails.
 */
export async function readSignInStatement(
  environment: FunctionEnvironment,
  statement: string,
  now: number,
): Promise<SignInStatement | null> {
  const payload = await readSignedPass(environment.passPublicKey, statement);

  if (payload?.service !== PLAYER_SIGN_IN_SERVICE) {
    return null;
  }

  const validForSeconds = statementValidSecondsOf(payload.validForSeconds);

  if (validForSeconds === null || !isUnexpired(payload.issuedAt, validForSeconds, now)) {
    return null;
  }

  const projectRef = hostedProjectRefOf(environment.supabaseUrl);

  return projectRef !== null && payload.projectRef === projectRef ? signInStatementOf(payload) : null;
}

/**
 * How long a sign-in statement says it lasts.
 *
 * @param validForSeconds - The statement's `validForSeconds` claim.
 * @returns The seconds, or `null` unless it is a whole number from 1 to `MAXIMUM_STATEMENT_VALID_SECONDS`.
 */
function statementValidSecondsOf(validForSeconds: unknown): number | null {
  const isValidity =
    typeof validForSeconds === 'number' &&
    Number.isInteger(validForSeconds) &&
    validForSeconds > 0 &&
    validForSeconds <= MAXIMUM_STATEMENT_VALID_SECONDS;

  return isValidity ? validForSeconds : null;
}

/**
 * Reads who a signed statement signs in.
 *
 * @param payload - The statement's claims.
 * @returns The statement, or `null` when `nonce`, `gameId` or `discordId` is not a non-empty string, `username`
 * or `displayName` is not a string, or `avatarUrl` is neither a string nor `null`.
 */
function signInStatementOf(payload: Record<string, unknown>): SignInStatement | null {
  const { gameId, discordId, username, displayName, avatarUrl, nonce } = payload;
  const isNamed = isNonEmptyString(gameId) && isNonEmptyString(discordId) && isNonEmptyString(nonce);
  const isAvatar = avatarUrl === null || typeof avatarUrl === 'string';

  if (!isNamed || typeof username !== 'string' || typeof displayName !== 'string' || !isAvatar) {
    return null;
  }

  return { gameId, discordId, username, displayName, avatarUrl, nonce };
}

/**
 * Whether a claim is a string with something in it.
 *
 * @param value - The claim.
 * @returns `true` for a non-empty string.
 */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Whether a pass issued at `issuedAt` and valid for `validForSeconds` still runs at `now`.
 *
 * @param issuedAt - The pass's `issuedAt` claim: an ISO time, or anything else (refused).
 * @param validForSeconds - How long the pass lasts, in seconds.
 * @param now - The time to check against, in epoch milliseconds.
 * @returns `false` when `issuedAt` is not a time or the pass has run out.
 */
function isUnexpired(issuedAt: unknown, validForSeconds: number, now: number): boolean {
  const issuedAtMilliseconds = typeof issuedAt === 'string' ? Date.parse(issuedAt) : Number.NaN;

  if (Number.isNaN(issuedAtMilliseconds)) {
    return false;
  }

  return issuedAtMilliseconds + validForSeconds * MILLISECONDS_PER_SECOND >= now;
}

/**
 * The project ref of a hosted Supabase address, `abcd` in `https://abcd.supabase.co`. A local address
 * (`http://127.0.0.1:54321`) has none: codewrx only knows hosted backends, so no game server pass can name it.
 *
 * @param supabaseUrl - The project's address (`SUPABASE_URL`).
 * @returns The ref, or `null` when the address is not a hosted Supabase project.
 */
function hostedProjectRefOf(supabaseUrl: string): string | null {
  const hostname = new URL(supabaseUrl).hostname;

  return hostname.endsWith(HOSTED_SUPABASE_DOMAIN) ? projectRefOf(supabaseUrl) : null;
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
