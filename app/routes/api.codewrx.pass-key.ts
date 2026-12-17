/**
 * `GET /api/codewrx/pass-key` — the public half of the key codewrx signs passes with (codewrx-api-key D5).
 *
 *   → 200 { keyId, publicKey }   (`publicKey`: SPKI DER, base64; cacheable for an hour)
 *   → 503 { code: 'not_configured' } when this server has no signing key.
 *
 * A game server or the Unity Pro Tools check a pass from `POST /api/codewrx/key-check` with it. It is public
 * material: nothing in it can make a pass. The private half never leaves `signed-pass.ts`.
 */
import { createPublicKey } from 'node:crypto';
import { json, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { loadPassPrivateKey, passKeyId } from '~/lib/.server/game-backend/signed-pass';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api.codewrx.pass-key');

const HTTP_UNAVAILABLE = 503;

/** The public key changes only when the signing key is replaced, so an hour of caching is safe. */
const CACHE_FOR_AN_HOUR = { 'Cache-Control': 'public, max-age=3600' };

/** GET: the public key and its id. */
export async function loader({ context }: LoaderFunctionArgs): Promise<Response> {
  try {
    const privateKey = loadPassPrivateKey(context);
    const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');

    return json({ keyId: passKeyId(privateKey), publicKey }, { headers: CACHE_FOR_AN_HOUR });
  } catch (error) {
    logger.error(`Could not answer the pass key: ${(error as Error).message}`);
    return json({ code: 'not_configured' }, { status: HTTP_UNAVAILABLE, headers: { 'Cache-Control': 'no-store' } });
  }
}
