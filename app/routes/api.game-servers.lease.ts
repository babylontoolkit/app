/**
 * The license check a game server makes when it starts and every hour after (SPEC §4.19, plan
 * secure-game-server-usage).
 *
 *   POST /api/game-servers/lease  Authorization: Bearer cwgs_…  {nonce, serverVersion} → {lease}
 *
 * Only two answers mean "no", and only they carry a `code`: 401 `token_invalid` and 403
 * `subscription_required`. A running game server stops on either one, so every other failure (a malformed
 * body, a rate limit, Stripe down, no signing key, a database error) is answered without a `code`.
 *
 * The caller is a server with no session and no `Origin` header, so the token is the wall
 * (`requireGameServerToken`) and it is checked before anything else. The route is not wrapped in
 * `withSecurity`, like the bridge routes: its limit is per IP address, and many servers may share one.
 *
 * A token or a lease is never logged.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { NotConfiguredError } from '~/lib/.server/env';
import { issueGameServerLease, parseLeaseRequest, type GameServerRefusalCode } from '~/lib/.server/game-servers/lease';
import {
  checkGameServerAccess,
  SUBSCRIPTION_REQUIRED_MESSAGE,
  SUBSCRIPTION_UNAVAILABLE_MESSAGE,
} from '~/lib/.server/game-servers/subscriber-access';
import {
  GameServerTokenInvalidError,
  getGameServerTokenStore,
  requireGameServerToken,
} from '~/lib/.server/game-servers/token-store';
import { errorResponse } from '~/lib/.server/http';
import { enforceUserRateLimit } from '~/lib/.server/security/user-rate-limit';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('game-servers.lease');

const NO_STORE = { 'Cache-Control': 'no-store' };

/** Per token and hour. High, because one token may run many server processes. */
const LEASE_RATE_LIMIT = { windowMs: 3_600_000, max: 300 };

/** One of the two answers that mean "no". */
function refusal(status: number, code: GameServerRefusalCode, message: string): Response {
  return json({ error: true, code, message }, { status, headers: NO_STORE });
}

/** Any failure that is not a "no". The game server treats it as "unreachable" and tries again. */
function failure(status: number, message: string): Response {
  return json({ error: true, message }, { status, headers: NO_STORE });
}

/** Checks the token and the plan, then answers with a signed lease. */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  try {
    if (request.method !== 'POST') {
      return failure(405, 'Method not allowed.');
    }

    const token = await requireGameServerToken(request, context);

    await enforceUserRateLimit({
      userId: token.id,
      bucket: 'game-server-lease',
      rule: LEASE_RATE_LIMIT,
      subject: 'game server license checks',
    });

    const leaseRequest = parseLeaseRequest(await readJson(request));

    if (!leaseRequest) {
      return failure(400, 'The request needs a nonce (32 random bytes as base64url) and a serverVersion.');
    }

    const access = await checkGameServerAccess(token.userId, context);

    if (access === 'unavailable') {
      return failure(503, SUBSCRIPTION_UNAVAILABLE_MESSAGE);
    }

    if (access === 'not_subscribed') {
      return refusal(403, 'subscription_required', SUBSCRIPTION_REQUIRED_MESSAGE);
    }

    const lease = issueGameServerLease(leaseRequest.nonce, context);

    await recordUse(token.id, leaseRequest.serverVersion, context);

    return json({ lease }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GameServerTokenInvalidError) {
      return refusal(error.statusCode, 'token_invalid', error.message);
    }

    if (error instanceof NotConfiguredError) {
      logger.error(error.message);
      return failure(error.statusCode, error.message);
    }

    const response = errorResponse(error);
    response.headers.set('Cache-Control', 'no-store');

    return response;
  }
}

/** Reads the JSON body, or `null` when it is not JSON. */
async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/** Notes when and by which version the token was used. A failed note must not cost the server its lease. */
async function recordUse(tokenId: string, serverVersion: string, context: unknown): Promise<void> {
  try {
    await getGameServerTokenStore(context).recordTokenUse(tokenId, new Date().toISOString(), serverVersion);
  } catch (error) {
    logger.warn(`Could not record the use of game server token ${tokenId}: ${(error as Error).message}`);
  }
}
