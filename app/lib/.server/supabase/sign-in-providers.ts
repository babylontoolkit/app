/**
 * Which other companies people can sign in with (SPEC §4.5.1).
 *
 * Supabase builds an address for Google and GitHub whether or not they are set up, and answers with raw
 * error text once the browser is there. So we ask first, and say it on our own page.
 */
import { createScopedLogger } from '~/utils/logger';
import { getSupabaseConfig } from './client';

const logger = createScopedLogger('sign-in-providers');

const SIGN_IN_PROVIDERS = ['google', 'github'] as const;

const SETTINGS_TIMEOUT_MS = 5_000;

export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

export function isSignInProvider(value: unknown): value is SignInProvider {
  return SIGN_IN_PROVIDERS.some((provider) => provider === value);
}

/**
 * Whether Supabase says that a provider is turned off.
 *
 * When the settings cannot be read the answer is `false`: a short problem here must not stop a sign-in that
 * would have worked.
 */
export async function isSignInProviderOff(provider: SignInProvider, context?: unknown): Promise<boolean> {
  const config = getSupabaseConfig(context);

  if (!config) {
    return true;
  }

  try {
    const response = await fetch(`${config.url.replace(/\/+$/, '')}/auth/v1/settings`, {
      headers: { apikey: config.anonKey },
      signal: AbortSignal.timeout(SETTINGS_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`status ${response.status}`);
    }

    const settings = (await response.json()) as { external?: Partial<Record<SignInProvider, boolean>> };

    return settings.external?.[provider] === false;
  } catch (error) {
    logger.warn(`Could not read which sign-in providers are on: ${(error as Error).message}`);

    return false;
  }
}
