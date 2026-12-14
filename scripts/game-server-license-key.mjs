#!/usr/bin/env node
/**
 * The key pair behind game server leases (SPEC §4.19, §5).
 *
 *   node scripts/game-server-license-key.mjs generate
 *     → prints the private half (`GAME_SERVER_LICENSE_PRIVATE_KEY=…`, base64 PKCS#8 DER) for the App Builder's
 *       secrets, and the public half with its key id to paste into the game server package.
 *
 * The private key is a SECRET: it goes into SSM (or `.env.local` for local work), never into a commit, a log
 * or a response. The public half is public material: the game server uses it to check a lease, and nothing in
 * it can make one. This script only prints. It never writes a file.
 *
 * Node built-ins only. The functions are exported so a spec can prove both projects compute the same key id.
 */
import { createHash, generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** RSA key size in bits. */
const KEY_SIZE_BITS = 2048;

/** Length of a key id, in base64url characters. Must match `leaseKeyId` in `app/lib/.server/game-servers/lease.ts`. */
const KEY_ID_LENGTH = 16;

/**
 * The id a lease names its key by: the first 16 characters of the base64url SHA-256 of the public key's
 * SPKI DER bytes.
 * @param {Buffer} publicKeyBytes - The public key as SPKI DER.
 * @returns {string} The key id.
 */
export function licenseKeyId(publicKeyBytes) {
  return createHash('sha256').update(publicKeyBytes).digest('base64url').slice(0, KEY_ID_LENGTH);
}

/**
 * Makes a new RSA key pair.
 * @returns {{ privateKey: string, publicKey: string, keyId: string }} Both halves as base64 DER (PKCS#8 and
 * SPKI), and the key id.
 */
export function generateLicenseKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: KEY_SIZE_BITS });
  const publicKeyBytes = publicKey.export({ type: 'spki', format: 'der' });

  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    publicKey: publicKeyBytes.toString('base64'),
    keyId: licenseKeyId(publicKeyBytes),
  };
}

/** Runs the command named on the command line. */
function main() {
  if (process.argv[2] !== 'generate') {
    throw new Error('Usage: node scripts/game-server-license-key.mjs generate');
  }

  const { privateKey, publicKey, keyId } = generateLicenseKeys();

  console.log("# PRIVATE half. Put it in the App Builder's secrets (SSM). Never commit it or send it to anyone.");
  console.log(`GAME_SERVER_LICENSE_PRIVATE_KEY=${privateKey}`);
  console.log('');
  console.log(`// PUBLIC half (key id ${keyId}). Paste the next line into LICENSE_PUBLIC_KEYS in`);
  console.log('// SVR/src/licensing/LicenseAuthority.ts of the game server.');
  console.log(`"${publicKey}",`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    console.error(`game-server-license-key: ${error.message}`);
    process.exit(1);
  }
}
