/**
 * What each vendor publishes today, compared with the active price lists (`data-driven-media-model-catalogue`
 * FR12, FR13, FR15, T9) — the data behind Settings → Admin → Marketplace prices → **New models** and the
 * daily check (`vendor-model-check.ts`).
 *
 * Three fetchers, one per price list:
 *  - **KIE** — its public pricing feed (`fetchKieMarketFeed`). The feed has no id field: each row's id is read
 *    from its `anchor`'s `model=` query parameter, else the first comma part of its `modelDescription`, and the
 *    rows of one model (its priced variants) are grouped into one `VendorModel`.
 *  - **fal** — `GET https://api.fal.ai/v1/models`, cursor-paged, media categories only.
 *  - **Anthropic** — `GET https://api.anthropic.com/v1/models`, paged with `after_id`. No prices.
 *
 * 🔴 Nothing here is ever applied. A fetch answers "what does the vendor list"; `diffAgainstVendor` answers
 * "what is new and what vanished"; `buildAdoptDraft` prefills a row the admin confirms, edits and saves as a
 * draft. Promotion stays the reviewed admin action it always was (SPEC §4.6).
 *
 * Every fetcher returns `{ ok: false, message }` instead of throwing, and under a test runner a fetcher with no
 * injected transport refuses to reach the vendor at all.
 */
import { bakedCatalogueFields } from '~/lib/media/baked-catalogue';
import type { MediaCatalogueFields, MediaGateway } from '~/lib/media/media-catalogue-types';
import { FAMILY_POLICY, familyOf, type FamilyPolicy, type ModelFamily } from '~/lib/modules/llm/model-families';
import { env } from '~/lib/.server/env';
import { fetchKieMarketFeed, type KieFeedResult, type KieFeedRow } from './market-feed';
import type { MarketPriceProvider } from './market-price-store';
import type { MarketPriceList, MediaKind, MediaModelPricing, MediaUnit } from './market-prices';

/*
 * ------------------------------------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------------------------------------
 */

/** One model as a vendor lists it — never a price-list row until an admin adopts it. */
export interface VendorModel {
  /** The vendor's id for it. For KIE a candidate only: the feed carries display names, not ids. */
  id: string;

  /** The vendor's own name for it. */
  displayName: string;

  /** What it renders (`image` / `video` / `audio`), or `llm` for an Anthropic model. */
  kind?: MediaKind | 'llm';

  /** Who makes the model, when the vendor says (KIE's `provider` column: Google, ByteDance, …). */
  vendor?: string;

  /** The cheapest price the vendor quotes for it, in USD per `quotedUnit` (KIE only). */
  quotedUsd?: number;

  /** The unit `quotedUsd` is charged in, when the feed's unit maps onto a price-list unit. */
  quotedUnit?: MediaUnit;

  /** Context window in tokens (Anthropic's `max_input_tokens`). */
  contextWindow?: number;

  /** Output cap in tokens (Anthropic's `max_tokens`). */
  maxOutputTokens?: number;

  /** When the vendor says it will retire the model (fal's `retires_at`, Anthropic's `retires_at`), ISO. */
  retiresAt?: string;
}

/** The outcome of one vendor fetch. A failure is a value, never a throw. */
export type VendorFetchResult = { ok: true; models: VendorModel[] } | { ok: false; message: string };

/** A model the active price list carries, in the shape the diff matches against. */
export interface ActiveModel {
  /** The price-list key. */
  id: string;

  /** Other ids that resolve to the same row. */
  aliases: string[];

  /** The row's display name, when it has one (media rows). */
  label?: string;

  /** Who makes the model, when the row says (media rows). */
  vendor?: string;
}

/** What a vendor lists that the active list lacks, and what the active list carries that the vendor dropped. */
export interface VendorDiff {
  /** Models the vendor lists and the active list does not — adoption candidates. */
  candidates: VendorModel[];

  /** Models the active list carries that the vendor no longer lists. */
  vanished: ActiveModel[];
}

/** How `diffAgainstVendor` matches a vendor model to an active row. */
export interface VendorDiffOptions {
  /**
   * Also match normalised display names (letters and digits only, lower case) — KIE's feed names models by
   * display name, so `Google nano banana 2` must find the `nano-banana-2` row labelled `Nano Banana 2`.
   */
  matchDisplayNames?: boolean;
}

/** The test seams every fetcher takes. */
export interface VendorFetchOptions {
  /** The request context env is read from (`FAL_API_KEY`, `ANTHROPIC_API_KEY`). */
  context?: unknown;

  /** The transport. Tests inject a fake; without one, a test runner never reaches a vendor. */
  fetch?: typeof fetch;

  /** Overrides the key read from env. */
  apiKey?: string;
}

/** The KIE fetcher's seam: the feed loader (default: the real `fetchKieMarketFeed`). */
export interface KieVendorFetchOptions {
  loadFeed?: () => Promise<KieFeedResult>;
}

/** A prefilled media row an admin confirms before it is saved as a draft (FR13). */
export interface MediaAdoptDraft {
  type: 'media';
  provider: MediaGateway;

  /** The id to send — the vendor's (KIE: derived from the feed), shown for the admin to confirm. */
  suggestedId: string;

  /** Always true: no draft id is trusted until an admin confirms it. */
  idNeedsConfirmation: true;

  /** The row whose catalogue fields were copied, and the id prefix the two share. Null when none matched. */
  sibling: { id: string; sharedPrefix: string } | null;

  /** The prefilled price-list row; `catalogue` is absent when no sibling was found. */
  row: MediaModelPricing;
}

/** A prefilled Anthropic LLM row: family policy and caps shown, prices left for the admin (FR15). */
export interface LlmAdoptDraft {
  type: 'llm';
  provider: 'Anthropic';
  suggestedId: string;
  idNeedsConfirmation: true;

  /** The family the id's prefix selects, or null when no family claims it. */
  family: ModelFamily | null;

  /** That family's policy (cache profile, caps), shown beside the vendor's caps. */
  policy: FamilyPolicy | null;

  /** The Models API's context window, in tokens. */
  contextWindow: number | null;

  /** The Models API's output cap, in tokens. */
  maxOutputTokens: number | null;

  /** USD per million tokens — always empty: the API publishes no prices. */
  rate: { inputPerMTok: number | null; outputPerMTok: number | null };
}

/** What `buildAdoptDraft` returns for any provider. */
export type AdoptDraft = MediaAdoptDraft | LlmAdoptDraft;

/*
 * ------------------------------------------------------------------------------------------------ *
 * Shared plumbing
 * ------------------------------------------------------------------------------------------------
 */

/** How long one vendor page may take. */
const PAGE_TIMEOUT_MS = 15_000;

/** How long one whole paged fetch may take before it gives up (a partial list would invent vanished models). */
const FETCH_DEADLINE_MS = 60_000;

/** The test runner's guard message. */
const TEST_RUNNER_REFUSAL = 'Vendor fetches are disabled under a test runner unless a transport is injected.';

/** True under vitest or NODE_ENV=test, where a real vendor must never be reached. */
function isTestRunner(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
}

/** The transport to use, or null when none is safe (a test runner with nothing injected). */
function transportFor(options: VendorFetchOptions): typeof fetch | null {
  if (options.fetch) {
    return options.fetch;
  }

  return isTestRunner() ? null : fetch;
}

/** A plain JSON object (not an array, not null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A non-empty trimmed string, or undefined. */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** A positive finite number, or undefined. */
function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** The error message of anything thrown. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** GET a JSON body, or a failure message for a non-2xx answer or a body that is not JSON. */
async function getJson(
  transport: typeof fetch,
  url: string,
  headers: Record<string, string>,
  vendorName: string,
): Promise<{ ok: true; body: unknown } | { ok: false; message: string }> {
  const response = await transport(url, { headers, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });

  if (!response.ok) {
    return { ok: false, message: `${vendorName} returned HTTP ${response.status}` };
  }

  try {
    return { ok: true, body: (await response.json()) as unknown };
  } catch {
    return { ok: false, message: `${vendorName} returned a body that is not JSON` };
  }
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * KIE
 * ------------------------------------------------------------------------------------------------
 */

/** KIE's `interfaceType` values that render media, and the price-list kind each maps to. Chat rows are dropped. */
const KIE_MEDIA_KINDS: Readonly<Record<string, MediaKind>> = {
  image: 'image',
  video: 'video',
  music: 'audio',
  audio: 'audio',
  speech: 'audio',
  sound: 'audio',
  tts: 'audio',
  voice: 'audio',
};

/** KIE's `creditUnit` phrases that map onto a price-list unit. */
const KIE_UNITS: Readonly<Record<string, MediaUnit>> = {
  'per image': 'per_image',
  'per second': 'per_second',
  'per video': 'per_video',
  'per request': 'per_request',
};

/** A feed row as returned — `anchor` is in the payload but not in `KieFeedRow`'s declared shape. */
type KieFeedRowWithAnchor = KieFeedRow & { anchor?: unknown };

/** The `model=` query parameter of a feed row's anchor URL, lower-cased, or undefined. */
function anchorModelId(anchor: unknown): string | undefined {
  const anchorUrl = nonEmptyString(anchor);

  if (!anchorUrl) {
    return undefined;
  }

  try {
    return nonEmptyString(new URL(anchorUrl).searchParams.get('model'))?.toLowerCase();
  } catch {
    return undefined;
  }
}

/** The first comma part of a feed row's description — an id for some rows, a display name for others. */
function descriptionHead(row: KieFeedRow): string {
  return String(row.modelDescription ?? '')
    .split(',')[0]
    .trim();
}

/** The candidate id of one feed row: the anchor's `model=`, else the description's first comma part, lower-cased. */
export function kieCandidateId(row: KieFeedRow): string {
  return anchorModelId((row as KieFeedRowWithAnchor).anchor) ?? descriptionHead(row).toLowerCase();
}

/** A feed price string (`"0.090"`, and the occasional `"0,325"`) as a positive number, or undefined. */
function parseFeedUsd(value: unknown): number | undefined {
  return positiveNumber(Number.parseFloat(String(value ?? '').replace(',', '.')));
}

/** The feed rows of one candidate id, folded into one `VendorModel` priced at its cheapest row. */
function kieModelFromRows(id: string, rows: KieFeedRow[], kind: MediaKind): VendorModel {
  const model: VendorModel = { id, displayName: descriptionHead(rows[0]) || id, kind };
  const vendor = nonEmptyString(rows[0].provider);

  if (vendor) {
    model.vendor = vendor;
  }

  let cheapest: { usd: number; unit: string } | undefined;

  for (const row of rows) {
    const usd = parseFeedUsd(row.usdPrice);

    if (usd !== undefined && (!cheapest || usd < cheapest.usd)) {
      cheapest = { usd, unit: String(row.creditUnit ?? '') };
    }
  }

  if (cheapest) {
    model.quotedUsd = cheapest.usd;

    const unit = KIE_UNITS[cheapest.unit.trim().toLowerCase()];

    if (unit) {
      model.quotedUnit = unit;
    }
  }

  return model;
}

/**
 * KIE's media models, one per candidate id, from feed rows (pure — the fetcher's second half, exported so the
 * admin route can reuse rows it already fetched). Chat rows and rows with no usable id are dropped.
 *
 * @param rows - Feed rows exactly as `fetchKieMarketFeed` returns them.
 * @returns One model per candidate id, in first-seen order.
 */
export function kieVendorModelsFromRows(rows: readonly KieFeedRow[]): VendorModel[] {
  const grouped = new Map<string, { kind: MediaKind; rows: KieFeedRow[] }>();

  for (const row of rows) {
    const kind = KIE_MEDIA_KINDS[String(row.interfaceType ?? '').toLowerCase()];
    const id = kieCandidateId(row);

    if (!kind || !id) {
      continue;
    }

    const group = grouped.get(id);

    if (group) {
      group.rows.push(row);
    } else {
      grouped.set(id, { kind, rows: [row] });
    }
  }

  return [...grouped.entries()].map(([id, group]) => kieModelFromRows(id, group.rows, group.kind));
}

/**
 * KIE's media models from its public pricing feed. KIE reports errors as a `code` inside an HTTP 200 (a 422
 * for a bad page size); `fetchKieMarketFeed` already treats any `code` other than 200 as a failure.
 *
 * @param options - Test seam: the feed loader.
 * @returns The models, or why they could not be read. Never throws.
 */
export async function fetchKieVendorModels(options: KieVendorFetchOptions = {}): Promise<VendorFetchResult> {
  if (!options.loadFeed && isTestRunner()) {
    return { ok: false, message: TEST_RUNNER_REFUSAL };
  }

  try {
    const feed = await (options.loadFeed ?? fetchKieMarketFeed)();

    if (!Array.isArray(feed?.rows)) {
      return { ok: false, message: 'KIE pricing feed returned no rows array' };
    }

    if (feed.rows.length < feed.reportedTotal) {
      // A short read would report every unread model as vanished — refuse it rather than mislead.
      return { ok: false, message: `KIE pricing feed short read: ${feed.rows.length} of ${feed.reportedTotal} rows` };
    }

    return { ok: true, models: kieVendorModelsFromRows(feed.rows) };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * fal
 * ------------------------------------------------------------------------------------------------
 */

const FAL_MODELS_URL = 'https://api.fal.ai/v1/models';

/** Models per page — fal accepts up to 500 with a key. */
const FAL_PAGE_LIMIT = 500;

/** Hard stop on paging: today's ~1,500 models are 3 pages; a runaway cursor must not hammer fal. */
const FAL_MAX_PAGES = 20;

/** The price-list kind of a fal `metadata.category`: anything rendering an image, video or audio. */
function falKindOf(category: string): MediaKind | undefined {
  if (category.endsWith('-to-image')) {
    return 'image';
  }

  if (category.endsWith('-to-video')) {
    return 'video';
  }

  if (category.endsWith('-to-audio') || category.endsWith('-to-speech')) {
    return 'audio';
  }

  return undefined;
}

/** One fal listing entry as a `VendorModel`, or null when it is not a media model or has no id. */
function falModelFrom(entry: unknown): VendorModel | null {
  if (!isPlainObject(entry)) {
    return null;
  }

  const id = nonEmptyString(entry.endpoint_id);
  const metadata = isPlainObject(entry.metadata) ? entry.metadata : {};
  const kind = falKindOf(String(metadata.category ?? ''));

  if (!id || !kind) {
    return null;
  }

  const model: VendorModel = { id, displayName: nonEmptyString(metadata.display_name) ?? id, kind };
  const retiresAt = nonEmptyString(entry.retires_at);

  if (retiresAt) {
    model.retiresAt = retiresAt;
  }

  return model;
}

/**
 * fal's media models (image, video, audio and speech categories) from its model listing, every page.
 *
 * @param options - The context `FAL_API_KEY` is read from, and the test seams.
 * @returns The models, or why they could not be read. Never throws.
 */
export async function fetchFalVendorModels(options: VendorFetchOptions = {}): Promise<VendorFetchResult> {
  const transport = transportFor(options);

  if (!transport) {
    return { ok: false, message: TEST_RUNNER_REFUSAL };
  }

  const apiKey = options.apiKey ?? env(options.context, 'FAL_API_KEY');

  if (!apiKey) {
    return { ok: false, message: 'FAL_API_KEY is not set' };
  }

  try {
    return await pageFalModels(transport, apiKey);
  } catch (error) {
    return { ok: false, message: `fal model listing failed: ${errorMessage(error)}` };
  }
}

/** Follow fal's cursor until `has_more` is false, within the page and time bounds. */
async function pageFalModels(transport: typeof fetch, apiKey: string): Promise<VendorFetchResult> {
  const models: VendorModel[] = [];
  const startedAt = Date.now();
  let cursor: string | undefined;

  for (let page = 0; page < FAL_MAX_PAGES; page++) {
    if (Date.now() - startedAt > FETCH_DEADLINE_MS) {
      return { ok: false, message: 'fal model listing timed out before its last page' };
    }

    const query = new URLSearchParams({ limit: String(FAL_PAGE_LIMIT) });

    if (cursor) {
      query.set('cursor', cursor);
    }

    const answer = await getJson(transport, `${FAL_MODELS_URL}?${query}`, { Authorization: `Key ${apiKey}` }, 'fal');

    if (!answer.ok) {
      return answer;
    }

    if (!isPlainObject(answer.body) || !Array.isArray(answer.body.models)) {
      return { ok: false, message: 'fal model listing returned no models array' };
    }

    for (const entry of answer.body.models) {
      const model = falModelFrom(entry);

      if (model) {
        models.push(model);
      }
    }

    cursor = nonEmptyString(answer.body.next_cursor);

    if (answer.body.has_more !== true || !cursor) {
      return { ok: true, models };
    }
  }

  // A truncated listing would report every unread model as vanished — refuse it.
  return { ok: false, message: `fal model listing still had more after ${FAL_MAX_PAGES} pages` };
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * Anthropic
 * ------------------------------------------------------------------------------------------------
 */

const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models';
const ANTHROPIC_VERSION = '2023-06-01';

/** Models per page — the Models API's maximum. */
const ANTHROPIC_PAGE_LIMIT = 100;

/** Hard stop on paging: today's 14 models are one page. */
const ANTHROPIC_MAX_PAGES = 10;

/** One Models API entry as a `VendorModel`, or null when it has no id. */
function anthropicModelFrom(entry: unknown): VendorModel | null {
  if (!isPlainObject(entry)) {
    return null;
  }

  const id = nonEmptyString(entry.id);

  if (!id) {
    return null;
  }

  const model: VendorModel = { id, displayName: nonEmptyString(entry.display_name) ?? id, kind: 'llm' };
  const contextWindow = positiveNumber(entry.max_input_tokens);
  const maxOutputTokens = positiveNumber(entry.max_tokens);
  const retiresAt = nonEmptyString(entry.retires_at);

  if (contextWindow !== undefined) {
    model.contextWindow = contextWindow;
  }

  if (maxOutputTokens !== undefined) {
    model.maxOutputTokens = maxOutputTokens;
  }

  if (retiresAt) {
    model.retiresAt = retiresAt;
  }

  return model;
}

/**
 * Anthropic's models from the Models API, every page. The API gives ids, names and caps, never prices.
 *
 * @param options - The context `ANTHROPIC_API_KEY` is read from, and the test seams.
 * @returns The models, or why they could not be read. Never throws.
 */
export async function fetchAnthropicVendorModels(options: VendorFetchOptions = {}): Promise<VendorFetchResult> {
  const transport = transportFor(options);

  if (!transport) {
    return { ok: false, message: TEST_RUNNER_REFUSAL };
  }

  const apiKey = options.apiKey ?? env(options.context, 'ANTHROPIC_API_KEY');

  if (!apiKey) {
    return { ok: false, message: 'ANTHROPIC_API_KEY is not set' };
  }

  try {
    return await pageAnthropicModels(transport, apiKey);
  } catch (error) {
    return { ok: false, message: `Anthropic Models API failed: ${errorMessage(error)}` };
  }
}

/** Follow the Models API's `has_more` with `after_id`, within the page and time bounds. */
async function pageAnthropicModels(transport: typeof fetch, apiKey: string): Promise<VendorFetchResult> {
  const models: VendorModel[] = [];
  const headers = { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION };
  const startedAt = Date.now();
  let afterId: string | undefined;

  for (let page = 0; page < ANTHROPIC_MAX_PAGES; page++) {
    if (Date.now() - startedAt > FETCH_DEADLINE_MS) {
      return { ok: false, message: 'Anthropic Models API timed out before its last page' };
    }

    const query = new URLSearchParams({ limit: String(ANTHROPIC_PAGE_LIMIT) });

    if (afterId) {
      query.set('after_id', afterId);
    }

    const answer = await getJson(transport, `${ANTHROPIC_MODELS_URL}?${query}`, headers, 'Anthropic');

    if (!answer.ok) {
      return answer;
    }

    if (!isPlainObject(answer.body) || !Array.isArray(answer.body.data)) {
      return { ok: false, message: 'Anthropic Models API returned no data array' };
    }

    for (const entry of answer.body.data) {
      const model = anthropicModelFrom(entry);

      if (model) {
        models.push(model);
      }
    }

    afterId = nonEmptyString(answer.body.last_id);

    if (answer.body.has_more !== true || !afterId) {
      return { ok: true, models };
    }
  }

  return { ok: false, message: `Anthropic Models API still had more after ${ANTHROPIC_MAX_PAGES} pages` };
}

/**
 * The fetcher for one price list's vendor.
 *
 * @param provider - The price list whose vendor to ask.
 * @param options - The context keys are read from, and the test seams (KIE takes `loadFeed`).
 * @returns The vendor's models, or why they could not be read. Never throws.
 */
export function fetchVendorModels(
  provider: MarketPriceProvider,
  options: VendorFetchOptions & KieVendorFetchOptions = {},
): Promise<VendorFetchResult> {
  const fetchers: Record<MarketPriceProvider, () => Promise<VendorFetchResult>> = {
    KIE: () => fetchKieVendorModels(options),
    FAL: () => fetchFalVendorModels(options),
    Anthropic: () => fetchAnthropicVendorModels(options),
  };

  return fetchers[provider]();
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * Diff
 * ------------------------------------------------------------------------------------------------
 */

/** A dated Anthropic id's date suffix (`claude-opus-4-5-20251101` → `-20251101`). */
const DATED_ID_SUFFIX = /-\d{8}$/;

/** The models an active list carries, for the diff: media rows for the gateways, LLM rows for Anthropic. */
export function activeModelsFor(list: MarketPriceList, provider: MarketPriceProvider): ActiveModel[] {
  if (provider === 'Anthropic') {
    return Object.keys(list.llm).map((id) => ({ id, aliases: [] }));
  }

  return Object.entries(list.media).map(([id, row]) => ({
    id,
    aliases: [...(row.aliases ?? [])],
    label: row.label,
    vendor: row.vendor,
  }));
}

/** An id as matched: trimmed and lower-cased. */
function idKey(id: string): string {
  return id.trim().toLowerCase();
}

/** A display name as matched: letters and digits only, lower-cased (`Kling 2.6` and `kling-2.6` agree). */
function nameKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The id keys of one id: itself and, when dated, its undated alias. */
function idKeysOf(id: string): string[] {
  const key = idKey(id);
  const undated = key.replace(DATED_ID_SUFFIX, '');

  return undated === key ? [`id:${key}`] : [`id:${key}`, `id:${undated}`];
}

/** Every key a vendor model is known by. */
function vendorKeys(model: VendorModel, matchDisplayNames: boolean): string[] {
  const keys = idKeysOf(model.id);

  if (matchDisplayNames) {
    keys.push(`name:${nameKey(model.id)}`, `name:${nameKey(model.displayName)}`);
  }

  return keys;
}

/** Every key an active row is known by. */
function activeKeys(model: ActiveModel, matchDisplayNames: boolean): string[] {
  const ids = [model.id, ...model.aliases];
  const keys = ids.flatMap(idKeysOf);

  if (matchDisplayNames) {
    keys.push(...ids.map((id) => `name:${nameKey(id)}`));

    if (model.label) {
      keys.push(`name:${nameKey(model.label)}`);

      if (model.vendor) {
        // The feed often prefixes the maker: `Google nano banana 2` is the row `Nano Banana 2` by Google.
        keys.push(`name:${nameKey(`${model.vendor} ${model.label}`)}`);
      }
    }
  }

  return keys.filter((key) => !key.endsWith(':'));
}

/**
 * New and vanished models: what the vendor lists that the active list lacks, and the reverse. Matches on
 * ids, aliases and dated ↔ undated ids (`claude-opus-4-5-20251101` is `claude-opus-4-5`), plus normalised
 * display names when asked (KIE). Pure — nothing is fetched and nothing is applied.
 *
 * @param active - The active list's models (`activeModelsFor`).
 * @param vendorModels - What the vendor lists.
 * @param options - Whether display names also match.
 * @returns The candidates (vendor order) and the vanished rows (list order).
 */
export function diffAgainstVendor(
  active: readonly ActiveModel[],
  vendorModels: readonly VendorModel[],
  options: VendorDiffOptions = {},
): VendorDiff {
  const matchDisplayNames = options.matchDisplayNames === true;
  const knownActive = new Set(active.flatMap((model) => activeKeys(model, matchDisplayNames)));
  const knownVendor = new Set(vendorModels.flatMap((model) => vendorKeys(model, matchDisplayNames)));

  return {
    candidates: vendorModels.filter(
      (model) => !vendorKeys(model, matchDisplayNames).some((key) => knownActive.has(key)),
    ),
    vanished: active.filter((model) => !activeKeys(model, matchDisplayNames).some((key) => knownVendor.has(key))),
  };
}

/**
 * The diff for one price list, with that provider's matching rules (display names count for KIE only).
 *
 * @param list - The provider's active price list.
 * @param provider - Which price list it is.
 * @param vendorModels - What the vendor lists.
 * @returns The candidates and vanished rows.
 */
export function diffPriceListAgainstVendor(
  list: MarketPriceList,
  provider: MarketPriceProvider,
  vendorModels: readonly VendorModel[],
): VendorDiff {
  return diffAgainstVendor(activeModelsFor(list, provider), vendorModels, { matchDisplayNames: provider === 'KIE' });
}

/*
 * ------------------------------------------------------------------------------------------------ *
 * Adopt drafts
 * ------------------------------------------------------------------------------------------------
 */

/** The shortest id prefix two models must share before one is suggested as the other's sibling. */
const MIN_SIBLING_PREFIX_CHARS = 4;

/** The unit a new row of each kind starts with when neither the feed nor a sibling says. */
const DEFAULT_UNIT_FOR_KIND: Readonly<Record<MediaKind, MediaUnit>> = {
  image: 'per_image',
  video: 'per_second',
  audio: 'per_request',
};

/** The length of the prefix two strings share. */
function sharedPrefixLength(first: string, second: string): number {
  let length = 0;

  while (length < first.length && length < second.length && first[length] === second[length]) {
    length++;
  }

  return length;
}

/** The media kind a candidate renders, when it says. */
function mediaKindOf(candidate: VendorModel): MediaKind | undefined {
  return candidate.kind === 'llm' ? undefined : candidate.kind;
}

/**
 * The active row sharing the longest id prefix with a candidate (ids and aliases, same kind when the
 * candidate's kind is known), or null when none shares at least `MIN_SIBLING_PREFIX_CHARS`.
 */
function findSibling(
  candidate: VendorModel,
  list: MarketPriceList,
): { id: string; row: MediaModelPricing; sharedPrefix: string } | null {
  const candidateId = idKey(candidate.id);
  const kind = mediaKindOf(candidate);
  let best: { id: string; row: MediaModelPricing; sharedPrefix: string } | null = null;

  for (const [id, row] of Object.entries(list.media)) {
    if (kind && row.kind !== kind) {
      continue;
    }

    for (const siblingId of [id, ...(row.aliases ?? [])]) {
      const length = sharedPrefixLength(candidateId, idKey(siblingId));

      if (length >= MIN_SIBLING_PREFIX_CHARS && length > (best?.sharedPrefix.length ?? 0)) {
        best = { id, row, sharedPrefix: candidateId.slice(0, length) };
      }
    }
  }

  return best;
}

/** A sibling's catalogue fields (its own, else the baked ones for its id), minus what must never be copied. */
function copiedCatalogue(
  provider: MediaGateway,
  siblingId: string,
  row: MediaModelPricing,
): MediaCatalogueFields | null {
  const fields = row.catalogue ?? bakedCatalogueFields(provider, siblingId);

  if (!fields) {
    return null;
  }

  // A second default for the role is refused at validation (FR2), and the sibling's retirement is not the candidate's.
  const { isDefault: _isDefault, retired: _retired, ...copyable } = structuredClone(fields) as MediaCatalogueFields;

  return copyable;
}

/** The prefilled media row for a gateway candidate. */
function buildMediaDraft(candidate: VendorModel, list: MarketPriceList, provider: MediaGateway): MediaAdoptDraft {
  const sibling = findSibling(candidate, list);
  const kind = mediaKindOf(candidate) ?? sibling?.row.kind ?? 'image';
  const catalogue = sibling ? copiedCatalogue(provider, sibling.id, sibling.row) : null;

  const row: MediaModelPricing = {
    kind,
    label: candidate.displayName,
    vendor: candidate.vendor ?? sibling?.row.vendor ?? '',
    unit: candidate.quotedUnit ?? sibling?.row.unit ?? DEFAULT_UNIT_FOR_KIND[kind],
    variants: candidate.quotedUsd !== undefined ? [{ options: {}, usd: candidate.quotedUsd }] : [],
  };

  if (catalogue) {
    row.catalogue = catalogue;
  }

  return {
    type: 'media',
    provider,
    suggestedId: candidate.id,
    idNeedsConfirmation: true,
    sibling: sibling ? { id: sibling.id, sharedPrefix: sibling.sharedPrefix } : null,
    row,
  };
}

/** The prefilled family-policy LLM row for an Anthropic candidate — prices empty, caps shown (FR15). */
function buildLlmDraft(candidate: VendorModel): LlmAdoptDraft {
  const family = familyOf(candidate.id) ?? null;

  return {
    type: 'llm',
    provider: 'Anthropic',
    suggestedId: candidate.id,
    idNeedsConfirmation: true,
    family,
    policy: family ? FAMILY_POLICY[family] : null,
    contextWindow: candidate.contextWindow ?? null,
    maxOutputTokens: candidate.maxOutputTokens ?? null,
    rate: { inputPerMTok: null, outputPerMTok: null },
  };
}

/**
 * A prefilled row for adopting a candidate (FR13, FR15). A suggestion only: the admin confirms the id and
 * every field, and the row is validated like any other before it is saved as a draft.
 *
 * - Media: the wire family, offers and defaults are copied from the same-gateway row sharing the longest id
 *   prefix (its own catalogue fields, else the baked ones for its id; never its default flag), and the price
 *   variants start from the vendor's quoted price.
 * - Anthropic: a family-policy LLM row with the Models API's caps and empty prices.
 *
 * @param candidate - The vendor model to adopt.
 * @param active - The provider's active price list.
 * @param provider - Which price list the row is for.
 * @returns The draft.
 */
export function buildAdoptDraft(
  candidate: VendorModel,
  active: MarketPriceList,
  provider: MarketPriceProvider,
): AdoptDraft {
  if (provider === 'Anthropic') {
    return buildLlmDraft(candidate);
  }

  return buildMediaDraft(candidate, active, provider);
}
