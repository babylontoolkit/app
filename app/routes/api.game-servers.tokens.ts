/**
 * The signed-in user's own game server tokens (SPEC §4.19, plan secure-game-server-usage).
 *
 *   GET  /api/game-servers/tokens                              → GameServerTokenListResponse
 *   POST /api/game-servers/tokens {action:'create', name}      → CreateGameServerTokenResponse
 *   POST /api/game-servers/tokens {action:'revoke', tokenId}   → RevokeGameServerTokenResponse
 *
 * Creating needs a verified account with an active plan. Listing and revoking need only a signed-in user, so
 * someone whose plan ended, or who asks while Stripe is down, can still see and remove their tokens.
 *
 * The full token is in the answer to the create and nowhere else. A token that is not the caller's is a 404,
 * never a 403 (a 403 confirms the id exists).
 */
import { json, type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  checkGameServerAccess,
  SUBSCRIPTION_REQUIRED_MESSAGE,
  SUBSCRIPTION_UNAVAILABLE_MESSAGE,
} from '~/lib/.server/game-servers/subscriber-access';
import {
  createGameServerToken,
  GameServerTokenLimitError,
  getGameServerTokenStore,
  normalizeGameServerTokenName,
  type GameServerTokenRow,
} from '~/lib/.server/game-servers/token-store';
import { errorResponse } from '~/lib/.server/http';
import { NotFoundError } from '~/lib/.server/projects/ownership';
import { enforceUserRateLimit } from '~/lib/.server/security/user-rate-limit';
import { requireUser, requireVerifiedUser } from '~/lib/.server/supabase/auth';
import {
  MAX_ACTIVE_GAME_SERVER_TOKENS,
  MAX_GAME_SERVER_TOKEN_NAME_LENGTH,
  type CreateGameServerTokenResponse,
  type GameServerTokenErrorResponse,
  type GameServerTokenListResponse,
  type GameServerTokenSummary,
  type RevokeGameServerTokenResponse,
} from '~/types/game-server-tokens';

/** Each create asks Stripe, so one account may try 30 times an hour. */
const CREATE_RATE_LIMIT = { windowMs: 3_600_000, max: 30 };

type TokenRouteAnswer =
  | GameServerTokenListResponse
  | CreateGameServerTokenResponse
  | RevokeGameServerTokenResponse
  | GameServerTokenErrorResponse;

/** Answers with JSON that no browser or proxy may keep. */
function answer(body: TokenRouteAnswer, status = 200): Response {
  return json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Turns a thrown error into its answer, also never cached. */
function refuse(error: unknown): Response {
  if (error instanceof GameServerTokenLimitError) {
    return answer({ error: true, message: error.message }, error.statusCode);
  }

  const response = errorResponse(error);
  response.headers.set('Cache-Control', 'no-store');

  return response;
}

/** Picks the fields the owner may see. The token hash stays on the server. */
function summarize(row: GameServerTokenRow): GameServerTokenSummary {
  return {
    id: row.id,
    name: row.name,
    lastFour: row.lastFour,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    lastServerVersion: row.lastServerVersion,
  };
}

/** Lists the caller's active tokens and says whether they may create one. */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
  try {
    const user = await requireUser(request, context);
    const [rows, access] = await Promise.all([
      getGameServerTokenStore(context).listTokens(user.id),
      checkGameServerAccess(user.id, context),
    ]);
    const tokens = rows.filter((row) => !row.revokedAt).map(summarize);

    return answer({ tokens, access, limit: MAX_ACTIVE_GAME_SERVER_TOKENS });
  } catch (error) {
    return refuse(error);
  }
}

/** Creates or revokes a token. */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
  try {
    if (request.method !== 'POST') {
      return answer({ error: true, message: 'Method not allowed.' }, 405);
    }

    const user = await requireUser(request, context);
    const body = await readBody(request);

    if (body.action === 'create') {
      await requireVerifiedUser(request, context);
      return await createToken(user.id, body.name, context);
    }

    if (body.action === 'revoke') {
      return await revokeToken(user.id, body.tokenId, context);
    }

    return answer({ error: true, message: 'Unknown action.' }, 400);
  } catch (error) {
    return refuse(error);
  }
}

/** Reads the JSON body. Anything that is not a JSON object reads as an empty one. */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Creates a token for a verified user with an active plan. */
async function createToken(userId: string, requestedName: unknown, context: unknown): Promise<Response> {
  const name = normalizeGameServerTokenName(requestedName);

  if (!name) {
    const message = `Give the token a name of 1 to ${MAX_GAME_SERVER_TOKEN_NAME_LENGTH} characters.`;
    return answer({ error: true, message }, 400);
  }

  await enforceUserRateLimit({
    userId,
    bucket: 'game-server-token-create',
    rule: CREATE_RATE_LIMIT,
    subject: 'game server tokens',
  });

  const access = await checkGameServerAccess(userId, context);

  if (access === 'unavailable') {
    return answer({ error: true, message: SUBSCRIPTION_UNAVAILABLE_MESSAGE }, 503);
  }

  if (access === 'not_subscribed') {
    return answer({ error: true, code: 'subscription_required', message: SUBSCRIPTION_REQUIRED_MESSAGE }, 403);
  }

  const { token, row } = await createGameServerToken({ userId, name, context });

  return answer({ token, created: summarize(row) });
}

/** Revokes one of the user's own tokens. */
async function revokeToken(userId: string, tokenId: unknown, context: unknown): Promise<Response> {
  const store = getGameServerTokenStore(context);
  const row = typeof tokenId === 'string' ? await store.getToken(tokenId) : null;

  if (!row || row.userId !== userId) {
    throw new NotFoundError('That game server token does not exist.');
  }

  await store.revokeToken(row.id, new Date().toISOString());

  return answer({ ok: true });
}
