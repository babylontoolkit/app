/**
 * What `/api/game-servers/tokens` accepts and answers (SPEC §4.19).
 *
 * Shared by the route and the Game Servers panel in Settings, so this file holds types and plain limits only:
 * no secrets and no server code.
 */

/** How many tokens one account may hold at once. Revoked tokens do not count. */
export const MAX_ACTIVE_GAME_SERVER_TOKENS = 10;

/** The longest name a token may have, in characters. */
export const MAX_GAME_SERVER_TOKEN_NAME_LENGTH = 60;

/**
 * Whether the account may create tokens and run game servers.
 * `unavailable` means the plan could not be checked just now. It never means "no plan".
 */
export type GameServerAccess = 'allowed' | 'not_subscribed' | 'unavailable';

/** One active token as its owner sees it. Times are ISO 8601 strings. */
export interface GameServerTokenSummary {
  id: string;
  name: string;

  /** The last four characters of the token. */
  lastFour: string;
  createdAt: string;

  /** When a game server last used the token. Missing when none has. */
  lastUsedAt?: string;

  /** The version that game server reported. */
  lastServerVersion?: string;
}

/** Answer of `GET /api/game-servers/tokens`. It is a 200 whatever `access` says. */
export interface GameServerTokenListResponse {
  /** The caller's own active tokens, oldest first. */
  tokens: GameServerTokenSummary[];
  access: GameServerAccess;

  /** The most active tokens an account may hold. */
  limit: number;
}

/** Body of `POST /api/game-servers/tokens` that makes a token. */
export interface CreateGameServerTokenRequest {
  action: 'create';

  /** 1 to {@link MAX_GAME_SERVER_TOKEN_NAME_LENGTH} characters. */
  name: string;
}

/** Answer to a create. */
export interface CreateGameServerTokenResponse {
  /** The full token. This is the only answer that ever contains it. */
  token: string;
  created: GameServerTokenSummary;
}

/** Body of `POST /api/game-servers/tokens` that revokes a token. */
export interface RevokeGameServerTokenRequest {
  action: 'revoke';
  tokenId: string;
}

/** Answer to a revoke. Revoking a token twice is not an error. */
export interface RevokeGameServerTokenResponse {
  ok: true;
}

/** Every refusal. Show `message` to the user as it is. */
export interface GameServerTokenErrorResponse {
  error: true;
  message: string;

  /** Present only when the account has no active plan (status 403). */
  code?: 'subscription_required';
}
