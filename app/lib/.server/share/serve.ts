/**
 * Addressing a published build (SPEC §4.8, §5, spec/hosting.md).
 *
 * A published project is addressed two ways, and `SHARE_DOMAIN` decides which:
 *
 * - **none (local dev)** — `http://localhost:5173/app/<shareId>/`, bytes out of `.data/storage`, served by the
 *   development server. One machine, no S3, no DNS. This is not a degraded mode; it is the right answer for a
 *   single developer.
 * - **set, or the production default (deployed)** — `https://arcade-racer-k7m2p9qx4nrt.codewrx.games`, served by
 *   the codewrx.games service (CloudFront in front of its own bucket, `game-host.ts`). The live App Builder serves
 *   no game file: it only mints the address and sends `/app/<shareId>` on to it (D9).
 *
 * Three rules this module owns:
 *
 * 1. **The origin boundary (§5).** A shared build is user code. Served on the app's own origin, its
 *    JavaScript can read the app session cookie and every `localStorage` key we own. `SHARE_DOMAIN` is
 *    a separate REGISTRABLE domain from the app's, so the game cannot reach app cookies — and because
 *    every project gets its OWN label under it, one published game cannot read another's `localStorage`
 *    or `IndexedDB` either, which a single flat play origin could not offer. Local dev is explicitly
 *    NOT the security boundary (documented, asserted in tests) — production always has a share domain.
 * 2. **The URL is minted here or nowhere.** `shareUrl` is the only constructor of a share link, because
 *    the client provably cannot build one (see its doc comment).
 * 3. **Path safety.** The request path is attacker-controlled. `buildContentKey` re-derives the object
 *    key the same rejecting way the publish path does, so `<host>/../../snapshots/x` cannot walk out of
 *    the share's prefix and read another project's private snapshot.
 */
import { buildPrefix, isSharingEnabled } from './publish';
import { DEFAULT_SHARE_DOMAIN } from '~/config/brand';
import { env, NotConfiguredError } from '~/lib/.server/env';
import { configuredAppUrl, isProductionServer } from '~/lib/.server/platform-urls';
import {
  normalizeShareDomain,
  shareHostLabel,
  shareIdFromHost,
  SHARE_ROUTE_PREFIX,
  type ShareTarget,
} from '~/lib/share-host';

/*
 * Re-exported so the server's callers have one import site, while the RULE lives in the dependency-free
 * module that `vite.config.ts` and `functions/[[path]].ts` also read. Three copies of a host-parsing
 * rule is three chances for one of them to resolve a different project.
 */
export { shareHostLabel, shareIdFromHost, type ShareTarget };

/** The query a network game's link carries, so it starts without waiting for a second player (§4.8). */
export const SOLO_LAUNCH_QUERY = '?solo=true';

/** Enough of a shared game to write its link. */
export interface PlayLinkTarget extends ShareTarget {
  /** A network game: its link starts it alone. */
  soloLaunch?: boolean;
}

/** A build path that tries to escape its share prefix. 404, not 403 — do not confirm the layout. */
export class UnsafeContentPathError extends Error {
  readonly statusCode = 404;
  readonly isRetryable = false;

  constructor() {
    super('Not found.');
    this.name = 'NotFoundError';
  }
}

/**
 * Resolve a request path under a share host (or `/app/:shareId/…`) to an object key inside that share's prefix.
 *
 * Rejects the same shapes `buildObjectKey` rejects on the way in — absolute paths, `..`, backslashes,
 * null bytes — and defaults a bare directory request to `index.html`, the way a static host would.
 */
export function buildContentKey(shareId: string, requestPath: string): string {
  /*
   * A bare directory request → index.html (as a static host would). A path that ARRIVES absolute is
   * rejected, not relativised: routing never produces one, so an absolute path here is a probe.
   */
  const resolved = requestPath === '' ? 'index.html' : requestPath;

  if (resolved.startsWith('/') || /^[a-zA-Z]:/.test(resolved) || resolved.includes('\\') || resolved.includes('\0')) {
    throw new UnsafeContentPathError();
  }

  const segments = resolved.split('/');

  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new UnsafeContentPathError();
  }

  return `${buildPrefix(shareId)}/${segments.join('/')}`;
}

export type PlayRequestMode = 'asset' | 'game-document';

/** A last path segment with a file ending: `assets/index-a1b2.js`, `havok.wasm`, `index.html`. */
const FILE_ENDING = /\.[a-z0-9]+$/i;

/**
 * What a request under a shared game wants.
 *
 * - **asset**: the path has a file ending, so it is one of the build's files and its bytes are served.
 * - **game-document**: every other path is the game's own `index.html`. The game is a single-page app with
 *   client-side routes, so `/`, `/play` and `/any/route` all start from the same page, and a refresh on the
 *   game's `/play` page opens the game again instead of a 404.
 *
 * A shared game opens as itself: no page of ours frames it, so there is no third answer.
 *
 * ⚠️ The game's OWN gameplay route is `/play` (SPEC §4.4c's play contract: `navigate('/play', …)`). That is why
 * the platform route serving shares is `/app/:shareId` and not `/play/:shareId`, which would nest one meaning of
 * "play" inside the other (`/play/<id>/play`).
 *
 * @param path The request path under the game's address, without its leading slash.
 */
export function resolvePlayRequest(path: string): PlayRequestMode {
  return FILE_ENDING.test(path) ? 'asset' : 'game-document';
}

export interface PlayOrigin {
  /** Absolute origin the game iframe is served from. Empty string means same-origin (local dev only). */
  origin: string;

  /** True when the game runs on a genuinely separate origin and cannot touch app cookies (§5). */
  isolated: boolean;
}

/**
 * The wildcard base a published project's vanity host hangs off — `codewrx.app` — or `undefined`.
 *
 * 🔴 **THIS ONE VALUE IS THE WHOLE DEV/PROD SPLIT, AND THAT IS DELIBERATE.** A production server with
 * nothing set uses `DEFAULT_SHARE_DOMAIN`; `undefined` is only ever development. It means "one machine,
 * no S3, everything under `.data/storage`" and every share URL is the same-origin `/app/<shareId>/` the
 * local server already serves. Set means "deployed": builds live in the bucket and a share is reachable
 * at `<slug>-<shareId>.<domain>`. Making it one question keeps the branch OUT of every UI component —
 * `ShareDialog` renders whatever string the server hands it and has no idea which mode it is in, which
 * is the property that stops the next component from string-building a URL again.
 */
export function resolveShareDomain(context?: unknown): string | undefined {
  /*
   * `PLAY_URL` is RETIRED, and refused loudly rather than ignored — the house rule for a retired env
   * var (`rates.ts`'s `refuseRetiredPriceEnv`). It named a single flat origin; a share now lives on
   * its own label under a wildcard domain, so the old value cannot be reinterpreted into the new
   * shape. Silently ignoring it would leave an operator looking at a variable they set, believing
   * shares are isolated, while production fails closed and refuses to serve them at all.
   */
  if (env(context, 'PLAY_URL')?.trim()) {
    throw new NotConfiguredError(
      'PLAY_URL (set, but retired)',
      'Shares are no longer served from one flat play origin. Set SHARE_DOMAIN to the wildcard domain ' +
        'they live under (e.g. SHARE_DOMAIN=codewrx.app), point *.<domain> at this app, and remove PLAY_URL.',
    );
  }

  const configured = normalizeShareDomain(env(context, 'SHARE_DOMAIN'));

  return configured ?? (isProductionServer(context) ? DEFAULT_SHARE_DOMAIN : undefined);
}

/**
 * THE canonical URL of a published project. The only place a share URL is constructed.
 *
 * 🔴 **The server mints it because the client cannot.** There is no root loader, `/api/me` carries no
 * origin, and `brand.ts` forbids `process.env` in the brand module (it is client-imported, so a read
 * there inlines a build-time value and breaks per-environment deploys). That is *why* `ShareDialog`
 * string-built `window.location.origin + '/play/' + id` — nothing ever handed it a URL. Reading the env
 * var in the dialog is not the fix; handing the dialog a finished string is (SPEC §2.5 rule 2).
 *
 * Returns a RELATIVE path when no share domain is configured. The client resolves it against its own
 * origin — the dev case is not a degraded mode here, it is the correct answer for a single machine serving its
 * own `.data/storage`. That path ends in a slash: the game finds its folder from its own address, and without
 * the last slash it looks one folder too high.
 *
 * A network game's link carries `?solo=true`, so it starts without waiting for a second player.
 */
export function shareUrl(target: PlayLinkTarget, context?: unknown): string {
  const domain = resolveShareDomain(context);
  const launch = target.soloLaunch ? SOLO_LAUNCH_QUERY : '';

  if (!domain) {
    return `${SHARE_ROUTE_PREFIX}/${encodeURIComponent(target.shareId)}/${launch}`;
  }

  return `https://${shareHostLabel(target)}.${domain}${launch ? `/${launch}` : ''}`;
}

export function resolvePlayOrigin(context?: unknown): PlayOrigin {
  const domain = resolveShareDomain(context);

  if (domain) {
    return { origin: `https://${domain}`, isolated: true };
  }

  return { origin: '', isolated: false };
}

/**
 * Whether shared games may be played in production: the share domain must be separate from the app's (§5).
 *
 * A shared build on the app's origin lets the user's game JavaScript read the app session cookie and every
 * `localStorage` key we own. Local dev accepts that (it is explicitly not the security boundary, documented above
 * and asserted in tests); PRODUCTION must not, so an overlap (`APP_URL=https://app.example.com` with
 * `SHARE_DOMAIN=example.com`) stops a live server with sharing on from starting (`assertShareDomainSeparate`).
 *
 * `false` → the domains overlap in production. `true` → isolated (prod) or local dev.
 */
export function isPlayServableInProduction(context?: unknown): boolean {
  if (!isProductionServer(context)) {
    return true;
  }

  const domain = resolveShareDomain(context);

  return domain !== undefined && !isAppOnShareDomain(domain, context);
}

/**
 * Refuses to start a live server that shares games on a domain overlapping the app's (§5). Called by
 * `assertServerSettings` at boot and on every production request, so such a deploy never goes live. With
 * sharing off nothing is shared, so the overlap does no harm and the server starts.
 * @param context The request's context.
 * @throws {NotConfiguredError} When this is a live server with sharing on and the two domains overlap.
 */
export function assertShareDomainSeparate(context?: unknown): void {
  if (!isProductionServer(context) || !isSharingEnabled(context) || isPlayServableInProduction(context)) {
    return;
  }

  throw new NotConfiguredError(
    'A share domain separate from the app (SHARE_DOMAIN)',
    "Shared games would run on the app's own domain and could read its cookies. Set SHARE_DOMAIN to a " +
      'registrable domain of its own (e.g. codewrx.games), or turn sharing off with ENABLE_PROJECT_SHARING=false.',
  );
}

/**
 * Whether the app itself is addressed on the share domain, or the share domain sits under the app's.
 * Either way a published game could reach the app's cookies, so nothing may be served.
 */
function isAppOnShareDomain(shareDomain: string, context?: unknown): boolean {
  let appHostname: string;

  try {
    appHostname = new URL(configuredAppUrl(context) ?? '').hostname.toLowerCase();
  } catch {
    // An app address we cannot read is one we cannot prove separate.
    return true;
  }

  return (
    appHostname === shareDomain || appHostname.endsWith(`.${shareDomain}`) || shareDomain.endsWith(`.${appHostname}`)
  );
}

/**
 * Cache policy for a build asset.
 *
 * Vite fingerprints its `assets/*` (content hash in the name), so those are immutable forever. The
 * entry HTML is not fingerprinted and must revalidate, or a re-publish would never reach a returning
 * player. Splitting the two is the difference between "instant reload" and "stuck on the old version".
 */
export function cacheControlFor(path: string): string {
  if (/\/assets\/|\.[0-9a-f]{8,}\./.test(path)) {
    return 'public, max-age=31536000, immutable';
  }

  return 'public, max-age=0, must-revalidate';
}
