/**
 * The KIE marketplace price list — types, validation, and price lookup (SPEC §4.6, spec/billing.md).
 *
 * ONE document holds every price the platform pays KIE: the LLM token rates (which
 * `billing/rates.ts` turns into `ModelRates`) and the per-task media prices (which the §4.16 media
 * routes will debit up-front). It replaces the `KIE_INPUT_DOLLARS` / `PREMIUM_*_DOLLARS` env vars:
 * prices are updated from the Admin panel ("Marketplace prices") as promoted, versioned, rollbackable
 * lists — doc-sync rules applied to money (`market-price-store.ts`) — never by editing a deploy's
 * environment.
 *
 * Everything in this file is PURE and exhaustively tested (`market-prices.spec.ts`), because every
 * consumer is a money path and every way a price list can be wrong is silent: a malformed list that
 * half-loads prices some models and not others; a zero price zero-rates a model forever; a media
 * variant that matches nothing refuses work the operator believes is priced.
 */
import { DEFAULT_MODEL } from '~/utils/constants';
import { FAMILY_POLICY, FAMILY_PREFIXES, familyOf, type CacheProfile } from '~/lib/modules/llm/model-families';
import type { MediaCatalogueFields, MediaOptionValue } from '~/lib/media/media-catalogue-types';
import { validateCatalogueList, validateCatalogueRow } from './catalogue-validation';
import { MODEL_RATES } from './baked-anthropic-prices';
import { closestPricedModel } from './family-price';
import type { ModelSlot, RungModels } from './model-tiers';

/**
 * USD per million tokens.
 *
 * ## The cache pair is OPTIONAL, and which rows may carry it is FAMILY POLICY (2026-08-04)
 *
 * The standing rule was flat: "cache rates are never quoted in the list — they derive (0.1x read /
 * 2.0x 1h write)". That was measured on KIE's Claude gateway and it stays exactly true there. It is
 * not true of the other two families KIE serves, so the rule is EXTENDED rather than broken:
 *
 *  - `claude-*` — `cacheWritePerMTok` is REFUSED (always 2x input). `cachedInputPerMTok` is OPTIONAL on
 *    the ANTHROPIC list (2026-12-21): Anthropic's read discount varies by model (0.1x, 0.05x, 0.025x), so
 *    an operator must be able to state a new model's without a code change. Omitted, it takes the closest
 *    version's discount (`rates.ts` `anthropicRates`). Any other gateway's claude row still refuses it.
 *  - `gpt-*` — the pair is REQUIRED, both halves or neither. KIE PUBLISHES Cached Input and Cache
 *    Writes prices for the 5.6 family, and they are not 0.1x/2.0x of input. Deriving them would
 *    invent a discount we cannot verify; quoting one half would leave the other derived off a rate it
 *    no longer matches — the `packMargin()` shape (two numbers, each locally sensible, disagreeing
 *    about what one thing costs), which is why atomicity is enforced rather than assumed.
 *  - `gemini-*` — the pair is REFUSED and cached tokens bill at FULL INPUT rate. KIE quotes no cached
 *    rate and their wire returns no cached-token counter, so there is no discount to grant and no
 *    surcharge to observe. Owner decision 2026-08-04: ship it, flagged, at full rate.
 *
 * `rates.ts` (`llmRatesFromList`) is the only reader of these two fields; it applies exactly the
 * policy above via `FAMILY_POLICY[...].cacheProfile`.
 */
export interface LlmMarketRate {
  inputPerMTok: number;
  outputPerMTok: number;

  /** The cached-input (cache read) price: required on GPT rows, optional on the Anthropic list's Claude rows. */
  cachedInputPerMTok?: number;

  /** GPT rows only (`cacheProfile: 'explicit-pair'`) — KIE's published Cache Writes price. */
  cacheWritePerMTok?: number;
}

/** The two optional cache keys, named once so validation and `rates.ts` cannot disagree about them. */
export const LLM_CACHE_RATE_KEYS = ['cachedInputPerMTok', 'cacheWritePerMTok'] as const;

/** The one list whose Claude rows may state a cache-read price: the vendor's own. */
const CLAUDE_CACHE_READ_PROVIDER = 'Anthropic';

const LLM_BASE_RATE_KEYS = ['inputPerMTok', 'outputPerMTok'] as const;

/**
 * The kinds a media row can price. Declared as a LIST, not a bare union, because validation, the
 * admin panel and the specs all need to enumerate it — three hand-written copies of one union is how
 * a new kind validates in one place and is refused in another.
 */
export const MEDIA_KINDS = ['image', 'video', 'audio'] as const;

export type MediaKind = (typeof MEDIA_KINDS)[number];

/**
 * How a variant's `usd` converts to a task price:
 *  - `per_image` / `per_video` / `per_request`: flat.
 *  - `per_second`: multiplied by the requested duration (which the request must therefore state).
 *  - `per_1k_chars`: multiplied by `textChars / 1000` (which the request must therefore state).
 *
 * The two scaling units REFUSE when their multiplier is missing, exactly as `per_second` always has:
 * a rate with no quantity is not a price, and assuming one bills a number nobody chose.
 */
export const MEDIA_UNITS = ['per_image', 'per_second', 'per_video', 'per_request', 'per_1k_chars'] as const;

export type MediaUnit = (typeof MEDIA_UNITS)[number];

/**
 * One priced configuration of a media model.
 *
 * `options` mirrors the fields we send in the KIE createTask request (resolution, mode, sound, …).
 * A variant PRICES a request when every option it declares matches the request's value for that key —
 * a subset match, so a variant that omits `sound` prices both sound settings (used where KIE prices
 * them identically, e.g. Kling 3.0 4K).
 */
export interface MediaPriceVariant {
  options: Record<string, string | number | boolean>;
  usd: number;
}

export interface MediaModelPricing {
  kind: MediaKind;

  /** Display name for the Admin panel and the media UI. */
  label: string;

  /** Who actually makes the model (Google, Kling, ByteDance…). KIE is the reseller, never the vendor. */
  vendor: string;

  unit: MediaUnit;

  /**
   * Other KIE model slugs that share this row's pricing (e.g. kling-2.6's text-to-video and
   * image-to-video slugs). Lookup by alias resolves to this row.
   */
  aliases?: string[];

  variants: MediaPriceVariant[];

  /**
   * How the model is sent, offered and shown (`data-driven-media-model-catalogue` P1). OPTIONAL: a row
   * without it — every row of a version promoted before the catalogue existed — takes the baked fields
   * for the same id when the catalogue is resolved (FR4), and a row with fields nowhere is hidden.
   */
  catalogue?: MediaCatalogueFields;
}

/**
 * Web search (§4.2) — a FLAT credit charge per billable `web_search` call, not a USD rate. Unlike LLM
 * and media (priced in USD, credits derived via the margin), search is a fixed credit toll the admin
 * sets directly. `0` means "do not bill search" (a legit config, e.g. when only the free DuckDuckGo
 * scrape is in use), which is why it is the one place a zero is allowed.
 */
export interface SearchMarketRate {
  /** Flat credits charged per billable search (SerpApi/Brave). Free providers never bill regardless. */
  creditsPerSearch: number;
}

export interface MarketPriceList {
  schemaVersion: 1;

  /** When these numbers were captured from KIE (ISO date). The admin panel shows it as staleness. */
  capturedAt: string;

  /** Where they came from — provenance for an audit, not machine-read. */
  source: string;

  llm: Record<string, LlmMarketRate>;
  media: Record<string, MediaModelPricing>;

  /**
   * OPTIONAL for backward-compatibility: a list promoted before search billing existed has no `search`
   * field and stays valid. Readers fall back to the baked rate via `searchCreditsFor`.
   */
  search?: SearchMarketRate;

  /**
   * OPTIONAL, ANTHROPIC LIST ONLY (OQ1, `data-driven-media-model-catalogue` T12): the model each rung
   * runs, chosen in Admin. A rung set here wins over `LLM_MODEL` / `PREMIUM_MODEL` / `PLATINUM_MODEL`;
   * an absent key returns that rung to its env var. `enhancer` is the prompt enhancer's model. A model this
   * list does not price borrows its closest sibling's price (`validateRungModels`). Read only through
   * `rates.ts` `configuredRungModel`.
   */
  rungs?: RungModels;
}

export const MARKET_PRICE_SCHEMA_VERSION = 1;

/** The only provider whose list may carry `rungs` — mirrors `model-tiers.ts` `RUNG_MODELS_PRICE_PROVIDER`. */
const RUNG_MODELS_PROVIDER = 'Anthropic';

/**
 * Every rung a `rungs` field may name, typed as a total record so adding a rung to `MODEL_TIER_IDS`
 * fails to compile here until validation learns it (a type-only import keeps this module pure).
 */
const RUNG_KEY_PRESENT: Record<ModelSlot, true> = { standard: true, premium: true, platinum: true, enhancer: true };

/** The rung keys `rungs` accepts, in ladder order. */
const RUNG_KEYS = Object.keys(RUNG_KEY_PRESENT) as ModelSlot[];

/** The model family a rung must name — Anthropic serves Claude only. */
const RUNG_MODEL_FAMILY = 'claude';

/*
 * ------------------------------------------------------------------------------------------------ *
 * Validation
 * ------------------------------------------------------------------------------------------------
 */

export type ValidationResult = { ok: true; list: MarketPriceList } | { ok: false; errors: string[] };

/**
 * A price must be a positive finite number. Zero is refused everywhere for the same reason `envMoney`
 * refused it: a free model does not exist, so `0` is a typo that would zero-rate real spend forever.
 */
function isPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The gateways whose price list is MEDIA-ONLY — they sell no LLM, so their `llm` table must be `{}`
 * (media-gateways T2: fal.ai renders images, video and sound and serves no model the agent runs on).
 *
 * Declared HERE, beside the rules it relaxes, rather than in `market-price-store.ts`: this module is
 * pure and the store imports it, so the reverse import would close a cycle. The store's
 * `MARKET_PRICE_PROVIDERS` must contain every name listed here (`market-price-store.spec.ts`).
 */
export const MEDIA_ONLY_PRICE_PROVIDERS = ['FAL'] as const;

/** True when `provider`'s list may (and must) carry no LLM rows. Exact match — never case-folded. */
export function isMediaOnlyPriceProvider(provider: string): boolean {
  return (MEDIA_ONLY_PRICE_PROVIDERS as readonly string[]).includes(provider);
}

/**
 * Full structural validation of an untrusted list — the wall every promotion passes through before it
 * can price anything (`market-price-store.ts` refuses to store a list this rejects).
 *
 * Collects EVERY error rather than throwing at the first: the admin fixing a pasted list needs the
 * whole picture, not a fix-one-refresh-repeat loop.
 *
 * 🔴 `provider` is REQUIRED, and it is what decides the LLM rules. For a media-only gateway
 * (`MEDIA_ONLY_PRICE_PROVIDERS`) the `llm` table must be EMPTY and the "price at least one model" and
 * "price the platform default" rules do not apply — there is no LLM turn for that list to bill. Every
 * other provider keeps both rules exactly as before. No default: a missing provider would validate a
 * fal list as an LLM list (refused for a reason the operator cannot fix) or, worse, the other way round
 * — an LLM list with no default row accepted because someone forgot the argument.
 */
export function validateMarketPriceList(value: unknown, provider: string): ValidationResult {
  const errors: string[] = [];
  const mediaOnly = isMediaOnlyPriceProvider(provider);

  if (!isPlainObject(value)) {
    return { ok: false, errors: ['The price list must be a JSON object.'] };
  }

  if (value.schemaVersion !== MARKET_PRICE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${MARKET_PRICE_SCHEMA_VERSION} (got ${JSON.stringify(value.schemaVersion)}).`);
  }

  if (typeof value.capturedAt !== 'string' || !value.capturedAt.trim()) {
    errors.push('capturedAt (ISO date string) is required — the admin panel shows it as price staleness.');
  }

  if (typeof value.source !== 'string' || !value.source.trim()) {
    errors.push('source (provenance string) is required.');
  }

  if (!isPlainObject(value.llm)) {
    errors.push(
      mediaOnly
        ? `llm must be an empty object — ${provider} is a media-only gateway and sells no LLM.`
        : 'llm must be an object of model → { inputPerMTok, outputPerMTok }.',
    );
  } else if (mediaOnly) {
    /*
     * A media-only list carrying LLM rows is refused rather than tolerated: nothing would ever bill
     * against them, so they would sit on the admin panel looking like prices the platform charges.
     */
    const rows = Object.keys(value.llm);

    if (rows.length > 0) {
      errors.push(
        `llm must be empty — ${provider} is a media-only gateway and sells no LLM, so rows ` +
          `[${rows.join(', ')}] would price nothing.`,
      );
    }
  } else {
    if (Object.keys(value.llm).length === 0) {
      // An empty LLM table would refuse every generation the moment it is promoted.
      errors.push('llm must price at least one model — an empty table cannot bill anything.');
    }

    /*
     * 🔴 THE PLATFORM DEFAULT MUST ALWAYS BE PRICED — a list may not omit it (owner rule, 2026-07-27).
     *
     * `ratesFor` bills an unpriced model at the MOST EXPENSIVE row (the safe direction for unknown
     * models), which for this table is the premium tier's rates — 2x the default's. A list that omits
     * the default row would therefore silently double-bill every ordinary generation the moment it
     * went live. Refused here, which closes BOTH doors: promotion (`promoteMarketPrices` runs this
     * before writing) and load (`loadVersion` re-validates stored bytes, so a legacy list missing the
     * row fails to load and the platform serves the BAKED list, which always prices the default).
     * The premium tier must NEVER be the fallback price of the default.
     */
    if (!isPlainObject(value.llm[DEFAULT_MODEL])) {
      errors.push(
        `llm must price the platform default model "${DEFAULT_MODEL}" — a list that omits the default ` +
          "would bill every ordinary generation at the most-expensive row's rates (the premium tier's).",
      );
    }

    for (const [model, rate] of Object.entries(value.llm)) {
      if (!isPlainObject(rate)) {
        errors.push(`llm["${model}"] must be an object.`);
        continue;
      }

      if (!isPrice(rate.inputPerMTok)) {
        errors.push(`llm["${model}"].inputPerMTok must be a positive number of USD per million tokens.`);
      }

      if (!isPrice(rate.outputPerMTok)) {
        errors.push(`llm["${model}"].outputPerMTok must be a positive number of USD per million tokens.`);
      }

      validateLlmCachePolicy(model, rate, provider, errors);
    }
  }

  if (!isPlainObject(value.media)) {
    errors.push('media must be an object of model → pricing (it may be empty).');
  } else {
    const seenSlugs = new Map<string, string>();

    for (const [model, pricing] of Object.entries(value.media)) {
      validateMediaModel(model, pricing, provider, errors);

      if (!isPlainObject(pricing)) {
        continue;
      }

      // Aliases and ids share one namespace: a duplicate would make a lookup silently ambiguous.
      const slugs = [model, ...(Array.isArray(pricing.aliases) ? (pricing.aliases as string[]) : [])];

      for (const slug of slugs) {
        const already = seenSlugs.get(slug);

        if (already !== undefined && already !== model) {
          errors.push(`"${slug}" is claimed by both "${already}" and "${model}" — a lookup would be ambiguous.`);
        }

        seenSlugs.set(slug, model);
      }
    }

    // One default per served role, live replacements for retired rows (FR2) — rules that need every row.
    validateCatalogueList(value.media, provider, errors);
  }

  /*
   * `search` is optional (a pre-search-billing list omits it). When present it must be well-formed;
   * unlike prices, a creditsPerSearch of 0 is allowed — it means "do not bill search".
   */
  if (value.search !== undefined) {
    if (!isPlainObject(value.search)) {
      errors.push('search must be an object of { creditsPerSearch }.');
    } else if (!isNonNegativeInteger(value.search.creditsPerSearch)) {
      errors.push('search.creditsPerSearch must be a whole number of credits ≥ 0 (0 = do not bill search).');
    } else if (Object.keys(value.search).length > 1) {
      const extras = Object.keys(value.search).filter((k) => k !== 'creditsPerSearch');
      errors.push(`search has unsupported keys [${extras.join(', ')}] — only creditsPerSearch.`);
    }
  }

  if (value.rungs !== undefined) {
    validateRungModels(value.rungs, value.llm, provider, errors);
  }

  return errors.length ? { ok: false, errors } : { ok: true, list: value as unknown as MarketPriceList };
}

/**
 * Per-family cache-rate policy for one llm row — see `LlmMarketRate` for why the flat rule became
 * a family one.
 *
 * Every error is PUSHED, never thrown: an admin fixing a pasted list needs the whole picture, and a
 * half-pair on a gpt row plus a quoted pair on a claude row must both be reported on the same pass.
 */
function validateLlmCachePolicy(
  model: string,
  rate: Record<string, unknown>,
  provider: string,
  errors: string[],
): void {
  const family = familyOf(model);

  if (!family) {
    /*
     * An unknown family is refused rather than defaulted, for the same reason `requireFamily` throws
     * at model resolution: we would be pricing a model whose wire — and therefore whose cache
     * economics — we cannot name. A priced-but-unserveable row is the "priced but not LISTED" trap
     * (kie-wire.ts) approached from the other side.
     */
    errors.push(
      `llm["${model}"] does not name a known model family — ids must start with ` +
        `${FAMILY_PREFIXES.map(([prefix]) => prefix).join(', ')}. ` +
        'A pricing FEED uses display names (gpt-5.6-sol); the price list is keyed by the API id (gpt-5-6-sol).',
    );

    return;
  }

  const profile: CacheProfile = FAMILY_POLICY[family].cacheProfile;
  const quoted = LLM_CACHE_RATE_KEYS.filter((key) => rate[key] !== undefined);
  const mayQuoteRead = profile === 'derived' && provider === CLAUDE_CACHE_READ_PROVIDER;
  const allowed: readonly string[] =
    profile === 'explicit-pair'
      ? [...LLM_BASE_RATE_KEYS, ...LLM_CACHE_RATE_KEYS]
      : mayQuoteRead
        ? [...LLM_BASE_RATE_KEYS, 'cachedInputPerMTok']
        : LLM_BASE_RATE_KEYS;

  const extras = Object.keys(rate).filter((key) => !allowed.includes(key));

  if (extras.length) {
    const why =
      profile === 'derived'
        ? mayQuoteRead
          ? 'only cachedInputPerMTok may be added; cache writes are always 2x input'
          : 'cache rates derive (0.1x read, 2.0x write) and cannot be quoted here'
        : profile === 'none'
          ? 'no vendor quotes a cached rate for this family, so cache rates cannot be quoted here — ' +
            'cached tokens bill at the full input rate'
          : `only ${[...LLM_BASE_RATE_KEYS, ...LLM_CACHE_RATE_KEYS].join('/')} are supported`;

    errors.push(`llm["${model}"] has unsupported keys [${extras.join(', ')}] — ${why}.`);
  }

  if (mayQuoteRead && rate.cachedInputPerMTok !== undefined) {
    // A cache read above the input price is a typo (0.10 entered as 10), never a discount.
    if (!isPrice(rate.cachedInputPerMTok) || Number(rate.cachedInputPerMTok) > Number(rate.inputPerMTok)) {
      errors.push(
        `llm["${model}"].cachedInputPerMTok must be a positive number of USD per million tokens, no higher than ` +
          'inputPerMTok.',
      );
    }
  }

  if (profile !== 'explicit-pair') {
    return;
  }

  /*
   * BOTH, ATOMICALLY. A row quoting only Cached Input would leave the write rate derived at 2.0x of an
   * input rate KIE does not use for writes — a row half-priced from each source, which is exactly the
   * failure the old flat refusal was protecting against, surviving into the family that needs quotes.
   * A row quoting NEITHER is the same bug with both halves derived, and is refused for the same reason.
   */
  for (const key of LLM_CACHE_RATE_KEYS) {
    if (rate[key] !== undefined && !isPrice(rate[key])) {
      errors.push(`llm["${model}"].${key} must be a positive number of USD per million tokens.`);
    }
  }

  if (quoted.length !== LLM_CACHE_RATE_KEYS.length) {
    const missing = LLM_CACHE_RATE_KEYS.filter((key) => rate[key] === undefined);

    errors.push(
      `llm["${model}"] must quote both cache rates — missing [${missing.join(', ')}]. KIE publishes ` +
        'Cached Input and Cache Writes prices for this family and neither derives from input, so a ' +
        'partly-quoted row bills a cache class against a rate that does not apply to it.',
    );
  }
}

/**
 * The optional `rungs` field: Anthropic's list only, known rung keys only, and every named model a
 * `claude-*` id that has a price or can borrow one. Each error names its rung, so a refused promotion says which
 * selector to fix. Errors are pushed, never thrown — the admin needs the whole picture.
 *
 * @param rungs - The untrusted `rungs` value.
 * @param llm - The same list's untrusted `llm` table (the prices a rung must be found in).
 * @param provider - The list's provider; any other than Anthropic is refused outright.
 * @param errors - Collects every problem found.
 */
function validateRungModels(rungs: unknown, llm: unknown, provider: string, errors: string[]): void {
  if (provider !== RUNG_MODELS_PROVIDER) {
    errors.push(
      `rungs is only allowed on the ${RUNG_MODELS_PROVIDER} list — ${provider} serves no chat model, so a ` +
        'rung chosen here would name a model nothing runs.',
    );

    return;
  }

  if (!isPlainObject(rungs)) {
    errors.push('rungs must be an object of { standard?, premium?, platinum?, enhancer? } → model id.');
    return;
  }

  const unknownKeys = Object.keys(rungs).filter((key) => !RUNG_KEYS.includes(key as ModelSlot));

  if (unknownKeys.length) {
    errors.push(`rungs has unsupported keys [${unknownKeys.join(', ')}] — only ${RUNG_KEYS.join(', ')}.`);
  }

  const pricedRows = isPlainObject(llm) ? llm : {};

  for (const rung of RUNG_KEYS) {
    const model = rungs[rung];

    if (model === undefined) {
      continue;
    }

    if (typeof model !== 'string' || !model.trim() || model !== model.trim()) {
      errors.push(
        `rungs.${rung} must be a model id with no surrounding spaces — remove the key to use the environment variable.`,
      );
      continue;
    }

    if (familyOf(model) !== RUNG_MODEL_FAMILY) {
      errors.push(`rungs.${rung} "${model}" is not a claude-* model — ${RUNG_MODELS_PROVIDER} serves Claude only.`);
      continue;
    }

    /* An unpriced version of a priced family is billed at its closest sibling's price (`family-price.ts`). */
    if (
      !isPlainObject(pricedRows[model]) &&
      !closestPricedModel(model, Object.keys({ ...MODEL_RATES, ...pricedRows }))
    ) {
      errors.push(
        `rungs.${rung} "${model}" is not priced in this list — add its llm row, or clear the rung to use ` +
          'the environment variable. An unpriced rung cannot be billed.',
      );
    }
  }
}

/** A whole, non-negative number of credits (search's flat toll — 0 allowed, unlike a USD price). */
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * The flat credits a billable `web_search` costs, from the active list — falling back to the baked rate
 * for a list promoted before search billing existed. The one door billing and the Admin display share.
 */
export function searchCreditsFor(list: MarketPriceList, bakedFallback: SearchMarketRate): number {
  return list.search?.creditsPerSearch ?? bakedFallback.creditsPerSearch;
}

/**
 * One media row's structure, prices and — when present — its catalogue fields.
 *
 * @param model - The row id, named in every error.
 * @param pricing - The untrusted row.
 * @param provider - The list's provider; catalogue families must belong to it.
 * @param errors - Every problem found is pushed here.
 */
function validateMediaModel(model: string, pricing: unknown, provider: string, errors: string[]): void {
  if (!isPlainObject(pricing)) {
    errors.push(`media["${model}"] must be an object.`);
    return;
  }

  if (!MEDIA_KINDS.includes(pricing.kind as MediaKind)) {
    errors.push(`media["${model}"].kind must be one of: ${MEDIA_KINDS.join(', ')}.`);
  }

  if (typeof pricing.label !== 'string' || !pricing.label.trim()) {
    errors.push(`media["${model}"].label is required.`);
  }

  if (typeof pricing.vendor !== 'string' || !pricing.vendor.trim()) {
    errors.push(`media["${model}"].vendor is required.`);
  }

  if (!MEDIA_UNITS.includes(pricing.unit as MediaUnit)) {
    errors.push(`media["${model}"].unit must be one of: ${MEDIA_UNITS.join(', ')}.`);
  }

  if (pricing.aliases !== undefined) {
    if (!Array.isArray(pricing.aliases) || pricing.aliases.some((a) => typeof a !== 'string' || !a.trim())) {
      errors.push(`media["${model}"].aliases must be an array of non-empty strings.`);
    }
  }

  if (!Array.isArray(pricing.variants) || pricing.variants.length === 0) {
    errors.push(`media["${model}"].variants must be a non-empty array — a model with no priced variant cannot run.`);
    return;
  }

  const seenOptionSets = new Set<string>();

  for (const [i, variant] of pricing.variants.entries()) {
    if (!isPlainObject(variant)) {
      errors.push(`media["${model}"].variants[${i}] must be an object.`);
      continue;
    }

    if (!isPrice(variant.usd)) {
      errors.push(`media["${model}"].variants[${i}].usd must be a positive number of US dollars.`);
    }

    if (!isPlainObject(variant.options)) {
      errors.push(`media["${model}"].variants[${i}].options must be an object (it may be empty).`);
      continue;
    }

    for (const [key, optionValue] of Object.entries(variant.options)) {
      const t = typeof optionValue;

      if (t !== 'string' && t !== 'number' && t !== 'boolean') {
        errors.push(`media["${model}"].variants[${i}].options["${key}"] must be a string, number or boolean.`);
      }
    }

    /*
     * Two variants with identical options would price one request two ways, and which one wins would
     * be array order — a coin flip wearing a price tag.
     */
    const signature = JSON.stringify(
      Object.entries(variant.options)
        .map(([k, v]) => [k, v] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    );

    if (seenOptionSets.has(signature)) {
      errors.push(`media["${model}"] has two variants with identical options ${signature} — ambiguous pricing.`);
    }

    seenOptionSets.add(signature);
  }

  /*
   * A malformed variant is already an error above; asking `lookupMediaPrice` about it would throw, so
   * the offers are then checked for shape only and their pricing is judged on the corrected list.
   */
  const variantsWellFormed = pricing.variants.every(
    (variant) => isPlainObject(variant) && isPlainObject(variant.options),
  );
  const priceCheck = variantsWellFormed ? rowPriceCheck(model, pricing) : () => true;

  validateCatalogueRow(model, pricing, provider, errors, priceCheck);
}

/**
 * The price check the catalogue validation asks of one row: does any of ITS variants price this offered
 * combination? Runs the real `lookupMediaPrice` over a one-row list, so validation and the quote can
 * never disagree about what matches (case-insensitive strings, most-specific subset wins).
 */
function rowPriceCheck(
  model: string,
  pricing: Record<string, unknown>,
): (options: Record<string, MediaOptionValue>, durationSeconds: number) => boolean {
  const singleRowList = { media: { [model]: pricing as unknown as MediaModelPricing } } as MarketPriceList;

  return (options, durationSeconds) =>
    lookupMediaPrice(singleRowList, {
      model,
      options,
      durationSeconds,
      textChars: CATALOGUE_CHECK_TEXT_CHARS,
    }) !== null;
}

/** The text length a per-1k-characters row is asked about when validation checks its offers. */
const CATALOGUE_CHECK_TEXT_CHARS = 1000;

/*
 * ------------------------------------------------------------------------------------------------ *
 * Lookup
 * ------------------------------------------------------------------------------------------------
 */

/** Resolve a model slug (or alias) to its media pricing row, or null. */
export function findMediaModel(
  list: MarketPriceList,
  model: string,
): { id: string; pricing: MediaModelPricing } | null {
  const direct = list.media[model];

  if (direct) {
    return { id: model, pricing: direct };
  }

  for (const [id, pricing] of Object.entries(list.media)) {
    if (pricing.aliases?.includes(model)) {
      return { id, pricing };
    }
  }

  return null;
}

export interface MediaPriceQuery {
  /** The KIE model slug the createTask request will name. */
  model: string;

  /** The request options (resolution, mode, sound, durationSeconds, imageInput…). */
  options: Record<string, string | number | boolean>;

  /** Required for `per_second` models — the price is meaningless without it. */
  durationSeconds?: number;

  /**
   * Required for `per_1k_chars` models (ElevenLabs speech) — the characters KIE will bill for, i.e.
   * the text being spoken. Same rule as `durationSeconds`: absent means REFUSE, never assume.
   */
  textChars?: number;
}

export interface MediaPrice {
  /** The canonical model id the price came from (aliases resolve). */
  model: string;

  /** The task's total raw cost to us, USD. What the credit charge is computed FROM. */
  usd: number;

  unit: MediaUnit;
  variant: MediaPriceVariant;
}

/**
 * Price a media generation request, or return null — and null means REFUSE, never guess.
 *
 * Matching: a variant applies when every option it declares equals the request's value for that key
 * (subset match). The MOST SPECIFIC applicable variant wins (most declared options), so a catch-all
 * row can coexist with a priced special case. Ties in specificity cannot price two ways because
 * validation refuses duplicate option sets.
 *
 * ⚠️ There is deliberately NO most-expensive fallback here, unlike `ratesFor`. LLM settlement happens
 * AFTER spend, where over-charging ourselves is the safe direction; media debits happen BEFORE spend,
 * where the safe direction is to not spend at all.
 */
export function lookupMediaPrice(list: MarketPriceList, query: MediaPriceQuery): MediaPrice | null {
  const found = findMediaModel(list, query.model);

  if (!found) {
    return null;
  }

  const { id, pricing } = found;

  let best: MediaPriceVariant | null = null;
  let bestSpecificity = -1;

  for (const variant of pricing.variants) {
    const keys = Object.keys(variant.options);
    const applies = keys.every((key) => variantOptionMatches(variant.options[key], query.options[key]));

    if (applies && keys.length > bestSpecificity) {
      best = variant;
      bestSpecificity = keys.length;
    }
  }

  if (!best) {
    return null;
  }

  if (pricing.unit === 'per_second') {
    const duration = query.durationSeconds;

    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
      // A per-second price with no duration is not a price. Refuse, don't assume a duration.
      return null;
    }

    return { model: id, usd: best.usd * duration, unit: pricing.unit, variant: best };
  }

  if (pricing.unit === 'per_1k_chars') {
    const chars = query.textChars;

    if (typeof chars !== 'number' || !Number.isFinite(chars) || chars <= 0) {
      // Same refusal as per_second: a rate per thousand characters with no characters is not a price.
      return null;
    }

    return { model: id, usd: (best.usd * chars) / 1000, unit: pricing.unit, variant: best };
  }

  return { model: id, usd: best.usd, unit: pricing.unit, variant: best };
}

/**
 * String option values compare case-insensitively: KIE's own docs and feed mix `4K`/`4k` and
 * `720P`/`720p`, and a price that fails to match because of a capital letter is a refusal the
 * operator cannot see coming. Numbers and booleans compare strictly.
 */
function variantOptionMatches(variantValue: string | number | boolean, requestValue: unknown): boolean {
  if (typeof variantValue === 'string' && typeof requestValue === 'string') {
    return variantValue.toLowerCase() === requestValue.toLowerCase();
  }

  return variantValue === requestValue;
}
