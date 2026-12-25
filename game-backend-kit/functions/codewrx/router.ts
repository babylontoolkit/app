/**
 * The `codewrx` function's routes (*Function routes*). Supabase calls the function at
 * `/functions/v1/codewrx/<route>`; the router matches the part after `/codewrx`.
 *
 * `verify_jwt` is off, so every route checks its own caller: admin routes compare `x-codewrx-admin-key`
 * here, player routes check the player's token in their handler, `/scores/relay` checks the game server's pass
 * in its handler, `/xsolla/:gameId` checks Xsolla's signature in its handler, `/activity/sign-in` trusts
 * only the Discord code, and `/sign-in/codewrx` trusts only a statement CODEWRX signed. Browser-facing routes
 * (`/activity/*`, `/sign-in/*`, `/account/*`, `/shop/*`) allow any origin; the others send no CORS headers.
 *
 * A later kit task adds its routes to `ROUTES`. A path segment written `:name` matches any one segment and is
 * handed to the handler as `parameters.name`. A route marked `requiresOnline` changes something, so it is refused
 * with `backend_offline` while the backend is offline (D58); reads, exports and the shop's product listing are not.
 */
import { signInFromActivity } from './activity-sign-in';
import { deleteOwnAccount } from './account';
import { importGameData } from './admin-import';
import {
  grantByHand,
  listOrders,
  resolveUnmatchedOrder,
  revokeGrant,
  saveXsollaKeys,
  setLivePayments,
} from './admin-orders';
import { reconcileProducts, refusalWhenOffline, saveProduct } from './admin-products';
import {
  answerOk,
  HTTP_STATUS,
  keysMatch,
  readJsonObject,
  refuse,
  statusForDatabaseCode,
  type RouteAnswer,
} from './answers';
import { signInFromCodewrx } from './codewrx-sign-in';
import type { FunctionEnvironment } from './environment';
import { refreshPass } from './pass';
import { callRpc } from './postgrest';
import { relayScore } from './scores';
import { startCheckout } from './shop';
import { receiveXsollaMessage } from './xsolla-messages';

/** Who may call a route. */
type RouteCaller = 'admin' | 'anyone';

/** The values of a route's `:name` path segments, by name. */
type RouteParameters = Record<string, string>;

/** One route of the function. */
export interface RouteDefinition {
  /** The path after `/codewrx`, e.g. `/pass/refresh` or `/xsolla/:gameId`. */
  path: string;

  /** `admin` routes need the admin key; `anyone` routes check their caller themselves. */
  caller: RouteCaller;

  /** `true` for a change that needs the backend online (checked after the caller, before the handler). */
  requiresOnline?: boolean;

  /** Answers the request. */
  handle: (request: Request, environment: FunctionEnvironment, parameters: RouteParameters) => Promise<RouteAnswer>;
}

/** A route that matched a path, with its path parameters. */
interface MatchedRoute {
  route: RouteDefinition;
  parameters: RouteParameters;
}

/** The function's name, the first part of every path Supabase hands it. */
const FUNCTION_PATH_PREFIX = '/codewrx';

/** The header the panel and the cron job send the admin key in. */
const ADMIN_KEY_HEADER = 'x-codewrx-admin-key';

/** Paths a browser calls, which therefore answer CORS. */
const BROWSER_PATH_PREFIXES = ['/activity/', '/sign-in/', '/account/', '/shop/'];

/** The CORS headers of a browser-facing route. */
const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
};

/** Every route of the function. Each is `POST`. */
export const ROUTES: readonly RouteDefinition[] = [
  { path: '/pass/refresh', caller: 'admin', handle: handlePassRefresh },
  { path: '/activity/sign-in', caller: 'anyone', handle: signInFromActivity },
  { path: '/sign-in/codewrx', caller: 'anyone', handle: signInFromCodewrx },
  { path: '/account/delete', caller: 'anyone', handle: deleteOwnAccount },
  { path: '/scores/relay', caller: 'anyone', handle: relayScore },
  { path: '/admin/discord-secret', caller: 'admin', handle: saveDiscordSecret },
  { path: '/shop/checkout', caller: 'anyone', handle: startCheckout },
  { path: '/xsolla/:gameId', caller: 'anyone', handle: receiveXsollaMessage },
  { path: '/admin/xsolla-keys', caller: 'admin', requiresOnline: true, handle: saveXsollaKeys },
  { path: '/admin/products/save', caller: 'admin', requiresOnline: true, handle: saveProduct },
  { path: '/admin/products/reconcile', caller: 'admin', handle: reconcileProducts },
  { path: '/admin/orders', caller: 'admin', handle: listOrders },
  { path: '/admin/grant', caller: 'admin', requiresOnline: true, handle: grantByHand },
  { path: '/admin/revoke', caller: 'admin', requiresOnline: true, handle: revokeGrant },
  { path: '/admin/unmatched/resolve', caller: 'admin', requiresOnline: true, handle: resolveUnmatchedOrder },
  { path: '/admin/live-payments', caller: 'admin', requiresOnline: true, handle: setLivePayments },
  { path: '/admin/import', caller: 'admin', requiresOnline: true, handle: importGameData },
];

/**
 * Answers one request to the function.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @param routes - The route table. Default: `ROUTES`. A test hands in an older kit's table.
 * @returns The JSON answer. Never throws: an unexpected failure is a 500 `server_error`, with nothing logged.
 */
export async function handleRequest(
  request: Request,
  environment: FunctionEnvironment,
  routes: readonly RouteDefinition[] = ROUTES,
): Promise<Response> {
  const path = routePathOf(new URL(request.url).pathname);
  const allowsBrowsers = BROWSER_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));

  if (request.method === 'OPTIONS') {
    return allowsBrowsers
      ? new Response(null, { status: HTTP_STATUS.noContent, headers: CORS_HEADERS })
      : new Response(null, { status: HTTP_STATUS.notFound });
  }

  const answer = await answerRoute(request, environment, path, routes).catch(() =>
    refuse(HTTP_STATUS.serverError, 'server_error'),
  );
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(allowsBrowsers ? CORS_HEADERS : {}),
  };

  return new Response(JSON.stringify(answer.body), { status: answer.status, headers });
}

/**
 * The route part of a request path: what follows `/codewrx`.
 *
 * @param pathname - The request's path, e.g. `/codewrx/pass/refresh` or `/functions/v1/codewrx/pass/refresh`.
 * @returns The route path, e.g. `/pass/refresh`.
 */
function routePathOf(pathname: string): string {
  const prefixAt = pathname.indexOf(FUNCTION_PATH_PREFIX);
  const routePath = prefixAt === -1 ? pathname : pathname.slice(prefixAt + FUNCTION_PATH_PREFIX.length);

  return routePath.replace(/\/+$/, '') || '/';
}

/**
 * Finds the route, checks its caller, and runs it.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @param path - The route path.
 * @param routes - The route table.
 * @returns The route's answer, `not_found`, `not_allowed`, or `backend_offline` for a change while offline.
 */
async function answerRoute(
  request: Request,
  environment: FunctionEnvironment,
  path: string,
  routes: readonly RouteDefinition[],
): Promise<RouteAnswer> {
  const matched = matchRoute(path, routes);

  if (!matched || request.method !== 'POST') {
    return refuse(HTTP_STATUS.notFound, 'not_found');
  }

  const { route, parameters } = matched;

  if (route.caller === 'admin' && !(await keysMatch(request.headers.get(ADMIN_KEY_HEADER), environment.adminKey))) {
    return refuse(HTTP_STATUS.unauthorized, 'not_allowed');
  }

  const offline = route.requiresOnline ? await refusalWhenOffline(environment) : null;

  return offline ?? route.handle(request, environment, parameters);
}

/**
 * Finds the route of a path. A `:name` segment of a route matches any one non-empty segment.
 *
 * @param path - The route path, e.g. `/xsolla/kart-racer`.
 * @param routes - The route table.
 * @returns The route and its parameters, or `null` when none matches.
 */
function matchRoute(path: string, routes: readonly RouteDefinition[]): MatchedRoute | null {
  const pathSegments = path.split('/');

  for (const route of routes) {
    const routeSegments = route.path.split('/');

    if (routeSegments.length !== pathSegments.length) {
      continue;
    }

    const parameters: RouteParameters = {};
    const matches = routeSegments.every((routeSegment, i) => {
      if (!routeSegment.startsWith(':')) {
        return routeSegment === pathSegments[i];
      }

      parameters[routeSegment.slice(1)] = decodeURIComponent(pathSegments[i]);

      return pathSegments[i] !== '';
    });

    if (matches) {
      return { route, parameters };
    }
  }

  return null;
}

/**
 * `POST /pass/refresh` — renews the pass when needed. Called by the cron job and once by setup.
 *
 * @param _request - The request (its body is not read).
 * @param environment - The function's settings.
 * @returns What the refresh did.
 */
async function handlePassRefresh(_request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const result = await refreshPass(environment);

  return { status: HTTP_STATUS.ok, body: result };
}

/**
 * `POST /admin/discord-secret` with `{ clientId, clientSecret }` — keeps the Discord application id in the
 * kit's settings and its client secret in Vault, for the Activity sign-in. The secret never comes back.
 *
 * @param request - The request.
 * @param environment - The function's settings.
 * @returns `{ ok: true }`, or a refusal.
 */
async function saveDiscordSecret(request: Request, environment: FunctionEnvironment): Promise<RouteAnswer> {
  const body = await readJsonObject(request);

  if (typeof body?.clientId !== 'string' || typeof body.clientSecret !== 'string') {
    return refuse(HTTP_STATUS.badRequest, 'invalid_request');
  }

  const online = await callRpc<null>(environment, 'codewrx_private', 'require_online', {}, environment.secretKey);

  if (!online.ok) {
    return refuse(statusForDatabaseCode(online.code), online.code);
  }

  const saved = await callRpc<null>(
    environment,
    'codewrx_private',
    'save_discord_sign_in',
    { client_id: body.clientId, client_secret: body.clientSecret },
    environment.secretKey,
  );

  return saved.ok ? answerOk() : refuse(statusForDatabaseCode(saved.code), saved.code);
}
