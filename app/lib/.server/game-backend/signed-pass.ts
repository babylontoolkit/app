/**
 * Signing of Game Backend passes (SPEC §4.19, §5): a short-lived permit a developer's backend keeps to run.
 *
 * The format is the one `bridge/grant.ts` uses: `base64url(JSON payload) + '.' + base64url(RSA-SHA256
 * PKCS#1 v1.5 signature over the ASCII bytes of the first segment)`. The backend holds only the public key, so
 * nobody else can produce a pass. This module signs. What a pass says, how long it lasts and who may have one
 * is decided by its caller.
 *
 * 🔴 The private key and every pass are secrets: nothing in this module logs either, and
 * `GAME_BACKEND_PASS_PRIVATE_KEY` is server-only (never `VITE_`-prefixed). It is separate from the Desktop
 * Client Bridge key.
 */
import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import { env, NotConfiguredError } from '~/lib/.server/env';

/** Who signs a pass. A backend refuses any other value. */
export const PASS_ISSUER = 'codewrx-app-builder';

/** Length of a key id, in base64url characters. */
const KEY_ID_LENGTH = 16;

/**
 * Reads `GAME_BACKEND_PASS_PRIVATE_KEY` (base64 PKCS#8 DER).
 *
 * @param context - The Remix load context.
 * @throws NotConfiguredError when it is missing or not an RSA key. The parse error is left out on purpose,
 * because it could repeat key text.
 */
export function loadPassPrivateKey(context: unknown): KeyObject {
  const encodedKey = env(context, 'GAME_BACKEND_PASS_PRIVATE_KEY')?.trim();
  const privateKey = encodedKey ? parsePrivateKey(encodedKey) : null;

  if (privateKey?.asymmetricKeyType !== 'rsa') {
    throw new NotConfiguredError(
      'Game Backend passes',
      'Set GAME_BACKEND_PASS_PRIVATE_KEY. Create it with: node scripts/game-backend-pass-key.mjs generate',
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
 * `scripts/game-backend-pass-key.mjs` computes it the same way.
 *
 * @param key - Either half of the pair.
 */
export function passKeyId(key: KeyObject): string {
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  const publicKeyBytes = publicKey.export({ type: 'spki', format: 'der' });

  return createHash('sha256').update(publicKeyBytes).digest('base64url').slice(0, KEY_ID_LENGTH);
}

/**
 * Signs a pass. The caller has already checked who asks and their plan.
 *
 * @param claims - What the pass says. `issuer` and `keyId` are added here and cannot be overridden.
 * @param context - The Remix load context.
 * @returns The pass in its wire format. Never log it.
 * @throws NotConfiguredError when the signing key is missing or not usable.
 */
export function signPass(claims: Record<string, unknown>, context: unknown): string {
  const privateKey = loadPassPrivateKey(context);
  const payload = { ...claims, issuer: PASS_ISSUER, keyId: passKeyId(privateKey) };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = sign('sha256', Buffer.from(encodedPayload, 'ascii'), privateKey);

  return `${encodedPayload}.${signature.toString('base64url')}`;
}
