/**
 * The RESOLVED media catalogue (SPEC §4.16, `data-driven-media-model-catalogue` P4) — which models a
 * gateway shows and serves, with their offers and defaults, decided by one pure function.
 *
 * `resolveMediaCatalogue(list, provider, testRecords)` reads a price list (the active one, or the baked
 * one) and the gateway's admin test-render records. A model is VISIBLE when all of these hold:
 *  - it has catalogue fields, its own or the baked row's for the same id (FR4);
 *  - its family is one the code implements, on this gateway;
 *  - it is not retired;
 *  - it has at least one price variant;
 *  - it is TESTED: the baked catalogue holds the same id with the same family, or a passing test record
 *    exists for that id with that family (§8f.7 — a model ships only after a live probe).
 *
 * Every consumer asks the same helpers — `catalogueModels`, `defaultModelFor`, `nativeAlphaModelFor`,
 * `cutoutModelFor`, `checkMediaRequest` — so the panel, the agent tools and the money path cannot
 * disagree about what a gateway offers. The catalogue carries no prices: callers that need one still
 * ask `lookupMediaPrice`.
 *
 * Client-safe and pure: no `~/lib/.server/**` import, no I/O. The price list is read through the
 * structural `CatalogueSourceList`, which the server's `MarketPriceList` satisfies.
 */
import { BAKED_CATALOGUE, BAKED_RETIRED_MEDIA_MODELS, bakedCatalogueFields, isMediaGateway } from './baked-catalogue';
import {
  KIND_FOR_ROLE,
  type MediaCatalogueFields,
  type MediaGateway,
  type MediaModelCapabilities,
  type MediaModelRetirement,
  type MediaOptionValue,
  type MediaRole,
  type ModelTestRecords,
  type WireEndpoint,
} from './media-catalogue-types';
import { sameOptionValue, wireFamilyFor, type WireFamilyId } from './wire-families';

/** The part of a price-list media row resolution reads. `MediaModelPricing` satisfies it. */
export interface CatalogueSourceRow {
  /** The price-list kind (`image`, `video`, `audio`). */
  kind: string;

  /** The row's display label. */
  label: string;

  /** Other ids that resolve to this row. */
  aliases?: readonly string[];

  /** The priced variants; only their count matters here. */
  variants: readonly unknown[];

  /** The row's own catalogue fields, when it carries any. */
  catalogue?: MediaCatalogueFields;
}

/** The part of a price list resolution reads. `MarketPriceList` satisfies it. */
export interface CatalogueSourceList {
  media: Readonly<Record<string, CatalogueSourceRow>>;
}

/** One visible model: everything the panel, the tools and the money path need, and no price. */
export interface CatalogueModel {
  /** The price-list id the request names. */
  id: string;

  /** The price row's label. */
  label: string;

  /** What the model is used for (from its family). */
  role: MediaRole;

  /** The price-list kind the role implies (`image`, `video`, `audio`). */
  kind: 'image' | 'video' | 'audio';

  /** The wire family its request is built with. */
  family: WireFamilyId;

  /** The endpoint its task is created and polled on. */
  endpoint: WireEndpoint;

  /** Each offered option's values, in panel order. */
  offers: Readonly<Record<string, ReadonlyArray<MediaOptionValue>>>;

  /** Each offered option's default. */
  defaults: Readonly<Record<string, MediaOptionValue>>;

  /** What the model can do beyond its family's base body (absent flags are false). */
  capabilities: Readonly<MediaModelCapabilities>;

  /** True when this is its gateway's default for its role. */
  isDefault: boolean;

  /** Other ids that resolve to this model. */
  aliases: readonly string[];

  /** Whether the fields came from the list's own row or, for an older list, from the baked row (FR4). */
  fieldsFrom: 'row' | 'baked';
}

/** Why a priced model is not visible. */
export type HiddenReason = 'no-catalogue-fields' | 'unknown-family' | 'retired' | 'unpriced' | 'untested';

/** A priced model the catalogue hides, and why — Admin shows these; requests for them are refused. */
export interface HiddenCatalogueModel {
  /** The price-list id. */
  id: string;

  /** Why it is hidden. */
  reason: HiddenReason;

  /** The family its fields name, when they name one the code implements. */
  family: WireFamilyId | null;
}

/** One gateway's resolved catalogue. */
export interface MediaCatalogue {
  /** The gateway it was resolved for. */
  provider: MediaGateway;

  /** Every visible model, in list order. */
  models: readonly CatalogueModel[];

  /** Every priced model that is hidden, in list order. */
  hidden: readonly HiddenCatalogueModel[];

  /** Every retired id with its retirement — priced retired rows and the baked retired-ids table. */
  retired: Readonly<Record<string, MediaModelRetirement>>;
}

/** The outcome of resolving one row: visible, or hidden for a reason. */
type RowResolution = { visible: CatalogueModel } | { hidden: HiddenCatalogueModel };

/**
 * Resolve a gateway's catalogue from a price list and its test records (P4).
 *
 * @param list - The active (or baked) price list of the gateway.
 * @param provider - The gateway. Anything but `KIE` / `FAL` resolves to an empty catalogue.
 * @param testRecords - The gateway's admin test-render records, keyed by model id (empty for none).
 * @returns The visible models in list order, the hidden ones with their reasons, and the retired ids.
 */
export function resolveMediaCatalogue(
  list: CatalogueSourceList,
  provider: string,
  testRecords: ModelTestRecords = {},
): MediaCatalogue {
  if (!isMediaGateway(provider)) {
    return { provider: 'KIE', models: [], hidden: [], retired: {} };
  }

  const models: CatalogueModel[] = [];
  const hidden: HiddenCatalogueModel[] = [];
  const retired: Record<string, MediaModelRetirement> = { ...BAKED_RETIRED_MEDIA_MODELS[provider] };

  for (const [id, row] of Object.entries(list.media)) {
    const fields = row.catalogue ?? bakedCatalogueFields(provider, id);

    if (fields?.retired) {
      retired[id] = fields.retired;
    }

    const resolution = resolveRow(provider, id, row, testRecords);

    if ('visible' in resolution) {
      models.push(resolution.visible);
    } else {
      hidden.push(resolution.hidden);
    }
  }

  return { provider, models, hidden, retired };
}

/** One row's visibility under P4's rules, checked in the order the reasons are listed. */
function resolveRow(
  provider: MediaGateway,
  id: string,
  row: CatalogueSourceRow,
  testRecords: ModelTestRecords,
): RowResolution {
  const ownFields = row.catalogue;
  const fields = ownFields ?? bakedCatalogueFields(provider, id);

  if (!fields) {
    return { hidden: { id, reason: 'no-catalogue-fields', family: null } };
  }

  const family = wireFamilyFor(fields.family);

  if (!family || family.gateway !== provider) {
    return { hidden: { id, reason: 'unknown-family', family: null } };
  }

  if (fields.retired) {
    return { hidden: { id, reason: 'retired', family: family.id } };
  }

  if (row.variants.length === 0) {
    return { hidden: { id, reason: 'unpriced', family: family.id } };
  }

  if (!isTested(provider, id, family.id, testRecords)) {
    return { hidden: { id, reason: 'untested', family: family.id } };
  }

  return {
    visible: {
      id,
      label: row.label,
      role: family.role,
      kind: KIND_FOR_ROLE[family.role],
      family: family.id,
      endpoint: family.endpoint,
      offers: fields.offers,
      defaults: fields.defaults,
      capabilities: fields.capabilities ?? {},
      isDefault: fields.isDefault === true,
      aliases: row.aliases ?? [],
      fieldsFrom: ownFields ? 'row' : 'baked',
    },
  };
}

/**
 * A model is tested when the baked catalogue sends the same id with the same family (it is what the
 * platform has always sent), or an admin test render of that id with that family passed.
 */
function isTested(provider: MediaGateway, id: string, family: WireFamilyId, testRecords: ModelTestRecords): boolean {
  if (bakedCatalogueFields(provider, id)?.family === family) {
    return true;
  }

  const record = Object.hasOwn(testRecords, id) ? testRecords[id] : undefined;

  return record?.passed === true && record.family === family;
}

/** The one variant a baked stand-in row carries; resolution only counts variants, never prices them. */
const BAKED_STAND_IN_VARIANT: Readonly<Record<string, never>> = {};

/** Memoised baked catalogues — the baked data never changes at runtime. */
const bakedCatalogues = new Map<MediaGateway, MediaCatalogue>();

/**
 * The catalogue a gateway resolves to with nothing promoted, built from `baked-catalogue.ts` alone so
 * client code can use it (the baked PRICE lists are server-only).
 *
 * Equivalent to `resolveMediaCatalogue(BAKED_<gateway>_PRICES, provider, {})`: every baked id is
 * tested by definition and priced by construction — the baked price lists attach these exact fields
 * by id, and `catalogue-resolution.spec.ts` asserts the two resolutions are identical. The default
 * argument Phase 2's catalogue parameters take, and the panel's offline fallback.
 *
 * @param provider - The gateway; anything but `KIE` / `FAL` gives an empty catalogue.
 */
export function bakedMediaCatalogue(provider: string): MediaCatalogue {
  if (!isMediaGateway(provider)) {
    return resolveMediaCatalogue({ media: {} }, provider);
  }

  const cached = bakedCatalogues.get(provider);

  if (cached) {
    return cached;
  }

  const media: Record<string, CatalogueSourceRow> = {};

  for (const model of BAKED_CATALOGUE[provider]) {
    const family = wireFamilyFor(model.fields.family);

    if (!family) {
      continue;
    }

    // One stand-in variant: the real rows are priced by construction (see above).
    media[model.id] = {
      kind: KIND_FOR_ROLE[family.role],
      label: model.label,
      aliases: model.aliases,
      variants: [BAKED_STAND_IN_VARIANT],
      catalogue: model.fields,
    };
  }

  const catalogue = resolveMediaCatalogue({ media }, provider);
  bakedCatalogues.set(provider, catalogue);

  return catalogue;
}

/** The visible models of one role, in list order. */
export function catalogueModels(catalogue: MediaCatalogue, role: MediaRole): CatalogueModel[] {
  return catalogue.models.filter((model) => model.role === role);
}

/** The visible model a request names, by id or alias (whitespace-trimmed), or `null`. */
export function findCatalogueModel(catalogue: MediaCatalogue, modelId: string): CatalogueModel | null {
  const id = modelId.trim();

  return catalogue.models.find((model) => model.id === id || model.aliases.includes(id)) ?? null;
}

/**
 * The model a role uses when a request names none: the visible model flagged `isDefault`, else the
 * first visible model of the role in list order — so a promoted list that does not price the flagged
 * default still serves (KIE: Nano Banana 3, then Nano Banana 2, as `IMAGE_DEFAULT_PREFERENCE` did) —
 * or `null` when the gateway serves the role not at all.
 */
export function defaultModelFor(catalogue: MediaCatalogue, role: MediaRole): CatalogueModel | null {
  const inRole = catalogueModels(catalogue, role);

  return inRole.find((model) => model.isDefault) ?? inRole[0] ?? null;
}

/**
 * The model a transparent image renders on in ONE task — the first visible native-alpha image model in
 * list order — or `null` when the gateway has none (transparency then needs the cut-out pass).
 *
 * @param preferred - The requested model; it wins when it is itself visible and native-alpha.
 */
export function nativeAlphaModelFor(catalogue: MediaCatalogue, preferred?: string): CatalogueModel | null {
  const capable = catalogueModels(catalogue, 'image').filter((model) => model.capabilities.nativeAlpha === true);
  const requested = preferred ? capable.find((model) => model.id === preferred.trim()) : undefined;

  return requested ?? capable[0] ?? null;
}

/** The gateway's cut-out pass (stage 2 of a transparent image), or `null` when it has none visible. */
export function cutoutModelFor(catalogue: MediaCatalogue): CatalogueModel | null {
  const cutouts = catalogueModels(catalogue, 'cutout');

  return cutouts.find((model) => model.isDefault) ?? cutouts[0] ?? null;
}

/** Why a hidden model cannot run, as the refusal states it. */
const HIDDEN_REFUSALS: Readonly<Record<HiddenReason, string>> = {
  'no-catalogue-fields': 'has no catalogue entry (no wire family), so the platform will not guess how to send it',
  'unknown-family': 'names a wire family this gateway does not implement',
  retired: 'is retired',
  unpriced: 'has no priced variant',
  untested: 'has not passed a test render with its wire family yet',
};

/**
 * Why a request cannot run against this catalogue — a sentence for a refusal BEFORE any debit — or
 * `null` when the model is visible and every offered option the request states is one it offers.
 *
 * Only OFFERED options are checked: keys a model does not offer (a delivery hint such as `transparent`,
 * a free-text voice id or lyrics) are validated elsewhere and pass through here untouched. Strings
 * compare case-insensitively, as prices do.
 *
 * @param catalogue - The gateway's resolved catalogue.
 * @param model - The requested model id (or alias).
 * @param options - The request options.
 * @param durationSeconds - The request's clip length in seconds, checked against a `durationSeconds` offer.
 */
export function checkMediaRequest(
  catalogue: MediaCatalogue,
  model: string,
  options: Readonly<Record<string, unknown>>,
  durationSeconds?: number,
): string | null {
  const id = model.trim();
  const entry = findCatalogueModel(catalogue, id);

  if (!entry) {
    return unavailableRefusal(catalogue, id);
  }

  for (const [key, offered] of Object.entries(entry.offers)) {
    const value = key === 'durationSeconds' ? (durationSeconds ?? options.durationSeconds) : options[key];

    if (value === undefined) {
      continue;
    }

    if (!offered.some((choice) => sameOptionValue(choice, value))) {
      return (
        `"${entry.id}" does not offer ${key} ${JSON.stringify(value)} — it offers ` +
        `${offered.map((choice) => JSON.stringify(choice)).join(', ')}.`
      );
    }
  }

  return null;
}

/** The refusal for a model the catalogue does not show: retired, hidden for a reason, or unknown. */
function unavailableRefusal(catalogue: MediaCatalogue, id: string): string {
  const retirement = Object.hasOwn(catalogue.retired, id) ? catalogue.retired[id] : undefined;

  if (retirement) {
    return retirement.message;
  }

  const hidden = catalogue.hidden.find((model) => model.id === id);
  const available = catalogue.models
    .filter((model) => model.role !== 'cutout')
    .map((model) => model.id)
    .join(', ');

  if (hidden) {
    return `"${id}" ${HIDDEN_REFUSALS[hidden.reason]}, so it cannot run on ${catalogue.provider}. Available: ${available || '(none)'}.`;
  }

  return `"${id}" is not in the ${catalogue.provider} media catalogue, so it cannot run. Available: ${available || '(none)'}.`;
}
