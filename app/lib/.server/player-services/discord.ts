/**
 * Asking Discord who a player is, for CODEWRX Player Services (codewrx-player-services D10, D17).
 *
 * A sign-in sends the player to Discord's authorize screen of the CODEWRX application and Discord sends them back
 * with a code. This module builds the address of that screen, exchanges the code and reads the player's Discord
 * user. It mirrors the kit's Activity sign-in (`game-backend-kit/functions/codewrx/activity-sign-in.ts`) with two
 * differences: the token request also sends `redirect_uri`, and no email is asked for or read. The only scope is
 * `identify`.
 *
 * 🔴 The code, the client secret and Discord's access token are secrets: never logged. The access token is used
 * once, to read the player, and never kept.
 */
import type { PlayerServicesConfig } from './config';
import type { DiscordPlayer } from './store';

/** Discord's image server, for avatars. It is never the stand-in: a picture address is shown to the player. */
const DISCORD_CDN_URL = 'https://cdn.discordapp.com';

/** The only thing CODEWRX asks Discord for: who the player is. No email (D10). */
const DISCORD_SCOPE = 'identify';

/** A Discord user id: a snowflake, digits only. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** The name shown for a player whose Discord account has neither a display name nor a username. */
const NAMELESS_PLAYER_NAME = 'Player';

const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;

/** Why Discord could not identify the player. */
export type DiscordRefusal = 'code_invalid' | 'discord_busy' | 'not_set_up';

/** What asking Discord gave: the player, or why not. */
export type DiscordIdentity = { kind: 'player'; player: DiscordPlayer } | { kind: 'refused'; reason: DiscordRefusal };

/** What a code exchange gave: Discord's access token for the player, or why not. */
type CodeExchange = { kind: 'token'; accessToken: string } | { kind: 'refused'; reason: DiscordRefusal };

/**
 * Builds Discord's authorize address for the CODEWRX application (scope `identify`, `prompt=none`).
 *
 * @param config - The Player Services settings.
 * @param state - The sign-in's id. Discord hands it back unchanged, so the return can be matched to its sign-in.
 * @param redirectUri - Where Discord sends the player back to: the sign-in callback of this server.
 * @returns The address to send the player to.
 */
export function discordAuthorizeAddress(config: PlayerServicesConfig, state: string, redirectUri: string): string {
  const query = new URLSearchParams({
    client_id: config.discordClientId,
    response_type: 'code',
    scope: DISCORD_SCOPE,
    prompt: 'none',
    redirect_uri: redirectUri,
    state,
  });

  return `${config.discordUrl}/oauth2/authorize?${query.toString()}`;
}

/**
 * Exchanges a code and reads `/users/@me`. The access token is used once and never kept.
 *
 * @param config - The Player Services settings.
 * @param code - The code Discord sent the player back with.
 * @param redirectUri - The same address the authorize screen was given; Discord refuses the code otherwise.
 * @param fetchFunction - The fetch that reaches Discord; `globalThis.fetch` unless a test hands in a stand-in.
 * @returns The player, or `code_invalid` (Discord refused the code), `discord_busy` (Discord could not answer) or
 *   `not_set_up` (Discord refused the application's id or secret). Never throws.
 */
export async function identifyDiscordPlayer(
  config: PlayerServicesConfig,
  code: string,
  redirectUri: string,
  fetchFunction: typeof fetch = globalThis.fetch,
): Promise<DiscordIdentity> {
  const exchange = await exchangeCode(config, code, redirectUri, fetchFunction);

  return exchange.kind === 'token' ? readDiscordUser(config, exchange.accessToken, fetchFunction) : exchange;
}

/**
 * `POST /oauth2/token` with the code of a sign-in.
 *
 * @param config - The Player Services settings.
 * @param code - The code Discord sent the player back with.
 * @param redirectUri - The address the authorize screen was given.
 * @param fetchFunction - The fetch that reaches Discord.
 * @returns Discord's access token, or the refusal.
 */
async function exchangeCode(
  config: PlayerServicesConfig,
  code: string,
  redirectUri: string,
  fetchFunction: typeof fetch,
): Promise<CodeExchange> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: config.discordClientId,
    client_secret: config.discordClientSecret,
  });
  let response: Response;

  try {
    response = await fetchFunction(`${config.discordUrl}/api/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  } catch {
    return { kind: 'refused', reason: 'discord_busy' };
  }

  const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (response.ok && typeof answer?.access_token === 'string') {
    return { kind: 'token', accessToken: answer.access_token };
  }

  return { kind: 'refused', reason: exchangeRefusalOf(response.status, answer?.error) };
}

/**
 * Why Discord refused a code exchange.
 *
 * @param status - Discord's HTTP status.
 * @param error - Discord's OAuth `error` field.
 * @returns `not_set_up` for a wrong client id or secret, `discord_busy` for a rate limit or a Discord fault,
 *   `code_invalid` otherwise.
 */
function exchangeRefusalOf(status: number, error: unknown): DiscordRefusal {
  if (error === 'invalid_client' || status === HTTP_UNAUTHORIZED) {
    return 'not_set_up';
  }

  if (status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR) {
    return 'discord_busy';
  }

  return 'code_invalid';
}

/**
 * `GET /users/@me` with the player's Discord token.
 *
 * @param config - The Player Services settings.
 * @param accessToken - Discord's access token for the player.
 * @param fetchFunction - The fetch that reaches Discord.
 * @returns The player, or the refusal.
 */
async function readDiscordUser(
  config: PlayerServicesConfig,
  accessToken: string,
  fetchFunction: typeof fetch,
): Promise<DiscordIdentity> {
  let response: Response;

  try {
    response = await fetchFunction(`${config.discordUrl}/api/users/@me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  } catch {
    return { kind: 'refused', reason: 'discord_busy' };
  }

  if (!response.ok) {
    return { kind: 'refused', reason: response.status === HTTP_UNAUTHORIZED ? 'code_invalid' : 'discord_busy' };
  }

  const user = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  return user && typeof user.id === 'string' && DISCORD_ID_PATTERN.test(user.id)
    ? { kind: 'player', player: discordPlayerOf(user, user.id) }
    : { kind: 'refused', reason: 'discord_busy' };
}

/**
 * The parts of Discord's user object a sign-in keeps: the id, the two names and the picture. Never the email.
 *
 * @param user - Discord's `/users/@me` answer.
 * @param discordId - Its checked id.
 * @returns The player.
 */
function discordPlayerOf(user: Record<string, unknown>, discordId: string): DiscordPlayer {
  const username = typeof user.username === 'string' ? user.username : '';
  const globalName = typeof user.global_name === 'string' && user.global_name.length > 0 ? user.global_name : null;
  const avatarHash = typeof user.avatar === 'string' && user.avatar.length > 0 ? user.avatar : null;

  return {
    discordId,
    username,
    displayName: globalName ?? (username || NAMELESS_PLAYER_NAME),
    avatarUrl: avatarHash ? `${DISCORD_CDN_URL}/avatars/${discordId}/${avatarHash}.png` : null,
  };
}
