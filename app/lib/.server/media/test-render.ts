/**
 * Admin TEST RENDERS on the real gateway, paid by the platform (SPEC §4.16, §8f.7; spec FR14, D4, OQ3;
 * `data-driven-media-model-catalogue` T10).
 *
 * A model a promoted (or draft) price list adds stays hidden from users until one render of it, sent
 * with its declared wire family, succeeds on the real gateway. This module runs that render:
 *
 *  1. `previewTestRender` — resolves the model from the draft list (or the active one) IGNORING ONLY THE
 *     TESTED GATE (a retired, unpriced or field-less model is still refused), enumerates the option sets
 *     the model offers, prices each through the real quote door (`quoteMediaRequest`, against the draft
 *     list) and returns the cheapest — so the admin sees the price before anything is spent.
 *  2. `startTestRender` — re-plans the same render, builds its body through the SAME family builder a user
 *     render uses (`buildProviderPayload`) and sends it to the gateway. There is NO ledger entry, NO
 *     generations row and NO `med_*` task record: the platform pays (OQ3). The in-flight state is kept in
 *     the object store under `pricing/<slug>-market/test-renders/<taskId>.json`, so the admin's 3-second
 *     polling survives a process restart and a client cannot forge the price or the model it polls.
 *  3. `pollTestRender` — asks the gateway through the provider's own poll. On a terminal state it records
 *     the outcome with `recordModelTest` (pass or fail, the vendor's message, the file, the USD) and only a
 *     PASS makes the model visible (`resolveMediaCatalogue` reads the record).
 *
 * The usage report counts the platform's spend from the recorded tests (`loadPlatformTestRenderRecords`).
 */
import { createScopedLogger } from '~/utils/logger';
import { NotConfiguredError } from '~/lib/.server/env';
import { mediaBaseUrlFor, mediaKeyEnvFor, mediaKeyFor } from '~/lib/.server/agent/config';
import { getObjectStore } from '~/lib/.server/storage';
import { ensureMarketPrices } from '~/lib/.server/billing/market-price-store';
import { findMediaModel, validateMarketPriceList, type MarketPriceList } from '~/lib/.server/billing/market-prices';
import { modelTestsKey, readModelTests, recordModelTest } from '~/lib/.server/billing/model-test-store';
import {
  checkMediaRequest,
  findCatalogueModel,
  resolveMediaCatalogue,
  type CatalogueModel,
  type MediaCatalogue,
} from '~/lib/media/media-catalogue';
import type {
  MediaGateway,
  MediaOptionValue,
  MediaRole,
  ModelTestRecord,
  ModelTestRecords,
  WireEndpoint,
} from '~/lib/media/media-catalogue-types';
import { priceKeyFor, sameOptionValue, wireFamilyFor, type WireFamilyId } from '~/lib/media/wire-families';
import { classifyCreateFailure } from './create-failure';
import { dispatchMediaCreate } from './dispatch';
import { mediaProviderFor, type MediaProvider, type MediaTaskState } from './provider';
import {
  buildProviderPayload,
  MediaRefusedError,
  quoteMediaRequest,
  type MediaQuote,
  type MediaRequest,
} from './service';

const logger = createScopedLogger('media-test-render');

/** Both gateways, in the order the usage report reads their records. */
const MEDIA_GATEWAYS: readonly MediaGateway[] = ['KIE', 'FAL'];

/**
 * The prompt each role's test render is sent with. Short and plain on purpose: speech is priced per
 * character of what it speaks, and an image prompt must not hint at transparency (a "logo" or "sprite"
 * would change the delivery decision and with it the model or the price).
 */
const TEST_PROMPTS: Readonly<Record<MediaRole, string>> = {
  image: 'A single red apple on a plain white table, soft daylight.',
  video: 'A red ball rolls slowly across a white table.',
  'google-video': 'A red ball rolls slowly across a white table.',
  speech: 'Test render.',
  'sound-effect': 'A single knock on a wooden door.',
  music: 'A short, calm piano melody.',
  cutout: '',
};

/** The request option that holds a clip length; it travels as the request's own `durationSeconds`. */
const DURATION_KEY = 'durationSeconds';

/** The most option sets one preview prices — a guard against a malformed offer list, never reached by a real one. */
const MAX_PRICED_OPTION_SETS = 2_000;

/** How long a render may stay pending before the test is recorded as failed (30 minutes). */
const TEST_RENDER_TIMEOUT_MS = 30 * 60 * 1000;

/** The shape of a test-render id: it becomes part of a storage key, so nothing else is accepted. */
const TEST_RENDER_ID = /^tst_[a-z0-9]+_[a-z0-9]+$/;

/** The cheapest priced render of a model — what the admin is shown before it runs. */
export interface TestRenderPreview {
  /** The price-list id that will be tested (an alias resolves to it). */
  modelId: string;

  /** The price row's label. */
  label: string;

  /** What the model is used for. */
  role: MediaRole;

  /** The wire family the body is built with — the family a passing test unlocks. */
  family: WireFamilyId;

  /** The endpoint the task is created and polled on. */
  endpoint: WireEndpoint;

  /** The prompt (for speech, the words) the render is sent with. */
  prompt: string;

  /** The option set the render is priced and sent with (the quote's normalised options). */
  options: Record<string, MediaOptionValue>;

  /** The clip length in seconds, when the model takes one. */
  durationSeconds?: number;

  /** What the render costs the platform, in USD. */
  usd: number;
}

/** A running test render, as the admin's client holds it between polls. */
export interface TestRenderHandle {
  /** This test render's own id (`tst_…`) — what `pollTestRender` is asked about. */
  taskId: string;

  /** The gateway it runs on. */
  provider: MediaGateway;

  /** The endpoint it was created on. */
  endpoint: WireEndpoint;

  /** The price-list id under test. */
  modelId: string;

  /** The wire family it was sent with. */
  family: WireFamilyId;

  /** What it costs the platform, in USD. */
  usd: number;

  /** ISO time it was sent. */
  startedAt: string;
}

/** What one poll answers: still running, or finished with the record it stored. */
export type TestRenderPollResult =
  | { state: 'running'; taskId: string }
  | { state: 'finished'; taskId: string; modelId: string; record: ModelTestRecord };

/** The stored in-flight state of one test render. */
interface StoredTestRender extends TestRenderHandle {
  /** The gateway's own task id (fal's is a queue URL), or null when the create was refused. */
  providerTaskId: string | null;

  /** The outcome, once recorded — a later poll answers it without asking the gateway again. */
  record?: ModelTestRecord;
}

/** Everything a test render is planned from: the chosen request, its quote and the catalogue that built it. */
interface TestRenderPlan {
  /** What the admin is shown. */
  preview: TestRenderPreview;

  /** The model's catalogue entry (from the test catalogue). */
  entry: CatalogueModel;

  /** The cheapest priced request. */
  request: MediaRequest;

  /** Its quote — the options and length the body is built from. */
  quote: MediaQuote;

  /** The catalogue the model is visible in for this render (the draft list, tested gate lifted for this id). */
  catalogue: MediaCatalogue;
}

/**
 * The cheapest priced render of a model, without sending anything.
 *
 * @param provider - The gateway the model is priced on.
 * @param modelId - The price-list id (or an alias) to test.
 * @param draftList - The draft price list the model comes from, or null for the active list.
 * @param context - The request context (object store, billing config, callback URL).
 * @returns The model, the option set, the length and the USD the platform would pay.
 * @throws {MediaRefusedError} When the model cannot be test-rendered (unknown, retired, unpriced, no
 *   catalogue fields, the cut-out pass) or none of its offered option sets can be priced.
 */
export async function previewTestRender(
  provider: MediaGateway,
  modelId: string,
  draftList: MarketPriceList | null | undefined,
  context?: unknown,
): Promise<TestRenderPreview> {
  return (await planTestRender(provider, modelId, draftList, context)).preview;
}

/**
 * Send the cheapest priced render of a model to the real gateway, paid by the platform: no ledger entry,
 * no generations row, no user task record.
 *
 * A create the gateway REFUSES is itself a test outcome — the body this family builds is not one the
 * vendor accepts — so it is recorded as a failure at once (USD 0: nothing ran) and the handle's first poll
 * answers it. A create that may or may not have reached the gateway (a timeout) records nothing and throws.
 *
 * @param provider - The gateway to render on.
 * @param modelId - The price-list id (or an alias) to test.
 * @param draftList - The draft price list the model comes from, or null for the active list.
 * @param context - The request context.
 * @param gateway - The client to send through; defaults to the gateway's platform client (`testRenderGateway`).
 * @returns The handle the admin polls with.
 * @throws {MediaRefusedError} As `previewTestRender`, or when the create's outcome is unknown.
 * @throws {NotConfiguredError} When the gateway has no platform key.
 */
export async function startTestRender(
  provider: MediaGateway,
  modelId: string,
  draftList: MarketPriceList | null | undefined,
  context?: unknown,
  gateway: MediaProvider = testRenderGateway(provider, context),
): Promise<TestRenderHandle> {
  const plan = await planTestRender(provider, modelId, draftList, context);
  const { preview, entry, request, quote, catalogue } = plan;
  const payload = buildProviderPayload(
    quote.model,
    { ...request, options: quote.options, durationSeconds: quote.durationSeconds ?? request.durationSeconds },
    quote.delivery,
    provider,
    catalogue,
  );
  const taskId = newTestRenderId();
  const handle: TestRenderHandle = {
    taskId,
    provider,
    endpoint: entry.endpoint,
    modelId: preview.modelId,
    family: preview.family,
    usd: preview.usd,
    startedAt: new Date().toISOString(),
  };

  let providerTaskId: string;

  try {
    providerTaskId = await dispatchMediaCreate(taskId, () =>
      gateway.create({ endpoint: entry.endpoint, model: quote.model, payload }),
    );
  } catch (error) {
    return refusedCreate(handle, error, context);
  }

  await saveTestRender({ ...handle, providerTaskId }, context);
  logger.info(`Test render ${taskId} started: ${provider} "${preview.modelId}" (${preview.family}), $${preview.usd}`);

  return handle;
}

/**
 * Ask the gateway how a test render is doing, and record the outcome once it is terminal.
 *
 * Only the handle's `taskId` is read: the model, family and price come from the stored state, so a
 * client cannot record a test for a model it did not render. A flaky poll stays running; a render still
 * pending after `TEST_RENDER_TIMEOUT_MS` is recorded as failed.
 *
 * @param provider - The gateway the render runs on (must match the stored render).
 * @param handle - The handle `startTestRender` returned (its `taskId` is enough).
 * @param context - The request context.
 * @param gateway - The client to poll through; defaults to the gateway's platform client.
 * @returns `running`, or `finished` with the stored record.
 * @throws {MediaRefusedError} When the id is malformed, unknown, or belongs to another gateway.
 */
export async function pollTestRender(
  provider: MediaGateway,
  handle: Pick<TestRenderHandle, 'taskId'>,
  context?: unknown,
  gateway?: MediaProvider,
): Promise<TestRenderPollResult> {
  return serialised(handle.taskId, async () => {
    const stored = await loadTestRender(provider, handle.taskId, context);

    if (stored.record) {
      return finished(stored, stored.record);
    }

    const state = await queryGateway(stored, gateway ?? testRenderGateway(provider, context));

    if (state.state === 'pending') {
      return { state: 'running', taskId: stored.taskId };
    }

    return finish(stored, outcomeRecord(stored, state), context);
  });
}

/**
 * The platform client a test render is sent through: the gateway's own platform key, whatever
 * `MEDIA_PROVIDER` currently says — the admin tests the gateway they picked in the price-list switch.
 *
 * @param provider - The gateway.
 * @param context - The request context the key is read from.
 * @returns The client.
 * @throws {NotConfiguredError} When the gateway's platform key is not set.
 */
export function testRenderGateway(provider: MediaGateway, context?: unknown): MediaProvider {
  const apiKey = mediaKeyFor(provider, context);

  if (!apiKey) {
    throw new NotConfiguredError(
      `Test renders on ${provider} (${mediaKeyEnvFor(provider)})`,
      `Set ${mediaKeyEnvFor(provider)} in the server environment — a test render runs on the platform ${provider} key.`,
    );
  }

  return mediaProviderFor(provider, apiKey, mediaBaseUrlFor(provider, context));
}

/**
 * Every gateway's model-test records, for the usage report's platform test-render spend.
 *
 * @param context - The request context.
 * @returns One record set per gateway (`readModelTests` never throws; an unreadable store is empty).
 */
export async function loadPlatformTestRenderRecords(context?: unknown): Promise<ModelTestRecords[]> {
  return Promise.all(MEDIA_GATEWAYS.map((gateway) => readModelTests(gateway, context)));
}

/**
 * The storage key of one test render's in-flight state, beside the gateway's model-test records.
 *
 * @param provider - The gateway.
 * @param taskId - The test render's id.
 * @returns `pricing/<slug>-market/test-renders/<taskId>.json`.
 */
export function testRenderKey(provider: MediaGateway, taskId: string): string {
  const recordsKey = modelTestsKey(provider);
  const folder = recordsKey.slice(0, recordsKey.lastIndexOf('/'));

  return `${folder}/test-renders/${taskId}.json`;
}

/*
 * ---------------------------------------------------------------------------------------------
 * Planning: which model, which option set, at what price
 * ---------------------------------------------------------------------------------------------
 */

/** Resolve the model, choose its cheapest priced option set and quote it. */
async function planTestRender(
  provider: MediaGateway,
  modelId: string,
  draftList: MarketPriceList | null | undefined,
  context: unknown,
): Promise<TestRenderPlan> {
  const list = await priceListFor(provider, draftList, context);
  const catalogue = await testCatalogue(provider, modelId, list, context);
  const entry = findCatalogueModel(catalogue, modelId);

  if (!entry) {
    // `testCatalogue` refuses every id it cannot make visible, so this is a programming error.
    throw new MediaRefusedError(`internal: "${modelId}" is not in the ${provider} test catalogue.`);
  }

  if (entry.role === 'cutout') {
    throw new MediaRefusedError(
      `"${entry.id}" is the cut-out pass: it takes a rendered image, not a prompt, so it cannot be test-rendered ` +
        'on its own. It is exercised by a transparent image render.',
    );
  }

  const { request, quote } = cheapestPricedRequest(provider, entry, list, catalogue, context);
  const durationSeconds = quote.durationSeconds ?? request.durationSeconds;
  const preview: TestRenderPreview = {
    modelId: entry.id,
    label: entry.label,
    role: entry.role,
    family: entry.family,
    endpoint: entry.endpoint,
    prompt: request.prompt,
    options: quote.options,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    usd: quote.usd,
  };

  return { preview, entry, request, quote, catalogue };
}

/**
 * The list the model is priced from: the draft, validated like a promotion would validate it, or the
 * gateway's active list.
 */
async function priceListFor(
  provider: MediaGateway,
  draftList: MarketPriceList | null | undefined,
  context: unknown,
): Promise<MarketPriceList> {
  if (!draftList) {
    return ensureMarketPrices(provider, context);
  }

  const validation = validateMarketPriceList(draftList, provider);

  if (!validation.ok) {
    throw new MediaRefusedError(`The draft ${provider} price list is invalid: ${validation.errors.join(' ')}`);
  }

  return draftList;
}

/**
 * The catalogue a test render runs against: the list resolved with the gateway's records, plus — for a
 * model hidden ONLY because it is untested — a stand-in passing record of its own family, so the quote and
 * the body builder see it. Every other reason a model is hidden (retired, unpriced, no catalogue fields, a
 * family this gateway does not implement) still refuses, with the same sentence a user would get.
 */
async function testCatalogue(
  provider: MediaGateway,
  modelId: string,
  list: MarketPriceList,
  context: unknown,
): Promise<MediaCatalogue> {
  const found = findMediaModel(list, modelId);

  if (!found) {
    throw new MediaRefusedError(
      `"${modelId.trim()}" is not in the ${provider} price list, so it cannot be test-rendered — an unpriced render ` +
        'has no price to show.',
    );
  }

  const records = await readModelTests(provider, context);
  const resolved = resolveMediaCatalogue(list, provider, records);

  if (findCatalogueModel(resolved, found.id)) {
    return resolved;
  }

  const hidden = resolved.hidden.find((model) => model.id === found.id);

  if (hidden?.reason !== 'untested' || !hidden.family) {
    throw new MediaRefusedError(checkMediaRequest(resolved, found.id, {}) ?? `"${found.id}" cannot be test-rendered.`);
  }

  return resolveMediaCatalogue(list, provider, { ...records, [found.id]: standInPass(hidden.family) });
}

/** A passing record that exists only in memory, to lift the tested gate for the model under test. */
function standInPass(family: WireFamilyId): ModelTestRecord {
  return { family, passed: true, testedAt: new Date(0).toISOString(), vendorMessage: '', outputUrl: null, usd: 0 };
}

/**
 * Price every offered option set through the real quote door and keep the cheapest. Options that do not
 * change the price (an aspect ratio) stay at the model's default, so only price-relevant choices multiply.
 * Ties keep the earliest set, and each option's values are tried default first (lengths shortest first).
 */
function cheapestPricedRequest(
  provider: MediaGateway,
  entry: CatalogueModel,
  list: MarketPriceList,
  catalogue: MediaCatalogue,
  context: unknown,
): { request: MediaRequest; quote: MediaQuote } {
  let cheapest: { request: MediaRequest; quote: MediaQuote } | null = null;
  let lastRefusal = 'no option set was offered';

  for (const request of candidateRequests(entry, list)) {
    try {
      const quote = quoteMediaRequest(request, provider, context, catalogue, list);

      if (!cheapest || quote.usd < cheapest.quote.usd) {
        cheapest = { request, quote };
      }
    } catch (error) {
      if (!(error instanceof MediaRefusedError)) {
        throw error;
      }

      lastRefusal = error.message;
    }
  }

  if (!cheapest) {
    throw new MediaRefusedError(`No offered option set of "${entry.id}" can be priced: ${lastRefusal}`);
  }

  return cheapest;
}

/** Every request a test render could be priced with: one per combination of price-relevant offered values. */
function candidateRequests(entry: CatalogueModel, list: MarketPriceList): MediaRequest[] {
  const choices = optionChoices(entry, priceKeysOf(entry, list));
  const prompt = TEST_PROMPTS[entry.role];
  const requests: MediaRequest[] = [];

  for (const optionSet of combinations(choices)) {
    if (requests.length >= MAX_PRICED_OPTION_SETS) {
      logger.warn(
        `"${entry.id}" offers more than ${MAX_PRICED_OPTION_SETS} priced option sets; only the first are priced.`,
      );
      break;
    }

    requests.push(requestFor(entry, prompt, optionSet));
  }

  return requests;
}

/** The option keys the model's price variants are keyed on. */
function priceKeysOf(entry: CatalogueModel, list: MarketPriceList): Set<string> {
  const variants = findMediaModel(list, entry.id)?.pricing.variants ?? [];

  return new Set(variants.flatMap((variant) => Object.keys(variant.options)));
}

/**
 * The values each offered option is tried with: every offered value for a price-relevant option (the clip
 * length always is — it multiplies a per-second price), the default alone for any other.
 */
function optionChoices(entry: CatalogueModel, priceKeys: Set<string>): Array<[string, MediaOptionValue[]]> {
  const family = wireFamilyFor(entry.family);

  return Object.entries(entry.offers).map(([key, offered]) => {
    const priced = key === DURATION_KEY || (family !== null && priceKeys.has(priceKeyFor(family, key)));
    const fallback = entry.defaults[key] ?? offered[0];

    if (!priced) {
      return [key, fallback === undefined ? [] : [fallback]];
    }

    return [key, orderedChoices(key, offered, entry.defaults[key])];
  });
}

/** One option's values in the order they are tried: lengths shortest first, anything else default first. */
function orderedChoices(
  key: string,
  offered: ReadonlyArray<MediaOptionValue>,
  defaultValue: MediaOptionValue | undefined,
): MediaOptionValue[] {
  if (key === DURATION_KEY) {
    return [...offered].sort((left, right) => Number(left) - Number(right));
  }

  const isDefault = (value: MediaOptionValue): boolean =>
    defaultValue !== undefined && sameOptionValue(value, defaultValue);

  return [...offered.filter(isDefault), ...offered.filter((value) => !isDefault(value))];
}

/** Every combination of one value per option (an option with no values is left unset). */
function combinations(choices: Array<[string, MediaOptionValue[]]>): Array<Record<string, MediaOptionValue>> {
  let sets: Array<Record<string, MediaOptionValue>> = [{}];

  for (const [key, values] of choices) {
    if (values.length === 0) {
      continue;
    }

    sets = sets.flatMap((set) => values.map((value) => ({ ...set, [key]: value })));
  }

  return sets;
}

/**
 * The media request for one option set: the clip length as the request's `durationSeconds` (else the
 * model's default length), an opaque image, and `imageInput: false` for a prompt-only model, which is how
 * its price rows are keyed — the same request the Media panel would send.
 */
function requestFor(entry: CatalogueModel, prompt: string, optionSet: Record<string, MediaOptionValue>): MediaRequest {
  const { [DURATION_KEY]: offeredLength, ...options } = optionSet;
  const defaultLength = entry.defaults[DURATION_KEY];
  const length = offeredLength ?? defaultLength;

  if (entry.role === 'image') {
    // A test render is opaque: transparency would re-point the model or add the cut-out pass to the price.
    options.transparent = false;
  }

  if (entry.capabilities.imageInput === false) {
    options.imageInput = false;
  }

  return {
    model: entry.id,
    prompt,
    options,
    ...(typeof length === 'number' ? { durationSeconds: length } : {}),
  };
}

/*
 * ---------------------------------------------------------------------------------------------
 * Running: the create, the poll and the recorded outcome
 * ---------------------------------------------------------------------------------------------
 */

/** A fresh test-render id (`tst_<time>_<random>`). */
function newTestRenderId(): string {
  return `tst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * A create that failed: a definite refusal is a failed test, recorded now; anything else (our own body
 * could not be built, or the gateway may have started the render) records nothing and is reported.
 */
async function refusedCreate(handle: TestRenderHandle, error: unknown, context: unknown): Promise<TestRenderHandle> {
  const message = (error as Error)?.message ?? String(error);
  const failure = classifyCreateFailure(error);

  if (failure.outcome === 'ambiguous') {
    throw new MediaRefusedError(
      `${handle.provider} did not confirm the test render (${message}). It may still be rendering on the platform ` +
        'account, so no result was recorded — check the gateway dashboard before running it again.',
      502,
    );
  }

  if (failure.outcome === 'not-sent') {
    throw new MediaRefusedError(`The test render could not be sent: ${message}`, 502);
  }

  const stored: StoredTestRender = { ...handle, providerTaskId: null };
  await finish(stored, failedRecord(stored, `${handle.provider} refused the request: ${message}`), context);

  return handle;
}

/** The gateway's answer for a stored render; a flaky poll is still pending, a stale one has failed. */
async function queryGateway(stored: StoredTestRender, gateway: MediaProvider): Promise<MediaTaskState> {
  const elapsedMs = Date.now() - Date.parse(stored.startedAt);
  const timedOut: MediaTaskState = {
    state: 'failed',
    error: `No result after ${Math.round(TEST_RENDER_TIMEOUT_MS / 60_000)} minutes; the test render was given up.`,
  };

  if (!stored.providerTaskId) {
    return { state: 'failed', error: 'internal: the test render has no gateway task id.' };
  }

  try {
    const state = await gateway.query(stored.endpoint, stored.providerTaskId);

    return state.state === 'pending' && elapsedMs > TEST_RENDER_TIMEOUT_MS ? timedOut : state;
  } catch (error) {
    // A flaky poll is not a failed render — ask again on the next poll.
    logger.warn(`Poll for test render ${stored.taskId} failed transiently: ${(error as Error).message}`);

    return elapsedMs > TEST_RENDER_TIMEOUT_MS ? timedOut : { state: 'pending' };
  }
}

/** The record a terminal gateway state becomes. */
function outcomeRecord(
  stored: StoredTestRender,
  state: Exclude<MediaTaskState, { state: 'pending' }>,
): ModelTestRecord {
  if (state.state === 'failed') {
    return failedRecord(stored, state.error);
  }

  return {
    family: stored.family,
    passed: true,
    testedAt: new Date().toISOString(),
    vendorMessage: '',
    outputUrl: state.resultUrl,
    usd: stored.usd,
  };
}

/**
 * A failed test. Its USD is 0: neither gateway bills a render that failed or was refused, so the quote is
 * not platform spend.
 */
function failedRecord(stored: StoredTestRender, vendorMessage: string): ModelTestRecord {
  return {
    family: stored.family,
    passed: false,
    testedAt: new Date().toISOString(),
    vendorMessage: vendorMessage.trim() || 'The gateway reported a failure with no message.',
    outputUrl: null,
    usd: 0,
  };
}

/** Record the outcome (the record decides visibility), keep it on the stored render, and answer it. */
async function finish(
  stored: StoredTestRender,
  record: ModelTestRecord,
  context: unknown,
): Promise<TestRenderPollResult> {
  await recordModelTest(stored.provider, stored.modelId, record, context);
  await saveTestRender({ ...stored, record }, context);
  logger.info(
    `Test render ${stored.taskId} of ${stored.provider} "${stored.modelId}" ${record.passed ? 'passed' : 'failed'}` +
      (record.passed ? '' : `: ${record.vendorMessage}`),
  );

  return finished(stored, record);
}

/** The finished poll answer. */
function finished(stored: StoredTestRender, record: ModelTestRecord): TestRenderPollResult {
  return { state: 'finished', taskId: stored.taskId, modelId: stored.modelId, record };
}

/*
 * ---------------------------------------------------------------------------------------------
 * Storage of the in-flight state
 * ---------------------------------------------------------------------------------------------
 */

/** Write a test render's state. */
async function saveTestRender(stored: StoredTestRender, context: unknown): Promise<void> {
  await getObjectStore(context).put(
    testRenderKey(stored.provider, stored.taskId),
    new TextEncoder().encode(JSON.stringify(stored, null, 2)),
    'application/json',
  );
}

/** Read a test render's state, refusing an id that is malformed, unknown or on another gateway. */
async function loadTestRender(provider: MediaGateway, taskId: string, context: unknown): Promise<StoredTestRender> {
  if (typeof taskId !== 'string' || !TEST_RENDER_ID.test(taskId)) {
    throw new MediaRefusedError(`"${String(taskId)}" is not a test-render id.`, 400);
  }

  const bytes = await getObjectStore(context).get(testRenderKey(provider, taskId));
  const stored = bytes ? parseStored(bytes) : null;

  if (!stored || stored.provider !== provider || stored.taskId !== taskId) {
    throw new MediaRefusedError(`No ${provider} test render "${taskId}" was found.`, 404);
  }

  return stored;
}

/** Parse stored bytes into a test-render state, or null when they are not one. */
function parseStored(bytes: Uint8Array): StoredTestRender | null {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Partial<StoredTestRender>;
    const complete =
      typeof value.taskId === 'string' &&
      typeof value.modelId === 'string' &&
      typeof value.endpoint === 'string' &&
      typeof value.startedAt === 'string' &&
      typeof value.usd === 'number' &&
      wireFamilyFor(String(value.family)) !== null;

    return complete ? (value as StoredTestRender) : null;
  } catch {
    return null;
  }
}

/** Polls per test render, chained so two concurrent polls cannot both record the outcome. */
const pollChains = new Map<string, Promise<unknown>>();

/** Run one poll of a test render after any poll of it already running. */
async function serialised<T>(taskId: string, work: () => Promise<T>): Promise<T> {
  const previous = pollChains.get(taskId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);

  pollChains.set(taskId, next);

  try {
    return await next;
  } finally {
    if (pollChains.get(taskId) === next) {
      pollChains.delete(taskId);
    }
  }
}
