/**
 * Game server leases (SPEC §4.19, §5): a signed permit that lets a game server accept players for 72 hours.
 *
 * The format is the one `bridge/grant.ts` uses: `base64url(JSON payload) + '.' + base64url(RSA-SHA256
 * PKCS#1 v1.5 signature over the ASCII bytes of the first segment)`. The game server package holds the public
 * key, so a fake App Builder cannot produce a lease, and the repeated nonce stops an old one being reused.
 *
 * 🔴 The private key and every lease are secrets: nothing in this module logs either, and
 * `GAME_SERVER_LICENSE_PRIVATE_KEY` is server-only (never `VITE_`-prefixed). It is separate from the Desktop
 * Client Bridge key.
 */
import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import { env, NotConfiguredError } from '~/lib/.server/env';

/** Who signs a lease. The game server refuses any other value. */
export const LEASE_ISSUER = 'codewrx-app-builder';

/** What a lease is for. A wire value: it stays as it is even though the package was renamed. */
export const LEASE_PURPOSE = 'web-game-server';

/** How long a lease is valid, in seconds (72 hours), counted from when the game server receives it. */
export const LEASE_VALID_FOR_SECONDS = 259_200;

/** Length of a key id, in base64url characters. */
const KEY_ID_LENGTH = 16;

/**
 * 32 bytes as unpadded base64url. The last character carries only four bits, so just 16 values can end it.
 */
const NONCE_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/** A package version such as `2.0.0` or `2.1.0-beta.3`. It is stored and shown, so nothing else is accepted. */
const SERVER_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

/** Body of `POST /api/game-servers/lease`. The token travels only in the `Authorization` header. */
export interface GameServerLeaseRequest {
  /** 32 random bytes as base64url, new for every request. The lease repeats it. */
  nonce: string;

  /** Version of the game server package. */
  serverVersion: string;
}

/** What the App Builder signs. */
export interface GameServerLeasePayload {
  version: 1;
  issuer: typeof LEASE_ISSUER;
  purpose: typeof LEASE_PURPOSE;

  /** Which public key verifies this lease: see {@link leaseKeyId}. */
  keyId: string;
  nonce: string;

  /** Counted from when the server receives the lease, so a wrong clock does no harm. */
  validForSeconds: number;
}

/** The only answers that mean "no". A game server reads anything else as "unreachable". */
export type GameServerRefusalCode = 'token_invalid' | 'subscription_required';

/**
 * Checks the body of a lease request.
 *
 * @param body - The parsed JSON, or anything else a caller sent.
 * @returns The request, or `null` when a field is missing or has the wrong shape.
 */
export function parseLeaseRequest(body: unknown): GameServerLeaseRequest | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }

  const { nonce, serverVersion } = body as Record<string, unknown>;

  if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) {
    return null;
  }

  if (typeof serverVersion !== 'string' || !SERVER_VERSION_PATTERN.test(serverVersion)) {
    return null;
  }

  return { nonce, serverVersion };
}

/**
 * Reads `GAME_SERVER_LICENSE_PRIVATE_KEY` (base64 PKCS#8 DER).
 *
 * @param context - The Remix load context.
 * @throws NotConfiguredError when it is missing or not an RSA key. The parse error is left out on purpose,
 * because it could repeat key text.
 */
export function loadLeasePrivateKey(context: unknown): KeyObject {
  const encodedKey = env(context, 'GAME_SERVER_LICENSE_PRIVATE_KEY')?.trim();
  const privateKey = encodedKey ? parsePrivateKey(encodedKey) : null;

  if (privateKey?.asymmetricKeyType !== 'rsa') {
    throw new NotConfiguredError(
      'Game server licensing',
      'Set GAME_SERVER_LICENSE_PRIVATE_KEY. Create it with: node scripts/game-server-license-key.mjs generate',
    );
  }

  return privateKey;
}

/** Decodes a base64 PKCS#8 DER key, or returns `null` when it is not one. */
function parsePrivateKey(encodedKey: string): KeyObject | null {
  try {
    return createPrivateKey({ key: Buffer.from(encodedKey, 'base64'), format: 'der', type: 'pkcs8' });
  } catch {
    return null;
  }
}

/**
 * The id of a key pair: the first 16 characters of the base64url SHA-256 of the public key's SPKI DER bytes.
 * `scripts/game-server-license-key.mjs` and the game server compute it the same way.
 *
 * @param key - Either half of the pair.
 */
export function leaseKeyId(key: KeyObject): string {
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  const publicKeyBytes = publicKey.export({ type: 'spki', format: 'der' });

  return createHash('sha256').update(publicKeyBytes).digest('base64url').slice(0, KEY_ID_LENGTH);
}

/**
 * Signs a lease that answers one request.
 *
 * The caller has already checked the token and the subscription.
 *
 * @param nonce - The nonce of the request, repeated in the lease.
 * @param context - The Remix load context.
 * @returns The lease in its wire format. Never log it.
 * @throws NotConfiguredError when the signing key is missing or not usable.
 */
export function issueGameServerLease(nonce: string, context: unknown): string {
  const privateKey = loadLeasePrivateKey(context);
  const payload: GameServerLeasePayload = {
    version: 1,
    issuer: LEASE_ISSUER,
    purpose: LEASE_PURPOSE,
    keyId: leaseKeyId(privateKey),
    nonce,
    validForSeconds: LEASE_VALID_FOR_SECONDS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = sign('sha256', Buffer.from(encodedPayload, 'ascii'), privateKey);

  return `${encodedPayload}.${signature.toString('base64url')}`;
}
