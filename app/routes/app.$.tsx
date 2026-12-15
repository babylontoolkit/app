/**
 * The App Builder's address for a shared game (SPEC §4.8, §5, D9).
 *
 *   LOCAL DEV           localhost:5173/app/:shareId          → redirect to the address with the last slash
 *                       localhost:5173/app/:shareId/         → the game's own index.html
 *                       localhost:5173/app/:shareId/play     → the game's own index.html
 *                       localhost:5173/app/:shareId/assets/x.js
 *
 *   LIVE SERVER         codewrx.ai/app/:shareId/…            → redirect to the game's own address, or 404
 *                       arcade-racer-k7m2p9qx4nrt.codewrx.games/… is served by the codewrx.games service
 *                       (CloudFront in front of its own bucket) and never reaches the App Builder. A request
 *                       for such a host that reaches us by a DNS mistake is refused with 404 at the server
 *                       entry (`functions/[[path]].ts`), before any route.
 *
 * 🔴 **The live App Builder serves no game file and never reads the game store.** Every player of every game
 * going through it is the traffic codewrx.games exists to take away; a redirect costs one database read.
 *
 * The game opens as itself: no page of ours frames it, and nothing of ours is drawn on it. Its badge, if its
 * developer kept it, is the game's own; reporting lives in our Gallery; the link preview is written into the
 * stored index.html when it is shared (`link-preview.ts`).
 *
 * 🔴 **Nodepod's service worker (local dev only) does not claim this page.** The worker registered at the root
 * of the builder's origin adopts unattributed same-origin FRAMES into the live pod (`public/__sw__.js` rule 6),
 * which is why the old play page had to mark its game frame `__nodepod=host`. A shared game is now a TOP-LEVEL
 * page: rule 6 skips navigations that are not frames, and rule 5 passes a top-level client's subresources to the
 * network, so the tab shows the built game and not the builder's preview, with no marker on the address. Checked
 * in development with the worker in control of the tab. A game that frames ITS OWN pages would need the marker again.
 *
 * ⚠️ **The route is `/app`, not `/play`, and that is not cosmetic.** SPEC §4.4c's play contract has
 * every generated game enter gameplay via `navigate('/play', { gameMode })`. Under the old shape a
 * shared build sat at `/play/<shareId>/` and its own gameplay route resolved to `/play/<shareId>/play`
 * — two different meanings of "play" nested inside each other. The published build resolves its mount
 * point at runtime (`appBasename()`, see `publish.ts`), so the rename costs the build nothing.
 *
 * Unauthenticated: a game is playable if and only if it has a record that staff did not remove
 * (`published-games.ts`). The project it was built from is never read, and may be gone. In development the files
 * come from the game store (`game-host.ts`); the server never runs the game.
 */
import type { LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getGameStore, isPrecompressed } from '~/lib/.server/share/game-host';
import {
  buildContentKey,
  cacheControlFor,
  resolvePlayRequest,
  resolveShareDomain,
  shareIdFromHost,
  shareUrl,
} from '~/lib/.server/share/serve';
import { contentTypeFor } from '~/lib/.server/share/publish';
import { getPublishedGameStore } from '~/lib/.server/share/published-games';
import type { PublishedGame } from '~/lib/.server/share/published-games';
import { isProductionServer } from '~/lib/.server/platform-urls';

/** Moved for good: the address a link should have used. */
const MOVED_PERMANENTLY = 301;

/** A redirect is checked again each time, so a fixed address can still change later. */
const REVALIDATE = 'public, max-age=0, must-revalidate';

/**
 * A permanent redirect.
 *
 * @param location Where the request belongs.
 */
function movedTo(location: string): Response {
  return new Response(null, {
    status: MOVED_PERMANENTLY,
    headers: { location, 'cache-control': REVALIDATE },
  });
}

/**
 * The game's address on its own host for a request that reached the app's origin. A request for the bare game
 * gets the link we hand out (with `?solo=true` for a network game); a deeper path or a query is kept as it was.
 *
 * @param game The shared game.
 * @param rest The path under the game's address, without its leading slash.
 * @param search The request's query, with its `?`, or empty.
 * @param context The request context.
 */
function canonicalAddress(game: PublishedGame, rest: string, search: string, context: unknown): string {
  const target = { shareId: game.shareId, shareSlug: game.slug };

  if (!rest && !search) {
    return shareUrl({ ...target, soloLaunch: game.soloLaunch }, context);
  }

  return `${shareUrl(target, context)}/${rest}${search}`;
}

/** The one answer for a game that is not there: taken offline, removed by staff, never shared, or a bad path. */
function notFound(): Response {
  return new Response('This game is no longer available.', { status: 404, headers: { 'content-type': 'text/plain' } });
}

/** A request for one game: its id and the path under its address. */
interface GameRequest {
  shareId: string;

  /** The path under the game's address, without its leading slash. Empty for the bare game. */
  rest: string;

  /** Whether the address had a slash after the id (`/app/<id>/`), which the game needs to find its folder. */
  hasFolderSlash: boolean;
}

/**
 * Splits the route's splat into the game's id and the path under it.
 *
 * A vanity-host request in development (`arcade-racer-<id>.localhost/assets/x.js`) has already been rewritten to
 * `/app/<id>/assets/x.js` by `vite.config.ts`'s `shareHostPlugin`, because a route cannot decide it should have
 * been a different route (see `share-host.ts`). So the splat is the only source of the id here, and the host is a
 * SIGNAL, never a second parser.
 *
 * @param splat The route's `*` parameter.
 */
function readGameRequest(splat: string): GameRequest {
  const slash = splat.indexOf('/');

  return {
    shareId: slash === -1 ? splat : splat.slice(0, slash),
    rest: slash === -1 ? '' : splat.slice(slash + 1),
    hasFolderSlash: slash !== -1,
  };
}

/**
 * The live server's whole answer: send the visitor on to the game's own address, or 404 (D9). It reads the game's
 * record and nothing else; the game store is never touched.
 *
 * @param game The game the request names, if it is online.
 * @param request The request's path under the game and its query.
 * @param onShareHost Whether the request arrived on a game's own host, which only a DNS mistake can do.
 * @param context The request context.
 */
function answerLive(
  game: PublishedGame | undefined,
  request: { rest: string; search: string },
  onShareHost: boolean,
  context: unknown,
): Response {
  if (!game || onShareHost) {
    return notFound();
  }

  return movedTo(canonicalAddress(game, request.rest, request.search, context));
}

/**
 * Development: the game's own `index.html` for every extensionless path, so its client-side routes work under the
 * share address and a refresh on `/play` opens the game again; a path with an extension is one of its files.
 *
 * @param shareId The game.
 * @param rest The path under the game's address.
 * @param context The request context.
 */
async function serveGameFile(shareId: string, rest: string, context: unknown): Promise<Response> {
  const mode = resolvePlayRequest(rest);
  let key: string;

  try {
    key = buildContentKey(shareId, mode === 'game-document' ? 'index.html' : rest);
  } catch {
    return notFound();
  }

  const bytes = await getGameStore(context).get(key);

  if (!bytes) {
    return notFound();
  }

  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': contentTypeFor(key),
      'cache-control': cacheControlFor(key),

      // A `.gz.` file was stored compressed by the exporter that wrote it; the browser unpacks it, as on codewrx.games.
      ...(isPrecompressed(key) ? { 'content-encoding': 'gzip' } : {}),

      // Defence in depth: this content is user code. It never needs to see a referrer or be sniffed.
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}

export async function loader({ params, request, context }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const domain = resolveShareDomain(context);
  const { shareId, rest, hasFolderSlash } = readGameRequest(params['*'] ?? '');

  /** Did this arrive on the project's own origin? Decides the canonical redirect. */
  const onShareHost = shareIdFromHost(request.headers.get('host') ?? url.hostname, domain) !== undefined;

  if (!shareId) {
    return notFound();
  }

  const record = await getPublishedGameStore(context).get(shareId);

  // Taken offline, removed by staff, or never there. Same answer either way.
  const game = record && !record.removedAt ? record : undefined;

  if (isProductionServer(context)) {
    return answerLive(game, { rest, search: url.search }, onShareHost, context);
  }

  if (!game) {
    return notFound();
  }

  /*
   * 🔴 ONE ORIGIN ACTUALLY SERVES GAME BYTES, OR THE ISOLATION IS ONLY APPROXIMATE.
   *
   * With a share domain configured in development (a staging-like setup), an app-origin `/app/<id>` request
   * redirects to the vanity URL rather than serving. Serving in parallel would quietly undo the per-game boundary:
   * game A could read game B's `localStorage` simply by using the app-origin address.
   */
  if (domain && !onShareHost) {
    return movedTo(canonicalAddress(game, rest, url.search, context));
  }

  /*
   * In development the game's folder is its address, so `/app/<id>` without the last slash makes the game look
   * one folder too high for its files and its routes. The link we hand out has the slash; this catches one typed
   * or pasted without it. On a share host the path always has a slash, so this never fires there.
   */
  if (!hasFolderSlash) {
    return movedTo(`${shareUrl({ shareId }, context)}${url.search}`);
  }

  return serveGameFile(shareId, rest, context);
}
