/**
 * Where shared games live: the codewrx.games service (SPEC §4.8, spec/hosting.md, plan D7–D13).
 *
 * codewrx.games is a hosting service of its own, in its own AWS account: one private S3 bucket and one
 * CloudFront distribution in front of it (`infra/codewrx-games/`). The App Builder is a customer of it. It
 * sends a finished build there once, when a game is shared, and no player ever reaches the App Builder.
 *
 * This is the ONLY module that knows where games are stored. Everything else asks {@link getGameStore}.
 *
 * - **Five settings, all or none (D8).** `GAMES_S3_BUCKET`, `GAMES_S3_REGION`, `GAMES_S3_ACCESS_KEY_ID`,
 *   `GAMES_S3_SECRET_ACCESS_KEY` and `GAMES_CLOUDFRONT_DISTRIBUTION_ID`. They never fall back to `S3_BUCKET`
 *   or the `AWS_*` keys: those are the App Builder's own account, and a game must never land there.
 * - **Stored ready to serve (D11).** CloudFront reads the bucket directly, so each file carries its content
 *   type, its caching rule and, for text and `.wasm`, its gzip encoding. CloudFront compresses nothing over
 *   10 MB, and a BabylonJS bundle is bigger than that.
 * - **The cache is cleared only when a game is taken down (D12).** An update needs no clearing: hashed files
 *   get new names, and every other file is checked again within a second.
 */
import { env, NotConfiguredError } from '~/lib/.server/env';
import { getMonitor } from '~/lib/.server/monitoring';
import { isProductionServer } from '~/lib/.server/platform-urls';
import { getObjectStore, S3ObjectStore, type ObjectStore, type StoredObject } from '~/lib/.server/storage';
import type { ObjectDelivery } from '~/lib/.server/storage/store';
import { createScopedLogger } from '~/utils/logger';
import { cacheControlFor } from './serve';

const logger = createScopedLogger('game-host');

/** The five settings of the codewrx.games service, in the order an operator reads them. */
export const GAME_HOST_SETTINGS = [
  'GAMES_S3_BUCKET',
  'GAMES_S3_REGION',
  'GAMES_S3_ACCESS_KEY_ID',
  'GAMES_S3_SECRET_ACCESS_KEY',
  'GAMES_CLOUDFRONT_DISTRIBUTION_ID',
] as const;

type GameHostSetting = (typeof GAME_HOST_SETTINGS)[number];

/** The service's settings, all five present. */
interface GameHostConfig {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  distributionId: string;
}

/** What the health report says on a live server that has none of the five settings yet. */
export const GAME_HOST_NOT_SET_UP = 'codewrx.games is not set up';

/** File endings stored gzipped: text, and `.wasm`, which compresses as well as text does. */
const COMPRESSED_ENDINGS: ReadonlySet<string> = new Set([
  'html',
  'js',
  'mjs',
  'css',
  'json',
  'webmanifest',
  'svg',
  'gltf',
  'txt',
  'wasm',
]);

/** A name holding `.gz.` (`scene.gz.gltf`) is compressed already, by the exporter that wrote it. */
const PRECOMPRESSED_MARK = '.gz.';

/** The header value for gzipped bytes. */
const GZIP_ENCODING = 'gzip';

/** How many times a cache clear is tried before monitoring hears of it. */
const CACHE_CLEAR_ATTEMPTS = 3;

/** The pause before the second try, doubled before the third, in milliseconds. */
const CACHE_CLEAR_RETRY_DELAY_MS = 200;

/** CloudFront is a global service; its API answers in this region. */
const CLOUDFRONT_API_REGION = 'us-east-1';

/**
 * Reads the five settings, trimmed, by name.
 * @param context The request's context, for the server's settings.
 * @returns Each setting's value, or `undefined` when it is empty or missing.
 */
function readSettings(context: unknown): Record<GameHostSetting, string | undefined> {
  const values = {} as Record<GameHostSetting, string | undefined>;

  for (const name of GAME_HOST_SETTINGS) {
    values[name] = env(context, name)?.trim() || undefined;
  }

  return values;
}

/**
 * The service's settings when all five are there, `null` when none are.
 * @param context The request's context.
 * @throws {NotConfiguredError} When some but not all are set, naming every one that is missing.
 */
function readGameHostConfig(context: unknown): GameHostConfig | null {
  const values = readSettings(context);
  const missing = GAME_HOST_SETTINGS.filter((name) => values[name] === undefined);

  if (missing.length === GAME_HOST_SETTINGS.length) {
    return null;
  }

  if (missing.length > 0) {
    throw new NotConfiguredError(
      `The codewrx.games service (missing ${missing.join(', ')})`,
      'Its five GAMES_* settings go together: set all of them from the service you created ' +
        '(infra/codewrx-games/README.md), or none of them to leave Share off on a live server.',
    );
  }

  return {
    bucket: values.GAMES_S3_BUCKET as string,
    region: values.GAMES_S3_REGION as string,
    accessKeyId: values.GAMES_S3_ACCESS_KEY_ID as string,
    secretAccessKey: values.GAMES_S3_SECRET_ACCESS_KEY as string,
    distributionId: values.GAMES_CLOUDFRONT_DISTRIBUTION_ID as string,
  };
}

/**
 * Checks the settings of the codewrx.games service. Called when the server starts and on every production request.
 *
 * Having none of them is not an error: on a live server it means the service is not set up yet, and Share is
 * simply not offered; in development games stay in the local folder.
 * @param context The request's context.
 * @throws {NotConfiguredError} When some but not all of the five are set. Names every setting that is missing.
 */
export function assertGameHostSettings(context?: unknown): void {
  readGameHostConfig(context);
}

/**
 * Whether all five settings of the codewrx.games service are there. Some of them counts as no: that server
 * refuses to start anyway (`assertGameHostSettings`).
 * @param context The request's context.
 * @returns `true` when games go to the codewrx.games bucket.
 */
export function isGameHostConfigured(context?: unknown): boolean {
  try {
    return readGameHostConfig(context) !== null;
  } catch {
    return false;
  }
}

/**
 * Whether a file is stored gzipped by the hosted store, judged from its name alone, so `get` can undo it.
 * @param key The object key or file path.
 * @returns `true` for the text endings and `.wasm`, unless the name says it is compressed already.
 */
function isCompressedOnUpload(key: string): boolean {
  if (isPrecompressed(key)) {
    return false;
  }

  const ending = key.split('.').pop()?.toLowerCase() ?? '';

  return COMPRESSED_ENDINGS.has(ending);
}

/**
 * Whether a file arrived gzipped already: its name holds `.gz.` (`scene.gz.gltf`). It is stored as it is and
 * served with `Content-Encoding: gzip`, on codewrx.games and by the development server alike.
 * @param key The object key or file path.
 * @returns `true` for a precompressed file.
 */
export function isPrecompressed(key: string): boolean {
  return key.includes(PRECOMPRESSED_MARK);
}

/**
 * Runs bytes through a Web compression stream. The Web API, not `node:zlib`, so it is the same code on the
 * development server and in the production runtime.
 * @param bytes The input.
 * @param transform A `CompressionStream` or a `DecompressionStream`.
 * @returns The transformed bytes.
 */
async function pipeBytes(bytes: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const output = new Blob([bytes]).stream().pipeThrough(transform);

  return new Uint8Array(await new Response(output).arrayBuffer());
}

/**
 * The codewrx.games bucket as an `ObjectStore`, storing every file ready for CloudFront to serve (D11).
 *
 * `put` gzips text and `.wasm` and saves the encoding, the content type and the caching rule with the file.
 * `get` gives back exactly the bytes that were put, so the undo of a failed share and its "unchanged" check
 * compare like with like.
 */
class HostedGameStore implements ObjectStore {
  readonly backend: ObjectStore['backend'];

  private readonly _bucket: ObjectStore;

  /**
   * @param bucket The store that reaches the codewrx.games bucket.
   */
  constructor(bucket: ObjectStore) {
    this._bucket = bucket;
    this.backend = bucket.backend;
  }

  /**
   * Stores a build file ready to serve. The caller's delivery headers are replaced by the hosting rules.
   * @param key Where it is stored, `builds/<shareId>/…`.
   * @param bytes The file as the build produced it.
   * @param contentType Its `Content-Type`.
   */
  async put(key: string, bytes: Uint8Array, contentType?: string): Promise<void> {
    const compress = isCompressedOnUpload(key);
    const body = compress ? await pipeBytes(bytes, new CompressionStream('gzip')) : bytes;
    const delivery: ObjectDelivery = {
      cacheControl: cacheControlFor(key),
      ...(compress || isPrecompressed(key) ? { contentEncoding: GZIP_ENCODING } : {}),
    };

    await this._bucket.put(key, body, contentType, delivery);
  }

  /**
   * The bytes that were put, decompressed again when the store compressed them.
   * @param key The object key.
   * @returns The bytes, or `null` when there is no such object.
   */
  async get(key: string): Promise<Uint8Array | null> {
    const stored = await this._bucket.get(key);

    if (!stored || !isCompressedOnUpload(key)) {
      return stored;
    }

    return pipeBytes(stored, new DecompressionStream('gzip'));
  }

  /**
   * Deletes one object.
   * @param key The object key.
   */
  delete(key: string): Promise<void> {
    return this._bucket.delete(key);
  }

  /**
   * Lists the objects under a prefix.
   * @param prefix The key prefix, such as `builds/<shareId>`.
   * @returns Every object under it.
   */
  list(prefix: string): Promise<StoredObject[]> {
    return this._bucket.list(prefix);
  }
}

/** The hosted store made for one set of settings, so the S3 client is made once, not per request. */
let hostedStore: { signature: string; store: ObjectStore } | undefined;

/** The CloudFront client made for one set of settings. */
let cloudFrontClient:
  | { signature: string; client: Promise<import('@aws-sdk/client-cloudfront').CloudFrontClient> }
  | undefined;

/**
 * A key for "the same settings", so a cached client is never reused with other keys.
 * @param config The service's settings.
 * @returns A string that changes when any setting changes.
 */
function settingsSignature(config: GameHostConfig): string {
  return [config.bucket, config.region, config.accessKeyId, config.secretAccessKey, config.distributionId].join('\n');
}

/**
 * Where shared games are stored: the codewrx.games bucket, or the local folder in development.
 *
 * - All five settings: the codewrx.games bucket, reached with those keys and nothing else (D8).
 * - None, in development: the App Builder's own store (`getObjectStore`), the local folder unless `S3_BUCKET` is set.
 * - None, on a live server: refused. Share is not offered there, so only a request sent anyway gets here.
 * @param context The request's context.
 * @returns The store to read and write `builds/<shareId>/…` in.
 * @throws {NotConfiguredError} On a live server without the service, or with some but not all of its settings.
 */
export function getGameStore(context?: unknown): ObjectStore {
  const config = readGameHostConfig(context);

  if (!config) {
    if (isProductionServer(context)) {
      throw new NotConfiguredError(
        'Sharing on codewrx.games',
        'This server has no codewrx.games settings yet. You can still deploy your game to your own hosting.',
      );
    }

    return getObjectStore(context);
  }

  const signature = settingsSignature(config);

  if (hostedStore?.signature !== signature) {
    logger.info(`Shared games: codewrx.games bucket "${config.bucket}" (${config.region})`);
    hostedStore = {
      signature,
      store: new HostedGameStore(
        new S3ObjectStore({
          bucket: config.bucket,
          region: config.region,
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        }),
      ),
    };
  }

  return hostedStore.store;
}

/**
 * The CloudFront client for the service's distribution, made once per set of settings.
 * @param config The service's settings.
 * @returns The client, with the service's own keys.
 */
function getCloudFrontClient(config: GameHostConfig): Promise<import('@aws-sdk/client-cloudfront').CloudFrontClient> {
  const signature = settingsSignature(config);

  if (cloudFrontClient?.signature !== signature) {
    cloudFrontClient = {
      signature,
      client: import('@aws-sdk/client-cloudfront').then(
        (sdk) =>
          new sdk.CloudFrontClient({
            region: CLOUDFRONT_API_REGION,
            credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
          }),
      ),
    };
  }

  return cloudFrontClient.client;
}

/**
 * Waits before the next try.
 * @param milliseconds How long.
 */
function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Asks CloudFront once to forget every copy of one game's files.
 * @param config The service's settings.
 * @param shareId The game.
 */
async function requestInvalidation(config: GameHostConfig, shareId: string): Promise<void> {
  const [client, sdk] = await Promise.all([getCloudFrontClient(config), import('@aws-sdk/client-cloudfront')]);

  await client.send(
    new sdk.CreateInvalidationCommand({
      DistributionId: config.distributionId,
      InvalidationBatch: {
        // Unique per request: CloudFront treats a repeated reference as the same invalidation.
        CallerReference: `${shareId}-${Date.now()}`,
        Paths: { Quantity: 1, Items: [`/builds/${shareId}/*`] },
      },
    }),
  );
}

/**
 * Removes a game's files from CloudFront's copies, after they were deleted from the bucket (D12).
 *
 * It never throws: the files are already deleted, so the takedown has happened either way; only the hashed files
 * CloudFront keeps for a year could still be fetched by someone who knows their names. A failure is reported to
 * monitoring after three tries. Without the service (development) it does nothing.
 * @param shareId The game that was taken down.
 * @param context The request's context.
 */
export async function clearGameCache(shareId: string, context?: unknown): Promise<void> {
  const config = isGameHostConfigured(context) ? readGameHostConfig(context) : null;

  if (!config) {
    return;
  }

  let lastError: unknown;

  for (let attempt = 1; attempt <= CACHE_CLEAR_ATTEMPTS; attempt++) {
    try {
      await requestInvalidation(config, shareId);

      return;
    } catch (error) {
      lastError = error;

      if (attempt < CACHE_CLEAR_ATTEMPTS) {
        await pause(CACHE_CLEAR_RETRY_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  }

  logger.error(`Could not clear the cache of ${shareId}: ${(lastError as Error)?.message}`);
  getMonitor(context).captureException(lastError, { scope: 'share.cache-clear', tags: { shareId } });
}
