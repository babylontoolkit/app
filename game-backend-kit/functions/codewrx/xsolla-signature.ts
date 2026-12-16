/**
 * Xsolla's message signature (*Algorithms*): `Authorization: Signature <hex>`, where the hex is
 * `SHA-1(raw body bytes ‖ UTF-8 bytes of the webhook secret)`. Ported from the game server's
 * `XsollaWebhook.ts` (`xsollaSignatureOf`, `verifySignature`) with WebCrypto in place of `node:crypto`.
 *
 * The signature covers the exact bytes Xsolla sent, so it is checked before the body is parsed or decoded:
 * the same JSON with other whitespace is a different message.
 */

/** The scheme of Xsolla's `Authorization` header. */
export const XSOLLA_SIGNATURE_PREFIX = 'Signature ';

/**
 * Computes Xsolla's signature of a body.
 *
 * @param rawBytes - The exact body bytes.
 * @param secret - The project's webhook secret.
 * @returns The 40-character lowercase hex SHA-1 digest.
 */
export async function xsollaSignatureOf(rawBytes: Uint8Array, secret: string): Promise<string> {
  const secretBytes = new TextEncoder().encode(secret);
  const signedBytes = new Uint8Array(rawBytes.length + secretBytes.length);
  signedBytes.set(rawBytes, 0);
  signedBytes.set(secretBytes, rawBytes.length);

  const digest = await crypto.subtle.digest('SHA-1', signedBytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Checks an `Authorization: Signature <hex>` header against the exact body bytes, in constant time. The scheme
 * and the hex digits may be in any case, and the header may carry surrounding spaces.
 *
 * @param rawBytes - The exact body bytes, before any parsing.
 * @param header - The `Authorization` header, or `null` when there is none.
 * @param secret - The webhook secret; `null` or empty never verifies.
 * @returns `true` only when the header carries the matching signature.
 */
export async function verifyXsollaSignature(
  rawBytes: Uint8Array,
  header: string | null,
  secret: string | null,
): Promise<boolean> {
  if (header === null || !secret) {
    return false;
  }

  const trimmedHeader = header.trim();
  const hasScheme = trimmedHeader.slice(0, XSOLLA_SIGNATURE_PREFIX.length).toLowerCase() === 'signature ';

  if (!hasScheme || trimmedHeader.length <= XSOLLA_SIGNATURE_PREFIX.length) {
    return false;
  }

  const encoder = new TextEncoder();
  const providedBytes = encoder.encode(trimmedHeader.slice(XSOLLA_SIGNATURE_PREFIX.length).trim().toLowerCase());
  const expectedBytes = encoder.encode(await xsollaSignatureOf(rawBytes, secret));

  return bytesEqualInConstantTime(providedBytes, expectedBytes);
}

/**
 * Compares two byte arrays without stopping at the first difference.
 *
 * @param givenBytes - The bytes a caller sent.
 * @param expectedBytes - The bytes they must equal.
 * @returns `true` when both have the same length and bytes.
 */
function bytesEqualInConstantTime(givenBytes: Uint8Array, expectedBytes: Uint8Array): boolean {
  if (givenBytes.length !== expectedBytes.length) {
    return false;
  }

  let difference = 0;

  for (let i = 0; i < givenBytes.length; i++) {
    difference |= givenBytes[i] ^ expectedBytes[i];
  }

  return difference === 0;
}
