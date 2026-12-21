/**
 * The account of a Discord player, shared by every sign-in that proves a Discord identity without Supabase's
 * own Discord provider: the Activity sign-in (`activity-sign-in.ts`, D44) and the CODEWRX sign-in
 * (`codewrx-sign-in.ts`, codewrx-player-services D21).
 *
 * Both find the account by Discord id — the same account a browser Discord sign-in made — or create a
 * confirmed one whose `app_metadata` carries the Discord id, so the access-token hook names the same player
 * (`codewrx_player = 'discord:<id>'`) whichever way they came in.
 */
import { createAccount, readAccount, type AuthAccount } from './auth-admin';
import type { FunctionEnvironment } from './environment';
import { callRpc } from './postgrest';

/** The domain of the placeholder address an account gets when Discord gives no verified email. */
export const PLACEHOLDER_EMAIL_DOMAIN = 'players.codewrx.invalid';

/** The parts of a Discord user a sign-in uses. */
export interface DiscordUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  verifiedEmail: string | null;
}

/**
 * The player's account: the one that already has this Discord id (a browser sign-in's or an earlier
 * Activity's), else a new confirmed account.
 *
 * @param environment - The function's settings.
 * @param discordUser - The player.
 * @returns The account, or `null` when Auth failed.
 */
export async function findOrCreateDiscordAccount(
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

  return createDiscordAccount(environment, discordUser);
}

/**
 * Creates the account of a player first seen outside Supabase's own Discord sign-in. Their verified Discord
 * email is used when Discord gives one and no other account holds it; otherwise the placeholder
 * `discord-<id>@…invalid`, so a Discord sign-in can never take over an account it does not already own.
 *
 * @param environment - The function's settings.
 * @param discordUser - The player.
 * @returns The new account, or `null` when Auth failed.
 */
export async function createDiscordAccount(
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
