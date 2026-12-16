/**
 * The settings the `codewrx` function runs with (D34). Read once per request from the function's secrets,
 * so every handler takes them as a plain value and runs the same under Deno and under vitest.
 *
 * 🔴 Every value but the URLs is a secret: none is ever logged or sent back in an answer.
 */

/** What every handler of the function needs. */
export interface FunctionEnvironment {
  /** The project's own address, `https://<ref>.supabase.co` (Supabase sets `SUPABASE_URL` in every function). */
  supabaseUrl: string;

  /** The Supabase secret API key named `codewrx`, made by setup. Acts as `service_role`. */
  secretKey: string;

  /** The key the panel and the cron job send in `x-codewrx-admin-key` (also in Vault as `codewrx:admin_key`). */
  adminKey: string;

  /** The key this backend proves itself with when it asks codewrx for a pass (D36). */
  backendKey: string;

  /** The public half of the pass key: base64 SPKI DER of an RSA key. */
  passPublicKey: string;

  /** The App Builder's origin, e.g. `https://codewrx.ai`. */
  appUrl: string;

  /** How the function reaches the network: `globalThis.fetch`, or a fake in tests. */
  fetchFunction: typeof fetch;
}

/** Each setting of `FunctionEnvironment` and the secret it is read from. */
const SECRET_NAMES = {
  supabaseUrl: 'SUPABASE_URL',
  secretKey: 'CODEWRX_SECRET_KEY',
  adminKey: 'CODEWRX_ADMIN_KEY',
  backendKey: 'CODEWRX_BACKEND_KEY',
  passPublicKey: 'CODEWRX_PASS_PUBLIC_KEY',
  appUrl: 'CODEWRX_APP_URL',
} as const;

/** The settings that are read from a secret (everything but `fetchFunction`). */
type SecretSetting = keyof typeof SECRET_NAMES;

/**
 * Reads the function's settings.
 *
 * @param read - Reads one secret by name, e.g. `(name) => Deno.env.get(name)`.
 * @returns The settings, with `fetchFunction` set to `globalThis.fetch`.
 * @throws Error naming every missing secret (names only — never a value).
 */
export function readEnvironment(read: (name: string) => string | undefined): FunctionEnvironment {
  const settingNames = Object.keys(SECRET_NAMES) as SecretSetting[];
  const values = {} as Record<SecretSetting, string>;
  const missingNames: string[] = [];

  for (const settingName of settingNames) {
    const value = read(SECRET_NAMES[settingName])?.trim();

    if (value) {
      values[settingName] = value;
    } else {
      missingNames.push(SECRET_NAMES[settingName]);
    }
  }

  if (missingNames.length > 0) {
    throw new Error(`The codewrx function is missing these secrets: ${missingNames.join(', ')}`);
  }

  return {
    ...values,
    supabaseUrl: values.supabaseUrl.replace(/\/+$/, ''),
    appUrl: values.appUrl.replace(/\/+$/, ''),
    fetchFunction: globalThis.fetch.bind(globalThis),
  };
}

/**
 * The project ref in a Supabase address: `abcd` in `https://abcd.supabase.co`.
 *
 * @param supabaseUrl - The project's address.
 * @returns The first label of its host name.
 */
export function projectRefOf(supabaseUrl: string): string {
  return new URL(supabaseUrl).hostname.split('.')[0];
}
