/**
 * Publishing a build (SPEC §4.8, §5, spec/hosting.md).
 *
 * The flow: the WebContainer runs `npm run build` (client side — the server never executes user code,
 * §5), the client hands us the resulting `dist/` as a byte-faithful `SerializedFileMap`, and this
 * module puts it in object storage under a share key, mints the public id and saves the game's record
 * (`published-games.ts`). The build and the card are all that is kept: no source, no source maps, no link to
 * the project it came from.
 *
 * Two things here are load-bearing, and both are about the fact that **the file paths in that map came
 * from the client**:
 *
 * 1. **Every key is re-derived, never trusted.** A build map is a client-supplied
 *    `Record<path, dirent>`. `../` in one of those paths, applied naively to a storage prefix, writes
 *    OUTSIDE this share — over another user's build, or over a snapshot. `buildObjectKey` is the only
 *    way a path becomes a key, and it rejects rather than sanitises: a path that needed cleaning is a
 *    path we do not understand, and quietly "fixing" it into some other valid key is how you end up
 *    overwriting the wrong object with a straight face.
 * 2. **The secret rules run again, here, on the bytes actually being uploaded.** `runPublishingChecklist`
 *    (checklist.ts) already scanned the same build in the route, but this is the last code that touches the bytes before
 *    they become world-readable, and it is the only place that sees what is *actually* in the upload.
 *    Defence in depth on the one action that cannot be undone.
 */
import { randomInt } from 'node:crypto';
import type { SerializedFileMap } from '~/lib/binary/binary-files';
import { base64ByteLength, base64ToBytes } from '~/lib/binary/binary-files';
import { stripSandboxRootPrefix } from '~/lib/common/sandbox-paths';
import { env, envNumber } from '~/lib/.server/env';
import { getMonitor } from '~/lib/.server/monitoring';
import { NotFoundError } from '~/lib/.server/projects/ownership';
import { isSecretPath } from '~/lib/git/paths';
import { isProductionServer } from '~/lib/.server/platform-urls';
import type { ObjectStore, StoredObject } from '~/lib/.server/storage';
import { isSourceMap, mayReferenceSourceMap, withoutSourceMapReferences } from '~/lib/share/source-maps';
import { MAX_DNS_LABEL, MAX_SHARE_SLUG_LENGTH, SHARE_ID_LENGTH } from '~/lib/share-host';
import {
  MAX_GAME_DESCRIPTION_LENGTH,
  MAX_GAME_TITLE_LENGTH,
  type GalleryStatus,
  type PublishedGame,
} from '~/types/published-game';
import { createScopedLogger } from '~/utils/logger';
import { clearGameCache, getGameStore, isGameHostConfigured } from './game-host';
import { addLinkPreview, type LinkPreviewCard } from './link-preview';
import { getPublishedGameStore } from './published-games';
import { closeReportsForGame } from './reports';

/* Re-exported for the tests and callers that reason about publishing; the RULE lives in `share-host`. */
export { MAX_DNS_LABEL, MAX_SHARE_SLUG_LENGTH, SHARE_ID_LENGTH };

const logger = createScopedLogger('share.publish');

/**
 * Share ids are in URLs people paste to friends, so: no ambiguous glyphs (no `l`/`1`/`O`/`0`) and long
 * enough that the id space cannot be walked. 12 characters of a 31-symbol alphabet is ~59 bits.
 *
 * **`randomInt`, not `Math.random`.** A share that is not submitted to the gallery is *unlisted*, and
 * an unlisted game is protected by exactly one thing: the unguessability of this id. `Math.random` is
 * a PRNG whose internal state is recoverable from its outputs — an attacker who reads a handful of
 * public gallery share ids could then predict the unlisted ones. This is a CSPRNG for the same reason
 * a session token is.
 */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

export function generateShareId(): string {
  let id = '';

  for (let i = 0; i < SHARE_ID_LENGTH; i++) {
    id += ALPHABET[randomInt(ALPHABET.length)];
  }

  return id;
}

/** Where a share's static files live. One prefix per share id — never per project. */
export function buildPrefix(shareId: string): string {
  return `builds/${shareId}`;
}

export class UnsafeBuildPathError extends Error {
  readonly statusCode = 400;
  readonly isRetryable = false;

  constructor(path: string) {
    super(`That build contains a file path we cannot share safely: ${path}`);
    this.name = 'UnsafeBuildPathError';
  }
}

/**
 * Caps on the uploaded build (SPEC §5) — **configurable**: `BUILD_MAX_MB`, `BUILD_MAX_FILES`.
 *
 * The `dist/` map is client-supplied and written to a PUBLIC bucket, so without a bound it is
 * unbounded S3 storage + CDN egress on the platform's bill for any verified user, repeatable on every
 * re-publish. Generous for a real game build (wasm + textures + audio), bounded against abuse.
 */
export const DEFAULT_BUILD_MAX_MB = 150;
export const DEFAULT_BUILD_MAX_FILES = 10_000;

export function maxBuildBytes(context?: unknown): number {
  const mb = envNumber(context, 'BUILD_MAX_MB', DEFAULT_BUILD_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_BUILD_MAX_MB) * 1024 * 1024;
}

export function maxBuildFiles(context?: unknown): number {
  const n = envNumber(context, 'BUILD_MAX_FILES', DEFAULT_BUILD_MAX_FILES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BUILD_MAX_FILES;
}

const BYTES_PER_MB = 1024 * 1024;

/** Base64 carries 3 bytes in 4 characters, and a build is mostly binary files. */
const BASE64_OVERHEAD = 4 / 3;

/** Room for the JSON around the files and the card beside them. */
const PUBLISH_BODY_HEADROOM = 1.1;

/**
 * Ceiling on the whole publish request — derived from `BUILD_MAX_MB` and nothing else, because a build is all
 * the request carries. A cheap reject on the declared length, so an oversized request is never parsed.
 */
export function maxPublishBodyBytes(context?: unknown): number {
  return Math.ceil(maxBuildBytes(context) * BASE64_OVERHEAD * PUBLISH_BODY_HEADROOM);
}

export class BuildTooLargeError extends Error {
  readonly statusCode = 413;
  readonly isRetryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'BuildTooLargeError';
  }
}

/**
 * A build whose entry HTML asks for root-absolute assets can never boot as a share (T17b).
 *
 * Shares are served under a PREFIX — `/play/<shareId>/` — in every deployment (locally by
 * `buildContentKey`, and behind CloudFront the same key resolution applies on the play origin; there
 * is no deployment that serves a share at an origin root). `<script src="/index.js">` therefore
 * resolves to the BUILDER's 404 page, served as HTML to a module script: the game publishes fine and
 * renders nothing, silently. The share build passes `--base=./` (`SHARE_BUILD_COMMAND`), so this
 * refusal only fires on a regression — a project whose config or build path un-relativised the base —
 * and firing loudly beats shipping a game that cannot boot.
 */
export class RootAbsoluteAssetError extends Error {
  readonly statusCode = 422;
  readonly isRetryable = false;

  constructor(refs: string[]) {
    super(
      `This build cannot run at its share address: index.html points at ${refs
        .map((r) => `"${r}"`)
        .join(', ')} — root-absolute paths that break under /play/<id>/. ` +
        `Share again (the platform builds shares with a relative base); if the project overrides vite's ` +
        `"base" during its build, set it to "./".`,
    );
    this.name = 'RootAbsoluteAssetError';
  }
}

/**
 * A build whose ROUTER is mounted at the literal vite base can never render at its share address.
 *
 * The sibling of {@link RootAbsoluteAssetError}, and strictly nastier: the assets all load with a 200,
 * so the game publishes, serves, and shows a blank screen. FOUND LIVE 2026-07-31 by opening a
 * published game instead of trusting the "Your game is live! 🎉" toast — the only trace was a console
 * warning inside the iframe:
 *
 *   <Router basename="/./"> is not able to match the URL "/play/9tkrubxyra36/?embed=1"
 *   because it does not start with the basename, so the <Router> won't render anything.
 *
 * Cause: `<BrowserRouter basename={import.meta.env.BASE_URL}>`. Shares build with `--base=./`
 * (`SHARE_BUILD_COMMAND`, T17b — which is what makes the ASSETS work), so `BASE_URL` is the string
 * `"./"`, and React Router normalises that to `/./`, which matches no URL anywhere. The current
 * starter fixed this by resolving the mount point at runtime (`appBasename()`), so a project created
 * from the pin is fine — but a project IMPORTED from a folder, or remixed from an old share, carries
 * whatever `app.tsx` it arrived with and publishes a blank page with nothing reporting why.
 *
 * Refusing costs the user one message; the alternative is a public link that looks fine to them and is
 * broken for everyone who opens it.
 */
export class UnmountableRouterBasenameError extends Error {
  readonly statusCode = 422;
  readonly isRetryable = false;

  constructor(literals: string[]) {
    super(
      `This build would render a blank page at its share address: the router is mounted at ` +
        `${literals.map((l) => `"${l}"`).join(', ')}, which matches no URL under /play/<id>/. ` +
        `In src/app.tsx, replace <BrowserRouter basename={import.meta.env.BASE_URL}> with a basename ` +
        `resolved at runtime:\n\n` +
        `  function appBasename(): string {\n` +
        `    return new URL(import.meta.env.BASE_URL, window.location.href).pathname;\n` +
        `  }\n\n` +
        `  <BrowserRouter basename={appBasename()}>\n\n` +
        `Then share again. (Projects created from the current starter already do this.)`,
    );
    this.name = 'UnmountableRouterBasenameError';
  }
}

/**
 * Router basenames baked into built JS that cannot match a prefixed share URL.
 *
 * MEASURED against a real broken publish: the minifier keeps the object key and the string literal
 * intact (`basename:"./"` — object keys passed to `createElement` cannot be mangled), and the entry
 * chunk contained exactly ONE such literal, the app's own. A project using `appBasename()` computes
 * the value at runtime and therefore contains none, which is what makes this safe to refuse on.
 *
 * Only the relative forms are matched — `"./"`, `"."`, `"/./"`. A real absolute basename ("/", or a
 * genuine prefix) is somebody's deliberate choice and none of our business.
 */
export function unmountableRouterBasenames(js: string): string[] {
  const found: string[] = [];

  for (const match of js.matchAll(/\bbasename\s*:\s*(["'])(\.\/?|\/\.\/?)\1/g)) {
    if (!found.includes(match[2])) {
      found.push(match[2]);
    }
  }

  return found;
}

/**
 * Repair a bare `import_meta` identifier the SANDBOX left in an emitted ES-module chunk.
 *
 * 🔴 FOUND LIVE 2026-08-01: a published game rendered its landing page and then threw
 * `Uncaught ReferenceError: import_meta is not defined` the moment the lazy Babylon chunk executed —
 * i.e. on the button that starts the game. The culprit was Vite's own preload helper, emitted as:
 *
 *   return import_meta.resolve ? import_meta.resolve(e) : new URL(e, import_meta.url).href
 *
 * Nodepod rewrites `import.meta` → `import_meta` for its OWN CJS module loading, where its module
 * wrapper supplies the binding (`var import_meta = $importMeta`). That rewrite reaches code which is
 * then BUNDLED into the user's build, where no wrapper exists and the identifier is simply undefined.
 *
 * **The repair is exact, not a guess.** The original source was `import.meta`; the emitted chunks are
 * ES modules (loaded via `<script type="module">` and dynamic `import()`), where `import.meta` is
 * valid. Restoring it returns the code to what the compiler meant.
 *
 * Deliberately a REPAIR and not a refusal, unlike its two siblings below: this corruption is produced
 * by our own sandbox, not by anything in the user's project, so there is no edit they could make to
 * satisfy a refusal — it would be a permanent, unexplainable "your game cannot be published".
 *
 * ⚠️ Only a BARE identifier is rewritten. A property access (`x.import_meta`), a declaration
 * (`var import_meta`), or the string `"import_meta"` are all left alone: a chunk that legitimately
 * declares the binding is already correct, and rewriting its declaration would break it.
 */
export function repairBareImportMeta(js: string): { code: string; count: number } {
  // A chunk that declares the binding itself is self-contained — leave it entirely alone.
  if (/\b(?:var|let|const|function)\s+import_meta\b/.test(js)) {
    return { code: js, count: 0 };
  }

  let count = 0;

  const code = js.replace(/(^|[^\w$.])import_meta\b/g, (match, lead: string) => {
    count++;
    return `${lead}import.meta`;
  });

  return { code, count };
}

/**
 * Re-point a root-absolute asset URL in emitted JS at the file it actually means.
 *
 * 🔴 FOUND LIVE 2026-08-01: a published game rendered, played, and showed EMPTY BOXES where its
 * track art belonged. `Home.tsx` referenced `"/assets/generated/track-x.jpg"`; the share is served
 * under `/play/<id>/`, so that resolves to the app origin's root and 404s for every visitor.
 *
 * The generated media pipeline used to hand the model root-absolute URLs, which is fixed at the source
 * (`mediaReferenceUrl`) — but that only helps games generated AFTERWARDS. Every game already published,
 * every imported folder, and every remix of an old share carries the broken literal, and its owner has
 * no way to know: the same path is correct in dev, where the app IS at the origin root.
 *
 * **Only a path that names a REAL FILE IN THIS BUILD is rewritten**, which is what makes it safe rather
 * than a guess. `/assets/generated/x.png` is rewritten only when `assets/generated/x.png` was actually
 * emitted; anything else — an API route, a path on another service, a string that merely looks like one
 * — is left exactly as written. And a rewrite can only ever improve matters: under a share prefix the
 * original was a guaranteed 404.
 *
 * A REPAIR, not a refusal (like {@link repairBareImportMeta}, unlike its two neighbours): the art is
 * already paid for and the game is otherwise fine, so refusing would strand a working game over a URL
 * we can resolve ourselves.
 *
 * CSS needs none of this — the bundler rewrites `url()` at build time. That asymmetry is exactly why the
 * bug hid: on the game that surfaced it, the CSS hero loaded 200 while all four `<img>` tiles 404'd, in
 * the same build.
 */
export function repairRootAbsoluteAssetRefs(
  js: string,
  buildPaths: ReadonlySet<string>,
): { code: string; count: number } {
  let count = 0;

  const code = js.replace(
    /(["'`])(\/[A-Za-z0-9_\-./@]+\.[A-Za-z0-9]{2,5})\1/g,
    (match, quote: string, path: string) => {
      // Protocol-relative (`//cdn…`) is another origin's business, never ours.
      if (path.startsWith('//')) {
        return match;
      }

      if (!buildPaths.has(path.slice(1))) {
        return match;
      }

      count++;

      return `${quote}.${path}${quote}`;
    },
  );

  return { code, count };
}

/**
 * The boot-breaking references ONLY: entry `<script src="/…">` and `<link rel="stylesheet|modulepreload"
 * href="/…">`. Deliberately narrow — a root-absolute favicon merely misses an icon, and refusing a
 * publish for it would be vetoing a working game. Protocol-relative (`//cdn…`) is not root-absolute.
 */
export function rootAbsoluteEntryRefs(html: string): string[] {
  const refs: string[] = [];

  for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*"(\/[^/"][^"]*)"/gi)) {
    refs.push(match[1]);
  }

  for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
    const link = tag[0];

    if (!/\brel\s*=\s*"(stylesheet|modulepreload)"/i.test(link)) {
      continue;
    }

    const href = link.match(/\bhref\s*=\s*"(\/[^/"][^"]*)"/i);

    if (href) {
      refs.push(href[1]);
    }
  }

  return refs;
}

/** Paths that must never be uploaded to a public bucket, beside the secret files `isSecretPath` names. */
const NEVER_PUBLISH = [
  /(^|\/)\.git\//,

  // The project's own chats and facts (`~/lib/local-project/project-format`).
  /(^|\/)\.btk(?:\/|-project\.json$)/,
];

/**
 * Turn a client-supplied build path into a storage key, or throw.
 *
 * Rejects (never rewrites): absolute paths, `..` in any segment, backslashes (a Windows-shaped path
 * that a POSIX key would mangle), null bytes, and empty segments. Anything that survives is a plain
 * relative path made of ordinary segments, and joining it to the prefix cannot escape the prefix.
 */
export function buildObjectKey(shareId: string, rawPath: string): string {
  /*
   * Normalise ONLY a known sandbox root and the dist root — never a bare leading slash, so a genuinely
   * absolute path (`/etc/...`) is rejected below rather than silently relativised. That is why this
   * uses `stripSandboxRootPrefix` and NOT `toProjectRelativePath`, which strips leading slashes.
   *
   * It was a `/^\/?home\/project\//` literal, i.e. the T7b family — and invisible to every grep for
   * `home/project`, because the slashes are regex-escaped and the raw text reads `home\/project`. Only
   * the source scan (`workdir-literals.spec.ts`) found it, on the run that widened its detector.
   */
  const path = stripSandboxRootPrefix(rawPath).replace(/^dist\//, '');

  if (!path || path.startsWith('/') || /^[a-zA-Z]:/.test(path)) {
    throw new UnsafeBuildPathError(rawPath);
  }

  if (path.includes('\\') || path.includes('\0')) {
    throw new UnsafeBuildPathError(rawPath);
  }

  const segments = path.split('/');

  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new UnsafeBuildPathError(rawPath);
  }

  if (isSecretPath(path) || NEVER_PUBLISH.some((rule) => rule.test(path))) {
    throw new UnsafeBuildPathError(rawPath);
  }

  return `${buildPrefix(shareId)}/${segments.join('/')}`;
}

/** The setting that turns Share on and off (D1). */
const SHARING_SWITCH = 'ENABLE_PROJECT_SHARING';

/** The only values of {@link SHARING_SWITCH} that turn sharing off. */
const SHARING_OFF_VALUES: ReadonlySet<string> = new Set(['false', '0']);

/**
 * Is Share on for this server (D1)? On by default: nothing set, an empty value or anything but `false` / `0`
 * keeps the switch on. A live server also needs the codewrx.games service (D8): until its settings are there,
 * sharing is off and the App Builder goes live with Deploy alone. In development games stay in the local folder,
 * so the switch is all it takes. With sharing off, no build is stored; games already online stay online and
 * their owners can still edit or take them offline (D2).
 * @param context - The request's context, for the server's settings.
 * @returns `true` unless `ENABLE_PROJECT_SHARING` is `false` or `0`, or this is a live server without codewrx.games.
 */
export function isSharingEnabled(context?: unknown): boolean {
  const setting = env(context, SHARING_SWITCH)?.trim().toLowerCase();

  if (setting !== undefined && SHARING_OFF_VALUES.has(setting)) {
    return false;
  }

  return !isProductionServer(context) || isGameHostConfigured(context);
}

/** A game staff took down. The owner may read its record; nothing may be published to it again. */
export class GameRemovedError extends Error {
  readonly statusCode = 410;
  readonly isRetryable = false;

  constructor() {
    super('Our team took this game down, so it cannot be changed or shared again.');
    this.name = 'GameRemovedError';
  }
}

/** What the owner writes on a game's card. An absent field keeps what the game has. */
export interface GameCardInput {
  title?: string;

  /** Empty clears it. */
  description?: string;

  /** An address `readPublicRepository` returned, or `null` to clear it. Never the text the user typed. */
  repositoryUrl?: string | null;

  /**
   * Public (`true`) or Private (`false`) in our Gallery (D15). Public asks for a review; only staff approve
   * (§5). Absent on a new build means Private; absent on a card edit keeps the choice the owner last made.
   */
  submitToGallery?: boolean;
}

export interface PublishInput extends GameCardInput {
  /** The verified owner. */
  userId: string;

  /** The game this build replaces, already checked to be the caller's. Absent = a new game. */
  game?: PublishedGame;

  /** The contents of `dist/` after `npm run build`, byte-faithful (spec/binary-files.md). */
  dist: SerializedFileMap;

  /** From the checklist — a network-capable game is launched solo (§4.8). */
  soloLaunch?: boolean;
}

export interface PublishResult {
  game: PublishedGame;
  fileCount: number;
}

/**
 * A project title reduced to something legal in a DNS label: `"Arcade Racer!"` → `arcade-racer`.
 *
 * Purely decorative — `shareIdFromHost` reads the trailing id and never this — so it is allowed to
 * collide, allowed to be empty, and allowed to go stale after a rename. That freedom is the entire
 * reason the naming problem has no policy attached to it: nothing here has to be unique, reserved, or
 * defended.
 *
 * Returns `undefined` rather than a placeholder when nothing survives (a title that is entirely emoji
 * or punctuation). An empty slug must produce `k7m2p9qx4nrt.codewrx.app`, never `-k7m2p9qx4nrt.…`,
 * which is an illegal label and would take the share offline for the sake of a decoration.
 */
export function slugifyForHost(title: string | undefined): string | undefined {
  const slug = (title ?? '')
    .toLowerCase()
    .normalize('NFKD')

    // Strip combining marks so `Café` becomes `cafe` rather than losing the letter entirely.
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SHARE_SLUG_LENGTH)

    // Re-trim: the cap can land mid-separator and leave a trailing hyphen, which is an illegal label.
    .replace(/-+$/, '');

  return slug || undefined;
}

type BuildFile = Extract<SerializedFileMap[string], { type: 'file' }>;

/**
 * The build without anything that holds source code: no source map files, no embedded maps, and no links
 * to maps that are not there. What is left is all that is checked, measured and stored.
 */
export function withoutSourceMaps(dist: SerializedFileMap): SerializedFileMap {
  const build: SerializedFileMap = {};

  for (const [path, dirent] of Object.entries(dist)) {
    if (dirent?.type !== 'file' || isSourceMap(path, dirent.isBinary ? undefined : dirent.content)) {
      continue;
    }

    build[path] =
      !dirent.isBinary && mayReferenceSourceMap(path)
        ? { ...dirent, content: withoutSourceMapReferences(dirent.content) }
        : dirent;
  }

  return build;
}

/** Refuse a build over the caps, before any of it is decoded or written. */
function assertBuildFits(files: Array<[string, BuildFile]>, context?: unknown): void {
  const fileLimit = maxBuildFiles(context);

  if (files.length > fileLimit) {
    throw new BuildTooLargeError(
      `That build has too many files (${files.length} > ${fileLimit}). Raise BUILD_MAX_FILES to share it.`,
    );
  }

  const bytes = files.reduce(
    (total, [, file]) => total + (file.isBinary ? base64ByteLength(file.content) : Buffer.byteLength(file.content)),
    0,
  );
  const byteLimit = maxBuildBytes(context);

  if (bytes > byteLimit) {
    /* Say the size and the limit — "too large" alone leaves the operator nothing to act on. */
    throw new BuildTooLargeError(
      `That build is ${(bytes / BYTES_PER_MB).toFixed(1)}MB, over the ${Math.round(byteLimit / BYTES_PER_MB)}MB ` +
        'share limit. Raise BUILD_MAX_MB to share it.',
    );
  }
}

/**
 * Repair what the sandbox and a root-served app leave in the emitted code (see {@link repairBareImportMeta}
 * and {@link repairRootAbsoluteAssetRefs}). Text JS only: a binary is never a module.
 */
function repairBuiltCode(files: Array<[string, BuildFile]>, shareId: string): Array<[string, BuildFile]> {
  /*
   * The set of paths this build actually emitted, build-relative. It is what makes the asset repair
   * exact instead of a guess — a URL is only re-pointed when it names a file that is really here.
   */
  const buildPaths = new Set(files.map(([path]) => stripSandboxRootPrefix(path).replace(/^dist\//, '')));
  let importMetaRepairs = 0;
  let assetRefRepairs = 0;

  const repaired = files.map(([path, file]): [string, BuildFile] => {
    if (file.isBinary || !/\.[cm]?js$/i.test(path)) {
      return [path, file];
    }

    const meta = repairBareImportMeta(file.content);
    const assets = repairRootAbsoluteAssetRefs(meta.code, buildPaths);

    importMetaRepairs += meta.count;
    assetRefRepairs += assets.count;

    return [path, { ...file, content: assets.code }];
  });

  /*
   * Surfaced, never silent. Both repairs paper over something upstream — a sandbox emitting broken
   * output, and project code written against a root-served app — and if either ever stops happening
   * (or starts happening somewhere new) these counts are the only way anyone finds out.
   */
  if (importMetaRepairs > 0) {
    logger.warn(`publish: repaired ${importMetaRepairs} bare import_meta reference(s) in ${shareId}`);
  }

  if (assetRefRepairs > 0) {
    logger.warn(`publish: re-pointed ${assetRefRepairs} root-absolute asset URL(s) in ${shareId}`);
  }

  return repaired;
}

/** Refuse a build that would upload fine and then show nothing at its share address (T17b). */
function assertBuildBoots(files: Array<[string, BuildFile]>, shareId: string): void {
  const entryKey = entryDocumentKey(shareId);

  for (const [path, file] of files) {
    if (file.isBinary) {
      continue;
    }

    if (buildObjectKey(shareId, path) === entryKey) {
      const refs = rootAbsoluteEntryRefs(file.content);

      if (refs.length > 0) {
        throw new RootAbsoluteAssetError(refs);
      }
    }

    if (/\.js$/i.test(path)) {
      const literals = unmountableRouterBasenames(file.content);

      if (literals.length > 0) {
        throw new UnmountableRouterBasenameError(literals);
      }
    }
  }
}

interface PlannedFile {
  key: string;
  path: string;
  bytes: Uint8Array;
}

/** The page every visit starts from. */
function entryDocumentKey(shareId: string): string {
  return `${buildPrefix(shareId)}/index.html`;
}

/**
 * Write the game card into the stored copy of the entry page, so a pasted link shows the game's title and
 * description. Only the copy on the share address changes; the user's project file is never touched.
 */
function withLinkPreview(
  files: Array<[string, BuildFile]>,
  shareId: string,
  card: LinkPreviewCard,
): Array<[string, BuildFile]> {
  const entryKey = entryDocumentKey(shareId);

  return files.map(([path, file]): [string, BuildFile] =>
    !file.isBinary && buildObjectKey(shareId, path) === entryKey
      ? [path, { ...file, content: addLinkPreview(file.content, card) }]
      : [path, file],
  );
}

/**
 * Everything a build writes, decided before anything is written: one bad path, a build over the caps or one
 * that cannot boot fails the publish and leaves storage as it was.
 */
function planBuild(shareId: string, dist: SerializedFileMap, card: LinkPreviewCard, context?: unknown): PlannedFile[] {
  const files = Object.entries(withoutSourceMaps(dist)).filter(
    (entry): entry is [string, BuildFile] => entry[1]?.type === 'file',
  );

  if (files.length === 0) {
    throw new UnsafeBuildPathError('the build produced no files');
  }

  assertBuildFits(files, context);

  const repaired = repairBuiltCode(files, shareId);

  assertBuildBoots(repaired, shareId);

  return withLinkPreview(repaired, shareId, card).map(([path, file]) => ({
    key: buildObjectKey(shareId, path),
    bytes: file.isBinary ? base64ToBytes(file.content) : new TextEncoder().encode(file.content),
    path,
  }));
}

/** What each touched key held before this publish: the bytes, or `null` for a key that was not there. */
type UndoLog = Map<string, Uint8Array | null>;

function sameBytes(first: Uint8Array, second: Uint8Array): boolean {
  return Buffer.compare(first, second) === 0;
}

/**
 * New files first, then files the old build also has, and the entry page last. Until a file of the old build
 * is replaced, the old game is complete, so most failures never touch it.
 */
function uploadOrder(planned: PlannedFile[], existing: ReadonlySet<string>, shareId: string): PlannedFile[] {
  const entryKey = entryDocumentKey(shareId);
  const rank = (file: PlannedFile): number => {
    if (file.key === entryKey) {
      return 2;
    }

    return existing.has(file.key) ? 1 : 0;
  };

  return [...planned].sort((first, second) => rank(first) - rank(second));
}

/** Put storage back as the undo log says. Reported, never thrown: the failed publish is the real error. */
async function undoUpload(objects: ObjectStore, undo: UndoLog, shareId: string, context?: unknown): Promise<void> {
  for (const [key, before] of undo) {
    try {
      await (before ? objects.put(key, before, contentTypeFor(key)) : objects.delete(key));
    } catch (error) {
      logger.error(`Could not undo ${key} after a failed publish: ${(error as Error)?.message}`);
      getMonitor(context).captureException(error, { scope: 'share.publish-undo', tags: { shareId } });
    }
  }
}

/** Files the old build had and the new one does not. The new game is already live, so a failure is only logged. */
async function deleteStaleFiles(objects: ObjectStore, previous: StoredObject[], written: Set<string>): Promise<void> {
  for (const stale of previous) {
    if (written.has(stale.key)) {
      continue;
    }

    try {
      await objects.delete(stale.key);
    } catch (error) {
      logger.warn(`Could not delete the replaced file ${stale.key}: ${(error as Error)?.message}`);
    }
  }
}

/**
 * Put a build at its address and save the record, as one step: when an upload or the save fails, storage goes
 * back to what it was and the old game keeps playing.
 */
async function replaceBuild<T>(
  input: { shareId: string; planned: PlannedFile[]; saveRecord: () => Promise<T> },
  context?: unknown,
): Promise<T> {
  const { shareId, planned, saveRecord } = input;
  const objects = getGameStore(context);
  const previous = await objects.list(buildPrefix(shareId));
  const existing = new Set(previous.map((object) => object.key));
  const undo: UndoLog = new Map();
  let saved: T;

  try {
    for (const file of uploadOrder(planned, existing, shareId)) {
      const before = existing.has(file.key) ? await objects.get(file.key) : null;

      if (before && sameBytes(before, file.bytes)) {
        continue;
      }

      // Recorded before the write: a put that fails half way may still have replaced the object.
      undo.set(file.key, before);
      await objects.put(file.key, file.bytes, contentTypeFor(file.path));
    }

    saved = await saveRecord();
  } catch (error) {
    await undoUpload(objects, undo, shareId, context);
    throw error;
  }

  await deleteStaleFiles(objects, previous, new Set(planned.map((file) => file.key)));

  return saved;
}

/** The last change to each game, so a publish, a takedown and a delete of one game never interleave. */
const lastChange = new Map<string, Promise<unknown>>();

async function oneChangeAtATime<T>(shareId: string, work: () => Promise<T>): Promise<T> {
  const previous = lastChange.get(shareId) ?? Promise.resolve();
  const result = previous.then(work);
  const settled = result.catch(() => undefined);

  lastChange.set(shareId, settled);

  try {
    return await result;
  } finally {
    if (lastChange.get(shareId) === settled) {
      lastChange.delete(shareId);
    }
  }
}

const UNTITLED_GAME = 'Untitled game';

function cleanText(text: string | undefined, maxLength: number): string | undefined {
  return text?.trim().slice(0, maxLength) || undefined;
}

/** What the owner changed, for {@link galleryStatusAfter}. */
interface GalleryChange {
  /** Public (`true`) or Private (`false`); absent keeps the owner's last choice, or Private for a new build. */
  submitToGallery?: boolean;

  /** A new build: a new game or a new version. */
  isNewBuild: boolean;

  /** The title or the description changed. */
  contentChanged: boolean;
}

/**
 * The Gallery state after the owner shared a build or edited the card (D15, D17).
 *
 * Private is always `none`: online and never in the public list. Public is `pending` for a new game, a new
 * version, or a game that was private, because staff review what the public list shows. On a card edit an
 * approved game goes back to review when its title or description changed; otherwise every state is kept, so
 * a rejected game asks again only with a new version. Adding or removing the repository address changes
 * nothing.
 */
function galleryStatusAfter(game: PublishedGame | undefined, change: GalleryChange): GalleryStatus {
  const current = game?.galleryStatus ?? 'none';
  const lastChoiceWasPublic = !change.isNewBuild && current !== 'none';
  const isPublic = change.submitToGallery ?? lastChoiceWasPublic;

  if (!isPublic) {
    return 'none';
  }

  if (change.isNewBuild || current === 'none') {
    return 'pending';
  }

  if (current === 'approved' && change.contentChanged) {
    return 'pending';
  }

  return current;
}

/** The card fields of a publish or an edit, ready to store. */
function cardAfter(game: PublishedGame | undefined, card: GameCardInput) {
  const title = cleanText(card.title, MAX_GAME_TITLE_LENGTH) ?? game?.title ?? UNTITLED_GAME;

  return {
    title,
    description:
      card.description === undefined ? game?.description : cleanText(card.description, MAX_GAME_DESCRIPTION_LENGTH),

    /*
     * Re-derived with the title. Safe, because the slug carries no identity: the previous URL still resolves
     * through the trailing share id, so nobody's pasted link breaks when this changes.
     */
    slug: slugifyForHost(title),
    repositoryUrl: card.repositoryUrl === undefined ? game?.repositoryUrl : (card.repositoryUrl ?? undefined),
  };
}

/**
 * Publish a build as a new game, or as the next version of one the caller owns.
 *
 * Only the build and the card are stored. Updating keeps the share id — the link a user already sent to their
 * friends must keep working and must show the new version.
 *
 * @throws {GameRemovedError} When staff took the game down.
 */
export async function publishBuild(input: PublishInput, context?: unknown): Promise<PublishResult> {
  const shareId = input.game?.shareId ?? generateShareId();
  const soloLaunch = input.soloLaunch ?? false;
  const games = getPublishedGameStore(context);

  /*
   * Planned inside the lock: the stored entry page carries the card it is saved with, so the title a pasted
   * link shows is the title of the record written beside it.
   */
  return oneChangeAtATime(shareId, async () => {
    const current = input.game && (await requireLiveGame(shareId, context));
    const card = cardAfter(current, input);
    const planned = planBuild(shareId, input.dist, card, context);
    const buildBytes = planned.reduce((total, file) => total + file.bytes.byteLength, 0);
    const facts = {
      ...card,
      soloLaunch,
      buildBytes,
      galleryStatus: galleryStatusAfter(current, {
        submitToGallery: input.submitToGallery,
        isNewBuild: true,
        contentChanged: true,
      }),
    };

    const game = await replaceBuild(
      {
        shareId,
        planned,
        saveRecord: async () =>
          current
            ? assertNotRemoved(await games.update(shareId, facts))
            : games.create({ shareId, userId: input.userId, ...facts }),
      },
      context,
    );

    logger.info(`Published ${shareId}: ${planned.length} files, ${buildBytes} bytes`);

    return { game, fileCount: planned.length };
  });
}

/**
 * Change a game's card without a new build.
 * @throws {GameRemovedError} When staff took the game down.
 */
export async function updateGameCard(
  game: PublishedGame,
  card: GameCardInput,
  context?: unknown,
): Promise<PublishedGame> {
  return oneChangeAtATime(game.shareId, async () => {
    const current = await requireLiveGame(game.shareId, context);
    const next = cardAfter(current, card);
    const contentChanged = next.title !== current.title || next.description !== current.description;
    const galleryStatus = galleryStatusAfter(current, {
      submitToGallery: card.submitToGallery,
      isNewBuild: false,
      contentChanged,
    });

    return assertNotRemoved(await getPublishedGameStore(context).update(game.shareId, { ...next, galleryStatus }));
  });
}

/** The game as it is now: it may have changed since the caller read it. */
async function requireLiveGame(shareId: string, context?: unknown): Promise<PublishedGame> {
  const current = await getPublishedGameStore(context).get(shareId);

  if (!current) {
    throw new NotFoundError('That game does not exist.');
  }

  return assertNotRemoved(current);
}

/** The store answers `null` for a game it will not change, and a removed one carries `removedAt`. */
function assertNotRemoved(game: PublishedGame | null): PublishedGame {
  if (!game || game.removedAt) {
    throw new GameRemovedError();
  }

  return game;
}

/**
 * Delete every file of a game, then clear CloudFront's copies of them (D12). Only a takedown clears the cache:
 * an update needs none, because hashed files get new names and the rest are checked again within a second.
 */
async function deleteBuildFiles(shareId: string, context?: unknown): Promise<void> {
  const objects = getGameStore(context);

  for (const object of await objects.list(buildPrefix(shareId))) {
    await objects.delete(object.key);
  }

  await clearGameCache(shareId, context);
}

/**
 * The owner takes a game offline: the files go, then the record, and the link never works again.
 *
 * A game staff removed keeps its record, so deleting it is not a way to publish it again.
 */
export async function takeGameOffline(shareId: string, context?: unknown): Promise<void> {
  await oneChangeAtATime(shareId, async () => {
    const games = getPublishedGameStore(context);
    const game = await games.get(shareId);

    // Files first: the share id is the only way to find them.
    await deleteBuildFiles(shareId, context);

    if (game && !game.removedAt) {
      await closeReportsForGame(shareId, context);
      await games.delete(shareId);
      logger.info(`${shareId} was taken offline by its owner`);
    }
  });
}

/**
 * Staff take a game down for good: it stops being served, its files are deleted and its open reports are
 * closed. The record stays with `removedAt` set, so the owner cannot publish to it again. Safe to repeat.
 *
 * The caller checks that this is an admin.
 * @returns The removed game, or `null` when there is no such game.
 */
export async function removeGameByStaff(shareId: string, context?: unknown): Promise<PublishedGame | null> {
  return oneChangeAtATime(shareId, async () => {
    // Marked first, unlike the owner's delete: the game must be gone even if a file will not delete.
    const game = await getPublishedGameStore(context).markRemoved(shareId);

    if (!game) {
      return null;
    }

    await deleteBuildFiles(shareId, context);
    await closeReportsForGame(shareId, context);
    logger.info(`${shareId} was removed by staff`);

    return game;
  });
}

/** Delete every game of an account that is being deleted, staff-removed ones included. */
export async function deleteGamesOfUser(userId: string, context?: unknown): Promise<number> {
  const games = getPublishedGameStore(context);
  const owned = await games.listByOwner(userId);

  for (const { shareId } of owned) {
    await oneChangeAtATime(shareId, async () => {
      await deleteBuildFiles(shareId, context);
      await closeReportsForGame(shareId, context);
      await games.delete(shareId);
    });
  }

  return owned.length;
}

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  wasm: 'application/wasm',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  bin: 'application/octet-stream',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  ktx2: 'image/ktx2',
  dds: 'image/vnd-ms.dds',
  env: 'application/octet-stream',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
};

/**
 * Content type by extension.
 *
 * `.wasm` and `.glb` matter more than they look: Babylon streams both, and a wrong type on the WASM
 * (Havok physics) makes the browser refuse to compile it — the game loads and then simply never
 * simulates. Unknown types fall back to a byte stream rather than guessing.
 */
export function contentTypeFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';

  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}
