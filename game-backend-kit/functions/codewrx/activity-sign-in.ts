/**
 * `POST /activity/sign-in` — signs a player in from inside a Discord Activity (D44).
 *
 * The game passes the `code` the Embedded App SDK's `authorize` gave it. The function exchanges it with
 * Discord (client secret from Vault), reads the player's Discord user, finds their account by Discord id —
 * the same account a browser Discord sign-in made — or creates one, and answers a one-time `tokenHash` the
 * Discord Game Client redeems with `verifyOtp({ type: 'magiclink', token_hash })`.
 *
 * The Discord code is the only proof, so nothing here trusts the request beyond it. Refusals:
 * `code_invalid` (Discord refused the code — forged, expired or already used), `discord_busy` (Discord could
 * not answer; try again), `not_set_up` (no Discord application saved), plus `backend_offline` (D58).
 *
 * 🔴 The code, Discord's tokens and the token hash are secrets: never logged.
 */
import { answerOk, HTTP_STATUS, readJsonObject, refuse, statusForDatabaseCode, type RouteAnswer } from './answers';
import { createAccount, createSignInTokenHash, readAccount, type AuthAccount } from './auth-admin';
import type { FunctionEnvironment } from './environment';
import { callRpc } from './postgrest';

/** Discord's API root. */
const DISCORD_API_URL = 'https://discord.com/api';

/** Discord's image server, for avatars. */
const DISCORD_CDN_URL = 'https://cdn.discordapp.com';

/** The domain of the placeholder address an account gets when Discord gives no verified email. */
const PLACEHOLDER_EMAIL_DOMAIN = 'players.codewrx.invalid';

/** The longest Discord code accepted, in characters. */
const MAXIMUM_CODE_LENGTH = 512;

/** A Discord user id: a snowflake, digits only. */
const DISCORD_ID_PATTERN = /^[0-9]{1,25}$/;

/** Why an Activity sign-in was refused by Discord or by the setup. */
export type ActivitySignInRefusal = 'code_invalid' | 'discord_busy' | 'not_set_up';

/** The Discord application settings, as `codewrx_private.discord_sign_in_settings()` answers. */
interface DiscordApplication {
  clientId: string | null;
  clientSecret: string | null;
}

/** The parts of Discord's `/users/@me` the sign-in uses. */
interface DiscordUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  verifiedEmail: string | null;
}

/** What talking to Discord gave: the player, or why not. */
type DiscordLookup = { kind: 'user'; user: DiscordUser } | { kind: 'refused'; reason: ActivitySignInRefusal };

/**
 * Handles `POST /activity/sign-in` with body `{ code }`.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true, tokenHash }`, or a refusal.
 */
export async function signInFromActivity(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);
  const code = body?.code;

  if (typeof code !== 'string' || code.length === 0 || code.length > MAXIMUM_CODE_LENGTH) {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const online = await callRpc<null>(environment, 'codewrx_private', 'require_online', {}, environment.secretKey);

  if (!online.ok) {
    return refuse(statusForDatabaseCode(online.code), online.code);
  }

  const application = await callRpc<DiscordApplication>(
    environment,
    'codewrx_private',
    'discord_sign_in_settings',
    {},
    environment.secretKey,
  );

  if (!application.ok) {
    return refuse(HTTP_STATUS.serverError, 'server_error');
  }

  const lookup = await lookUpDiscordUser(environment, application.data, code);

  if (lookup.kind === 'refused') {
    return refuse(statusForRefusal(lookup.reason), lookup.reason);
  }

  const account = await findOrCreateAccount(environment, lookup.user);
  const tokenHash = account?.email ? await createSignInTokenHash(environment, account.email) : null;

  return tokenHash ? answerOk({ tokenHash }) : refuse(HTTP_STATUS.serverError, 'server_error');
}

/**
 * The HTTP status of a Discord-side refusal: the caller's code is a 400, Discord or setup trouble a 503.
 *
 * @param reason - The refusal.
 * @returns The status.
 */
function statusForRefusal(reason: ActivitySignInRefusal): number {
  return reason === 'code_invalid' ? HTTP_STATUS.badRequest : HTTP_STATUS.serviceUnavailable;
}

/**
 * Exchanges the code with Discord and reads the player's Discord user.
 *
 * @param environment - The function's settings (its `fetchFunction` reaches Discord).
 * @param application - The saved Discord application.
 * @param code - The Activity's code.
 * @returns The Discord user, or the refusal.
 */
async function lookUpDiscordUser(
  environment: FunctionEnvironment,
  application: DiscordApplication,
  code: string,
): Promise<DiscordLookup> {
  if (!application.clientId || !application.clientSecret) {
    return { kind: 'refused', reason: 'not_set_up' };
  }

  const exchange = await exchangeCode(environment, application.clientId, application.clientSecret, code);

  return exchange.kind === 'token' ? readDiscordUser(environment, exchange.accessToken) : exchange;
}

/**
 * `POST /oauth2/token` with the Activity's code.
 *
 * @param environment - The function's settings.
 * @param clientId - The Discord application id.
 * @param clientSecret - Its client secret.
 * @param code - The Activity's code.
 * @returns Discord's access token, or the refusal.
 */
async function exchangeCode(
  environment: FunctionEnvironment,
  clientId: string,
  clientSecret: string,
  code: string,
): Promise<{ kind: 'token'; accessToken: string } | { kind: 'refused'; reason: ActivitySignInRefusal }> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    client_secret: clientSecret,
  });
  let response: Response;

  try {
    response = await environment.fetchFunction(`${DISCORD_API_URL}/oauth2/token`, {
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
 * `code_invalid` otherwise.
 */
function exchangeRefusalOf(status: number, error: unknown): ActivitySignInRefusal {
  if (error === 'invalid_client' || status === HTTP_STATUS.unauthorized) {
    return 'not_set_up';
  }

  if (status === HTTP_STATUS.tooManyRequests || status >= HTTP_STATUS.serverError) {
    return 'discord_busy';
  }

  return 'code_invalid';
}

/**
 * `GET /users/@me` with the player's Discord token.
 *
 * @param environment - The function's settings.
 * @param accessToken - Discord's access token for the player.
 * @returns The Discord user, or the refusal.
 */
async function readDiscordUser(environment: FunctionEnvironment, accessToken: string): Promise<DiscordLookup> {
  let response: Response;

  try {
    response = await environment.fetchFunction(`${DISCORD_API_URL}/users/@me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  } catch {
    return { kind: 'refused', reason: 'discord_busy' };
  }

  if (!response.ok) {
    return { kind: 'refused', reason: response.status === HTTP_STATUS.unauthorized ? 'code_invalid' : 'discord_busy' };
  }

  const user = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  return user && typeof user.id === 'string' && DISCORD_ID_PATTERN.test(user.id)
    ? { kind: 'user', user: discordUserOf(user, user.id) }
    : { kind: 'refused', reason: 'discord_busy' };
}

/**
 * The parts of Discord's user object the sign-in keeps.
 *
 * @param user - Discord's `/users/@me` answer.
 * @param discordId - Its checked id.
 * @returns The Discord user.
 */
function discordUserOf(user: Record<string, unknown>, discordId: string): DiscordUser {
  const username = typeof user.username === 'string' ? user.username : '';
  const globalName = typeof user.global_name === 'string' && user.global_name.length > 0 ? user.global_name : null;
  const avatarHash = typeof user.avatar === 'string' && user.avatar.length > 0 ? user.avatar : null;
  const hasVerifiedEmail = user.verified === true && typeof user.email === 'string' && user.email.length > 0;

  return {
    id: discordId,
    username,
    displayName: globalName ?? (username || 'Player'),
    avatarUrl: avatarHash ? `${DISCORD_CDN_URL}/avatars/${discordId}/${avatarHash}.png` : null,
    verifiedEmail: hasVerifiedEmail ? (user.email as string) : null,
  };
}

/**
 * The player's account: the one that already has this Discord id (a browser sign-in's or an earlier
 * Activity's), else a new confirmed account.
 *
 * @param environment - The function's settings.
 * @param discordUser - The player.
 * @returns The account, or `null` when Auth failed.
 */
async function findOrCreateAccount(
  environment: FunctionEnvironment,
  discordUser: DiscordUser,
): Promise<AuthAccount | null> {
  const existing = await callRpc<string | null>(
    environment,
    'codewrx_private',
    'user_id_for_discord',
    { discord_id: discordUser.id },
    environment.secretKey,
  );

  if (!existing.ok) {
    return null;
  }

  if (existing.data) {
    return readAccount(environment, existing.data);
  }

  return createActivityAccount(environment, discordUser);
}

/**
 * Creates the account of a player first seen in an Activity. Their verified Discord email is used when
 * Discord gives one and no other account holds it; otherwise the placeholder `discord-<id>@…invalid`, so a
 * Discord sign-in can never take over an account it does not already own.
 *
 * @param environment - The function's settings.
 * @param discordUser - The player.
 * @returns The new account, or `null` when Auth failed.
 */
async function createActivityAccount(
  environment: FunctionEnvironment,
  discordUser: DiscordUser,
): Promise<AuthAccount | null> {
  const appMetadata = {
    provider: 'discord',
    discord_id: discordUser.id,
    username: discordUser.username,
    display_name: discordUser.displayName,
    avatar_url: discordUser.avatarUrl,
  };
  const placeholderEmail = `discord-${discordUser.id}@${PLACEHOLDER_EMAIL_DOMAIN}`;
  const emails = discordUser.verifiedEmail ? [discordUser.verifiedEmail, placeholderEmail] : [placeholderEmail];

  for (const email of emails) {
    const result = await createAccount(environment, email, appMetadata);

    if (result.status === 'created') {
      return result.account;
    }

    if (result.status === 'failed') {
      return null;
    }
  }

  return null;
}
