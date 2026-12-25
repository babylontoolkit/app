/**
 * The settings CODEWRX Player Services run with (one-platform-database D1, D5).
 *
 * Player Services keep sign-in and simple scores in Platform Services, the one CODEWRX-owned Supabase project that
 * also holds the developers' accounts, in two schemas of their own. "The store" means those two schemas. It is never a
 * developer's Game Backend. The address and the key are the platform's own `SUPABASE_URL` and
 * `SUPABASE_SERVICE_ROLE_KEY`, read here one by one and not through `getSupabaseConfig`: without `SUPABASE_ANON_KEY`
 * the app stays in local single-user mode while Player Services work.
 *
 * This module is the only place that reads the `PLAYER_SERVICES_*` settings. A missing setting is the "not configured"
 * state, never an error.
 */
import { env } from '~/lib/.server/env';

/** Discord's own origin, used unless `PLAYER_SERVICES_DISCORD_URL` names a stand-in. */
const DEFAULT_DISCORD_URL = 'https://discord.com';

/** The settings CODEWRX Player Services run with. Every value but the URLs is a secret: never logged or answered. */
export interface PlayerServicesConfig {
  /** The address of the Platform Services project, without a trailing slash. */
  storeUrl: string;

  /** Its service-role key. */
  storeSecretKey: string;

  /** The CODEWRX Discord application's client id. */
  discordClientId: string;

  /** Its client secret. */
  discordClientSecret: string;

  /** Discord's origin, `https://discord.com` unless a stand-in is configured. */
  discordUrl: string;
}

/**
 * Removes the slashes an address ends with, so a path can be appended with one.
 * @param address - The address as configured.
 * @returns The address without a trailing slash.
 */
function withoutTrailingSlash(address: string): string {
  return address.trim().replace(/\/+$/, '');
}

/**
 * Reads the settings.
 * @param context - The Remix load context (Cloudflare hands the environment through it; Node reads `process.env`).
 * @returns The settings, or `null` when any of the four required values is missing.
 */
export function readPlayerServicesConfig(context: unknown): PlayerServicesConfig | null {
  const storeUrl = env(context, 'SUPABASE_URL');
  const storeSecretKey = env(context, 'SUPABASE_SERVICE_ROLE_KEY');
  const discordClientId = env(context, 'PLAYER_SERVICES_DISCORD_CLIENT_ID');
  const discordClientSecret = env(context, 'PLAYER_SERVICES_DISCORD_CLIENT_SECRET');

  if (!storeUrl || !storeSecretKey || !discordClientId || !discordClientSecret) {
    return null;
  }

  return {
    storeUrl: withoutTrailingSlash(storeUrl),
    storeSecretKey,
    discordClientId,
    discordClientSecret,
    discordUrl: withoutTrailingSlash(env(context, 'PLAYER_SERVICES_DISCORD_URL') ?? DEFAULT_DISCORD_URL),
  };
}
