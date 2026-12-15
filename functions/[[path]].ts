import type { ServerBuild } from '@remix-run/cloudflare';
import { createPagesFunctionHandler } from '@remix-run/cloudflare-pages';
import { DEFAULT_SHARE_DOMAIN } from '../app/config/brand';
import { normalizeShareDomain } from '../app/lib/share-host';

/** What `app/entry.server.tsx` exports besides Remix's own request handler. */
interface ServerEntry {
  assertServerSettings(context: { cloudflare: { env: unknown } }): void;
}

/** Not found: what a game's address gets from the App Builder. */
const NOT_FOUND = 404;

/**
 * Whether a host is the share domain or any name under it (`arcade-racer-k7m2p9qx4nrt.codewrx.games`).
 * @param hostname The request's host name, without a port.
 * @param shareDomain The share domain, normalized.
 * @returns `true` for a host the codewrx.games service answers for, never the App Builder.
 */
function isOnShareDomain(hostname: string, shareDomain: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');

  return host === shareDomain || host.endsWith(`.${shareDomain}`);
}

/**
 * The live server's entry: every request, before Remix matches a route.
 *
 * 🔴 **A GAME'S ADDRESS IS REFUSED HERE, AND IT HAS TO BE HERE (SPEC §4.8, D9).** Shared games are served by the
 * codewrx.games service, never by the App Builder. A request for a `*.codewrx.games` address only reaches us by a
 * DNS mistake, and then neither a game nor the App Builder may answer it: a route cannot decide that it should
 * have been a different route (MEASURED live 2026-08-03 — a share host's `/` matched the app's landing page and
 * answered a confident `200`), so the refusal comes first, before the server build is even loaded.
 *
 * `vite.config.ts`'s `shareHostPlugin` still rewrites such a host to `/app/<shareId>/…` in development, where the
 * development server plays the game itself.
 */
export const onRequest: PagesFunction = async (context) => {
  const env = context.env as unknown as Record<string, string | undefined> | undefined;

  // This entry only runs deployed, so the production default applies here without asking (`resolveShareDomain`).
  const shareDomain = normalizeShareDomain(env?.SHARE_DOMAIN) ?? DEFAULT_SHARE_DOMAIN;

  if (isOnShareDomain(new URL(context.request.url).hostname, shareDomain)) {
    return new Response('Not found.', { status: NOT_FOUND, headers: { 'content-type': 'text/plain' } });
  }

  const serverBuild = (await import('../build/server')) as unknown as ServerBuild;

  // A wrong setting fails every request, the container's health check included, so such a deploy never goes live.
  (serverBuild.entry.module as unknown as ServerEntry).assertServerSettings({ cloudflare: { env: context.env } });

  const handler = createPagesFunctionHandler({
    build: serverBuild,
  });

  return handler(context);
};
