/**
 * The App Builder's own public address (SPEC §2.5).
 *
 * `APP_URL` wins wherever it is set. A production server without it uses `DEFAULT_APP_URL`. Development
 * has no default: there the address is whatever host the request came in on, and sending a developer's
 * checkout or sign-in to the live site would be wrong.
 *
 * The share domain has the same rule, in `share/serve.ts` (`resolveShareDomain`).
 */
import { DEFAULT_APP_URL } from '~/config/brand';
import { env } from '~/lib/.server/env';

/** Hosts that mean "this machine", where a production build is only being tried out. */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether an address is on this machine, where nothing on the internet can call it.
 * @param address - A full address, such as `http://localhost:7773`.
 */
export function isLoopbackUrl(address: string): boolean {
  return LOOPBACK_HOSTNAMES.has(new URL(address).hostname);
}

/** Whether this server runs in production. Anything but exactly `production` is development. */
export function isProductionServer(context?: unknown): boolean {
  return (env(context, 'NODE_ENV') ?? process.env.NODE_ENV) === 'production';
}

/** The configured app address, the production default, or `undefined` in development. Never ends in a slash. */
export function configuredAppUrl(context?: unknown): string | undefined {
  const configured = env(context, 'APP_URL')?.trim().replace(/\/+$/, '');

  if (configured) {
    return configured;
  }

  return isProductionServer(context) ? DEFAULT_APP_URL : undefined;
}

/**
 * The address to build this request's return links from (checkout, sign-in, GitHub).
 *
 * An explicit `APP_URL` always wins. Without one, a request to this machine keeps its own origin even in
 * a production build, so a local `wrangler pages dev` run never sends anyone to the live site.
 */
export function appUrlForRequest(request: Request, context?: unknown): string {
  const requestUrl = new URL(request.url);

  if (!env(context, 'APP_URL')?.trim() && LOOPBACK_HOSTNAMES.has(requestUrl.hostname)) {
    return requestUrl.origin;
  }

  return configuredAppUrl(context) ?? requestUrl.origin;
}
