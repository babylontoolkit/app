/**
 * Unity Bridge device authentication (SPEC §4.17, D7, D8).
 *
 * A paired Desktop Agent presents `Authorization: Bearer btkb_…` — never a query string (a credential in
 * a URL lands in access and proxy logs). The server stores only the SHA-256 hex of the token, so a
 * lookup hashes what was presented and finds the device by that hash. An unknown device, a revoked
 * device, or a missing header are the SAME refusal: a 401 telling the user to pair again.
 *
 * Nothing in this module may log a token, a secret, or a hash of either.
 */
import { createHash, randomBytes } from 'node:crypto';
import { env } from '~/lib/.server/env';
import { configuredAppUrl } from '~/lib/.server/platform-urls';
import { UnauthorizedError } from '~/lib/.server/supabase/auth';
import { getBridgeStore, type BridgeDeviceRow } from './store';

/** A refusal the caller can act on. `name` is load-bearing: http.ts SAFE_ERRORS matches on it. */
export class BridgeRefusedError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = 'BridgeRefusedError';
    this.statusCode = statusCode;
  }
}

/** sha256 hex. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function mintDeviceToken(): string {
  return 'btkb_' + randomBytes(32).toString('base64url');
}

export function mintId(prefix: 'dev' | 'pair' | 'brg'): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex').slice(0, 6)}`;
}

export interface BridgeDeviceAuth {
  device: BridgeDeviceRow;
}

const NOT_PAIRED =
  'This computer is not paired with this Game Builder. Copy the install command from the Desktop Client Bridge dialog again.';

function presentedToken(request: Request): string | null {
  const authorization = request.headers.get('authorization');

  if (!authorization) {
    return null;
  }

  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());

  return match ? match[1].trim() || null : null;
}

/** Bearer → hash → device; revoked or unknown → UnauthorizedError. */
export async function requireBridgeDevice(request: Request, context: unknown): Promise<BridgeDeviceAuth> {
  const token = presentedToken(request);

  if (!token) {
    throw new UnauthorizedError(NOT_PAIRED);
  }

  const device = await getBridgeStore(context).getDeviceByTokenHash(hashSecret(token));

  if (!device || device.revokedAt) {
    throw new UnauthorizedError(NOT_PAIRED);
  }

  return { device };
}

/**
 * The flags that turn the Desktop Client Bridge off: the engine-neutral `DESKTOP_CLIENT_BRIDGE_ENABLED` and
 * the original `UNITY_BRIDGE_ENABLED`, which existing deployments still set (D43, D-P10).
 */
const BRIDGE_ENABLED_FLAGS = ['DESKTOP_CLIENT_BRIDGE_ENABLED', 'UNITY_BRIDGE_ENABLED'] as const;

/**
 * Whether the Desktop Client Bridge is on for this server. It is on unless either flag in
 * {@link BRIDGE_ENABLED_FLAGS} is exactly `"false"` (D43, D-P10).
 * @param context - The Remix load context the env is read from.
 * @returns False when either flag is `"false"`, true otherwise (unset flags enable).
 */
export function isBridgeEnabled(context: unknown): boolean {
  return BRIDGE_ENABLED_FLAGS.every((flagName) => env(context, flagName) !== 'false');
}

/**
 * The production Game Builder origin — the origin of `APP_URL` (the production default when
 * unset there), or null in development without one, or when it is not an http(s) URL (D55). The helper defaults to production, so the dialog's install command names a `--server` only
 * when the page is not on this origin.
 */
export function bridgeProductionOrigin(context: unknown): string | null {
  const appUrl = configuredAppUrl(context);

  if (!appUrl) {
    return null;
  }

  try {
    const url = new URL(appUrl);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** The disabled answer every bridge route gives (except the project GET, which reports `enabled:false`). */
export const BRIDGE_DISABLED_BODY = {
  error: true,
  message: 'The Desktop Client Bridge is not enabled on this server.',
} as const;
