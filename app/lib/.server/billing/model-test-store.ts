/**
 * Admin test-render records per gateway (SPEC §4.16, §8f.7, `data-driven-media-model-catalogue` P5).
 *
 * A model a promoted list adds — or a known id moved to another wire family — stays hidden until an
 * admin test render of that id with that family passes (`resolveMediaCatalogue`'s "tested" rule). The
 * outcomes live beside the gateway's price list, on the same `ObjectStore`, at
 * `pricing/<slug>-market/model-tests.json`, shaped `{ [modelId]: ModelTestRecord }`.
 *
 * Reads are cached for 60 seconds per gateway, like the price list (`market-price-store.ts`), so a
 * quote never waits on storage twice a minute. A write refreshes the cache at once, so the admin who
 * just ran a test sees its model appear without waiting out the TTL.
 *
 * Records are re-checked on read: bytes at rest are not trusted to still be records, and a malformed
 * entry is dropped (its model simply counts as untested) rather than failing the whole file.
 */
import { createScopedLogger } from '~/utils/logger';
import type { ObjectStore } from '~/lib/.server/storage';
import { getObjectStore } from '~/lib/.server/storage';
import type { MediaGateway, ModelTestRecord, ModelTestRecords } from '~/lib/media/media-catalogue-types';
import { isWireFamilyId } from '~/lib/media/wire-families';

const logger = createScopedLogger('model-test-store');

/** How long loaded records are trusted before the next read goes back to storage. */
const CACHE_TTL_MS = 60_000;

/** The storage slug per gateway — the same folder its price list lives in. */
const STORE_SLUG: Readonly<Record<MediaGateway, string>> = {
  KIE: 'kie',
  FAL: 'fal',
};

/** One gateway's cached records and when they were loaded. */
interface CachedRecords {
  records: ModelTestRecords;
  loadedAt: number;
}

/** One cache slot per gateway — never shared, or one gateway's tests would unlock another's models. */
const caches = new Map<MediaGateway, CachedRecords>();

/** Writes per gateway, chained so two concurrent records cannot overwrite each other's read-modify-write. */
const writeChains = new Map<MediaGateway, Promise<unknown>>();

/** The storage key of a gateway's test records. */
export function modelTestsKey(provider: MediaGateway): string {
  return `pricing/${STORE_SLUG[provider]}-market/model-tests.json`;
}

/** A plain JSON object (not an array, not null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when an untrusted value has every field of a `ModelTestRecord`, correctly typed. */
export function isModelTestRecord(value: unknown): value is ModelTestRecord {
  return (
    isPlainObject(value) &&
    isWireFamilyId(value.family) &&
    typeof value.passed === 'boolean' &&
    typeof value.testedAt === 'string' &&
    typeof value.vendorMessage === 'string' &&
    (value.outputUrl === null || typeof value.outputUrl === 'string') &&
    typeof value.usd === 'number' &&
    Number.isFinite(value.usd) &&
    value.usd >= 0
  );
}

/** Parse stored bytes into records, dropping (and logging) any entry that is not a valid record. */
function parseRecords(provider: MediaGateway, bytes: Uint8Array | null): Record<string, ModelTestRecord> {
  if (!bytes) {
    return {};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    logger.warn(`${provider} model-test records are not JSON; every promoted-only model counts as untested.`);
    return {};
  }

  if (!isPlainObject(parsed)) {
    return {};
  }

  const records: Record<string, ModelTestRecord> = {};

  for (const [modelId, record] of Object.entries(parsed)) {
    if (isModelTestRecord(record)) {
      records[modelId] = record;
    } else {
      logger.warn(`Dropping a malformed ${provider} model-test record for "${modelId}".`);
    }
  }

  return records;
}

/** Read a gateway's records straight from storage, bypassing the cache. */
async function loadRecords(store: ObjectStore, provider: MediaGateway): Promise<Record<string, ModelTestRecord>> {
  return parseRecords(provider, await store.get(modelTestsKey(provider)));
}

/**
 * A gateway's test records, from the 60-second cache or storage.
 *
 * Never throws: an unreadable store answers with no records (every promoted-only model stays hidden,
 * the safe direction — the baked models never depend on a record) and is cached like a success, so a
 * broken store is not re-probed on every quote.
 *
 * @param provider - The gateway whose records to read.
 * @param context - The request context the object store is resolved from.
 */
export async function readModelTests(provider: MediaGateway, context?: unknown): Promise<ModelTestRecords> {
  const cached = caches.get(provider);

  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
    return cached.records;
  }

  let records: ModelTestRecords = {};

  try {
    records = await loadRecords(getObjectStore(context), provider);
  } catch (error) {
    logger.warn(`Could not read the ${provider} model-test records; none apply: ${(error as Error).message}`);
  }

  caches.set(provider, { records, loadedAt: Date.now() });

  return records;
}

/**
 * Record the outcome of one admin test render, replacing any earlier record for that model, and
 * refresh the cache.
 *
 * Read-modify-write against storage (never against the cache, which may be up to a minute old), and
 * serialised per gateway in this process so two tests finishing together both land.
 *
 * @param provider - The gateway the render ran on.
 * @param modelId - The price-list id that was tested.
 * @param record - The outcome.
 * @param context - The request context the object store is resolved from.
 * @returns Every record of the gateway after the write.
 * @throws When the record is malformed or storage refuses the write — the admin must see that.
 */
export async function recordModelTest(
  provider: MediaGateway,
  modelId: string,
  record: ModelTestRecord,
  context?: unknown,
): Promise<ModelTestRecords> {
  if (!modelId.trim() || !isModelTestRecord(record)) {
    throw new Error(`Refusing to store a malformed ${provider} model-test record for "${modelId}".`);
  }

  const previous = writeChains.get(provider) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(() => writeRecord(provider, modelId.trim(), record, context));

  writeChains.set(provider, write);

  return write;
}

/** The serialised body of `recordModelTest`. */
async function writeRecord(
  provider: MediaGateway,
  modelId: string,
  record: ModelTestRecord,
  context: unknown,
): Promise<ModelTestRecords> {
  const store = getObjectStore(context);
  const records = { ...(await loadRecords(store, provider)), [modelId]: record };

  await store.put(
    modelTestsKey(provider),
    new TextEncoder().encode(JSON.stringify(records, null, 2)),
    'application/json',
  );

  caches.set(provider, { records, loadedAt: Date.now() });
  logger.info(
    `Recorded a ${record.passed ? 'passing' : 'failing'} ${provider} test render of "${modelId}" (${record.family}).`,
  );

  return records;
}

/** Tests only: forget the cached records (every gateway when none is named). */
export function invalidateModelTestsCache(provider?: MediaGateway): void {
  if (provider) {
    caches.delete(provider);
  } else {
    caches.clear();
  }
}
