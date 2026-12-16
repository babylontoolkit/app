/**
 * Promotion validation for the media catalogue fields (SPEC §4.6, `data-driven-media-model-catalogue`
 * T2, FR2).
 *
 * A price list's media rows may carry an optional `catalogue` object (`MediaCatalogueFields`). It is
 * validated as strictly as the prices beside it, because it decides how a paid request is sent: a
 * family the code does not implement, an option the body cannot carry or an offered choice no price
 * variant matches would each be debited and then fail at the vendor, or be refused on every request.
 *
 * Two entry points, both called from `validateMarketPriceList` and both PUSHING every error rather
 * than throwing, so an admin sees the whole picture in one pass:
 *  - `validateCatalogueRow` — one row's fields against its family and its own variants;
 *  - `validateCatalogueList` — the rules that need every row: one default per served role, and
 *    retired rows pointing at a live replacement.
 *
 * A row without `catalogue` is valid (FR4): it takes the baked fields for its id when the catalogue is
 * resolved, and a stored version from before this feature must keep loading.
 */
import { bakedCatalogueFields } from '~/lib/media/baked-catalogue';
import {
  KIND_FOR_ROLE,
  MEDIA_CAPABILITY_KEYS,
  ROLES_WITH_DEFAULT,
  type MediaOptionValue,
  type MediaRole,
} from '~/lib/media/media-catalogue-types';
import {
  WIRE_FAMILY_IDS,
  describeSchema,
  priceKeyFor,
  sameOptionValue,
  schemaAccepts,
  wireFamilyFor,
  type WireFamily,
} from '~/lib/media/wire-families';

/**
 * Answers whether the row being validated prices one offered combination.
 * `options` are already in price-list vocabulary; `durationSeconds` is always a positive number so a
 * per-second row can be asked at all.
 */
export type OfferPriceCheck = (options: Record<string, MediaOptionValue>, durationSeconds: number) => boolean;

/** The keys a `catalogue` object may carry — anything else is a typo that would be silently ignored. */
const CATALOGUE_KEYS: readonly string[] = ['family', 'offers', 'defaults', 'capabilities', 'isDefault', 'retired'];

/** The keys a `retired` object must carry. */
const RETIREMENT_KEYS: readonly string[] = ['replacement', 'retiredOn', 'message'];

/** The most offered combinations one row may ask the price check about; past this the offers are refused. */
const MAX_PRICE_COMBINATIONS = 2048;

/** How many unpriced combinations one row reports before summarising the rest. */
const MAX_REPORTED_UNPRICED = 3;

/** The clip length used to ask a per-second row about a combination that names none. */
const PLACEHOLDER_DURATION_SECONDS = 1;

/** An ISO calendar date, optionally with a time (`2026-12-09`, `2026-12-09T00:00:00Z`). */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/;

/** A plain JSON object (not an array, not null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A non-empty, non-blank string. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** The label a row's errors start with, e.g. `media["kling-3.0/video"].catalogue`. */
function rowLabel(model: string): string {
  return `media["${model}"].catalogue`;
}

/**
 * Validate one row's catalogue fields. Does nothing for a row without `catalogue`.
 *
 * @param model - The row id, named in every error.
 * @param pricing - The untrusted row (its `kind` and `variants` are read).
 * @param provider - The price list's provider; a family of another gateway is refused.
 * @param errors - Every problem found is pushed here.
 * @param isPriced - Asks the row's own variants whether an offered combination is priced.
 */
export function validateCatalogueRow(
  model: string,
  pricing: Record<string, unknown>,
  provider: string,
  errors: string[],
  isPriced: OfferPriceCheck,
): void {
  const fields = pricing.catalogue;

  if (fields === undefined) {
    return;
  }

  const label = rowLabel(model);

  if (!isPlainObject(fields)) {
    errors.push(`${label} must be an object of { family, offers, defaults, … }.`);
    return;
  }

  const extras = Object.keys(fields).filter((key) => !CATALOGUE_KEYS.includes(key));

  if (extras.length > 0) {
    errors.push(`${label} has unsupported keys [${extras.join(', ')}] — only ${CATALOGUE_KEYS.join(', ')}.`);
  }

  const family = validateFamily(label, fields.family, provider, errors);

  if (family && typeof pricing.kind === 'string' && KIND_FOR_ROLE[family.role] !== pricing.kind) {
    errors.push(
      `${label}.family "${family.id}" renders ${family.role}, but the row is priced as kind "${pricing.kind}" — ` +
        `a ${family.role} model must be kind "${KIND_FOR_ROLE[family.role]}".`,
    );
  }

  const offers = validateOffers(label, fields.offers, family, errors);
  validateDefaults(label, fields.defaults, offers, errors);
  validateCapabilities(label, fields.capabilities, errors);

  if (fields.isDefault !== undefined && typeof fields.isDefault !== 'boolean') {
    errors.push(`${label}.isDefault must be true or false.`);
  }

  validateRetirementShape(label, fields.retired, errors);

  if (fields.retired !== undefined && fields.isDefault === true) {
    errors.push(`${label} is retired and cannot be its gateway's default.`);
  }

  if (family && offers) {
    validateOffersArePriced(label, family, offers, fields.capabilities, pricing.variants, errors, isPriced);
  }
}

/** The family the row names, or null (with an error) when it is unknown or another gateway's. */
function validateFamily(label: string, value: unknown, provider: string, errors: string[]): WireFamily | null {
  const family = typeof value === 'string' ? wireFamilyFor(value) : null;

  if (!family) {
    errors.push(
      `${label}.family ${JSON.stringify(value)} is not a wire family the code implements — known families: ` +
        `${WIRE_FAMILY_IDS.join(', ')}.`,
    );

    return null;
  }

  if (family.gateway !== provider) {
    const own = WIRE_FAMILY_IDS.filter((id) => wireFamilyFor(id)?.gateway === provider);

    errors.push(
      `${label}.family "${family.id}" is a ${family.gateway} family and cannot be sent on ${provider} — ` +
        `${provider} families: ${own.join(', ') || '(none)'}.`,
    );

    return null;
  }

  return family;
}

/**
 * The offers as a typed record, or null when they are not even shaped like one. Each offered key must
 * be one the family sends, and each value one its schema accepts.
 */
function validateOffers(
  label: string,
  value: unknown,
  family: WireFamily | null,
  errors: string[],
): Record<string, MediaOptionValue[]> | null {
  if (!isPlainObject(value)) {
    errors.push(`${label}.offers must be an object of option → offered values (it may be empty).`);
    return null;
  }

  const offers: Record<string, MediaOptionValue[]> = {};

  for (const [key, values] of Object.entries(value)) {
    if (!Array.isArray(values) || values.length === 0) {
      errors.push(`${label}.offers["${key}"] must be a non-empty array of values.`);
      continue;
    }

    offers[key] = values as MediaOptionValue[];

    if (!family) {
      continue;
    }

    const schema = family.options[key];

    if (!schema) {
      const sendable = Object.keys(family.options);

      errors.push(
        `${label}.offers["${key}"] is not an option family "${family.id}" can send — it sends ` +
          `${sendable.length ? sendable.join(', ') : 'no options'}.`,
      );
      continue;
    }

    for (const offered of values) {
      if (!schemaAccepts(schema, offered)) {
        errors.push(
          `${label}.offers["${key}"] value ${JSON.stringify(offered)} cannot be sent by family "${family.id}" — ` +
            `it must be ${describeSchema(schema)}.`,
        );
      }
    }
  }

  return offers;
}

/** Every offered option needs a default, and every default must be one of its option's offers. */
function validateDefaults(
  label: string,
  value: unknown,
  offers: Record<string, MediaOptionValue[]> | null,
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${label}.defaults must be an object of option → default value (it may be empty).`);
    return;
  }

  if (!offers) {
    return;
  }

  for (const [key, defaultValue] of Object.entries(value)) {
    const offered = offers[key];

    if (!offered) {
      errors.push(`${label}.defaults["${key}"] has a default but the option is not offered.`);
      continue;
    }

    if (!offered.some((choice) => sameOptionValue(choice, defaultValue))) {
      errors.push(
        `${label}.defaults["${key}"] ${JSON.stringify(defaultValue)} is not among the offered values ` +
          `${JSON.stringify(offered)}.`,
      );
    }
  }

  for (const key of Object.keys(offers)) {
    if (!Object.hasOwn(value, key)) {
      errors.push(`${label}.defaults["${key}"] is missing — every offered option needs a default.`);
    }
  }
}

/** Capabilities are optional booleans under known keys. */
function validateCapabilities(label: string, value: unknown, errors: string[]): void {
  if (value === undefined) {
    return;
  }

  if (!isPlainObject(value)) {
    errors.push(`${label}.capabilities must be an object of { ${MEDIA_CAPABILITY_KEYS.join(', ')} }.`);
    return;
  }

  for (const [key, flag] of Object.entries(value)) {
    if (!(MEDIA_CAPABILITY_KEYS as readonly string[]).includes(key)) {
      errors.push(`${label}.capabilities["${key}"] is not a capability — only ${MEDIA_CAPABILITY_KEYS.join(', ')}.`);
    } else if (typeof flag !== 'boolean') {
      errors.push(`${label}.capabilities["${key}"] must be true or false.`);
    }
  }
}

/** A retirement names its replacement, the date and the refusal message. */
function validateRetirementShape(label: string, value: unknown, errors: string[]): void {
  if (value === undefined) {
    return;
  }

  if (!isPlainObject(value)) {
    errors.push(`${label}.retired must be an object of { ${RETIREMENT_KEYS.join(', ')} }.`);
    return;
  }

  if (!isNonEmptyString(value.replacement)) {
    errors.push(`${label}.retired.replacement must name the model that replaces this one.`);
  }

  if (typeof value.retiredOn !== 'string' || !ISO_DATE_PATTERN.test(value.retiredOn)) {
    errors.push(`${label}.retired.retiredOn must be an ISO date (e.g. 2026-12-09).`);
  }

  if (!isNonEmptyString(value.message)) {
    errors.push(`${label}.retired.message must be the refusal shown to users and agents.`);
  }

  const extras = Object.keys(value).filter((key) => !RETIREMENT_KEYS.includes(key));

  if (extras.length > 0) {
    errors.push(`${label}.retired has unsupported keys [${extras.join(', ')}].`);
  }
}

/** Every option key any of the row's variants is priced on. */
function variantKeysOf(variants: unknown): Set<string> {
  const keys = new Set<string>();

  if (!Array.isArray(variants)) {
    return keys;
  }

  for (const variant of variants) {
    if (isPlainObject(variant) && isPlainObject(variant.options)) {
      Object.keys(variant.options).forEach((key) => keys.add(key));
    }
  }

  return keys;
}

/** The options a row always sends because of what it cannot do (prompt-only Seedance: `imageInput: false`). */
export function impliedPriceOptions(capabilities: unknown): Record<string, MediaOptionValue> {
  return isPlainObject(capabilities) && capabilities.imageInput === false ? { imageInput: false } : {};
}

/** Every combination of the given offered values, as request-vocabulary option records. */
function combinationsOf(
  offers: Record<string, MediaOptionValue[]>,
  keys: readonly string[],
): Record<string, MediaOptionValue>[] {
  let combinations: Record<string, MediaOptionValue>[] = [{}];

  for (const key of keys) {
    combinations = combinations.flatMap((partial) => offers[key].map((value) => ({ ...partial, [key]: value })));
  }

  return combinations;
}

/**
 * Every combination of offered values, over the options the row's variants are priced on, must match
 * a variant — otherwise the panel offers a choice the quote refuses. Options no variant is keyed on
 * (aspect ratio, a free clip length) cannot change the match and are not multiplied in.
 */
function validateOffersArePriced(
  label: string,
  family: WireFamily,
  offers: Record<string, MediaOptionValue[]>,
  capabilities: unknown,
  variants: unknown,
  errors: string[],
  isPriced: OfferPriceCheck,
): void {
  const variantKeys = variantKeysOf(variants);
  const pricedKeys = Object.keys(offers).filter((key) => variantKeys.has(priceKeyFor(family, key)));
  const combinationCount = pricedKeys.reduce((count, key) => count * offers[key].length, 1);

  if (combinationCount > MAX_PRICE_COMBINATIONS) {
    errors.push(
      `${label}.offers make ${combinationCount} priced combinations — more than ${MAX_PRICE_COMBINATIONS} ` +
        'cannot be checked against the price variants. Offer fewer values.',
    );

    return;
  }

  const implied = impliedPriceOptions(capabilities);
  const unpriced: Record<string, MediaOptionValue>[] = [];

  for (const combination of combinationsOf(offers, pricedKeys)) {
    const priceOptions: Record<string, MediaOptionValue> = { ...implied };

    for (const [key, value] of Object.entries(combination)) {
      priceOptions[priceKeyFor(family, key)] = value;
    }

    const duration = combination.durationSeconds;
    const durationSeconds = typeof duration === 'number' && duration > 0 ? duration : PLACEHOLDER_DURATION_SECONDS;

    if (!isPriced(priceOptions, durationSeconds)) {
      unpriced.push(combination);
    }
  }

  if (unpriced.length === 0) {
    return;
  }

  const shown = unpriced.slice(0, MAX_REPORTED_UNPRICED).map((combination) => JSON.stringify(combination));
  const more = unpriced.length > MAX_REPORTED_UNPRICED ? ` and ${unpriced.length - MAX_REPORTED_UNPRICED} more` : '';

  errors.push(
    `${label}.offers include ${unpriced.length} combination(s) no price variant matches: ` +
      `${shown.join(', ')}${more}. Every offered choice must be priced, or the quote refuses it.`,
  );
}

/** One row's effective catalogue fields as the list-level rules need them. */
interface ListRow {
  id: string;
  role: MediaRole;
  isDefault: boolean;
  retired: Record<string, unknown> | null;

  /** True when the row carries its own `catalogue`; false when it takes the baked fields for its id. */
  ownFields: boolean;
}

/**
 * Every row of a list with catalogue fields of this provider's families — its own, else the baked
 * fields for its id, exactly as resolution will read it (FR4).
 */
function catalogueRowsOf(media: Record<string, unknown>, provider: string): ListRow[] {
  const rows: ListRow[] = [];

  for (const [id, pricing] of Object.entries(media)) {
    if (!isPlainObject(pricing)) {
      continue;
    }

    const ownFields = isPlainObject(pricing.catalogue) ? pricing.catalogue : null;
    const fields: Record<string, unknown> | null = ownFields ?? bakedFieldsAsRecord(provider, id);

    if (!fields) {
      continue;
    }

    const family = typeof fields.family === 'string' ? wireFamilyFor(fields.family) : null;

    if (!family || family.gateway !== provider) {
      // Reported by the row rule; the list rules only count rows whose role is known.
      continue;
    }

    rows.push({
      id,
      role: family.role,
      isDefault: fields.isDefault === true,
      retired: isPlainObject(fields.retired) ? fields.retired : null,
      ownFields: ownFields !== null,
    });
  }

  return rows;
}

/** The baked fields for an id as an untyped record, or null when the baked catalogue has none. */
function bakedFieldsAsRecord(provider: string, id: string): Record<string, unknown> | null {
  const baked = bakedCatalogueFields(provider, id);

  return baked ? { ...baked } : null;
}

/**
 * The rules that span rows: exactly one default per role the list serves (the cut-out pass excepted),
 * and every retired row pointing at a priced, live replacement.
 *
 * "Serves" means the list has at least one row with its OWN catalogue fields in that role, so a list
 * with no catalogue fields at all — every version promoted before this feature — is untouched and
 * keeps loading. Defaults are then counted over the EFFECTIVE fields (a row without its own takes the
 * baked row's), so adopting one new baked model into an older list does not demand that every other
 * row of its role be re-declared.
 */
export function validateCatalogueList(media: Record<string, unknown>, provider: string, errors: string[]): void {
  const rows = catalogueRowsOf(media, provider);

  for (const role of ROLES_WITH_DEFAULT) {
    const inRole = rows.filter((row) => row.role === role);

    if (!inRole.some((row) => row.ownFields)) {
      continue;
    }

    const defaults = inRole.filter((row) => row.isDefault && !row.retired);

    if (defaults.length === 0) {
      errors.push(
        `${provider} serves ${role} (${inRole.map((row) => `"${row.id}"`).join(', ')}) but no row is its ` +
          `default — set catalogue.isDefault on exactly one.`,
      );
    } else if (defaults.length > 1) {
      errors.push(
        `${provider} has ${defaults.length} default ${role} models (${defaults.map((row) => `"${row.id}"`).join(', ')}) ` +
          '— exactly one row per role may set catalogue.isDefault.',
      );
    }
  }

  for (const row of rows.filter((candidate) => candidate.ownFields)) {
    validateReplacement(row, media, errors);
  }
}

/** A retired row's replacement must be priced in the same list and must not itself be retired. */
function validateReplacement(row: ListRow, media: Record<string, unknown>, errors: string[]): void {
  if (!row.retired || !isNonEmptyString(row.retired.replacement)) {
    return;
  }

  const replacementId = row.retired.replacement;
  const replacement = media[replacementId];
  const label = `${rowLabel(row.id)}.retired.replacement`;

  if (!isPlainObject(replacement)) {
    errors.push(
      `${label} "${replacementId}" is not priced in this list — users would be sent to a model that cannot run.`,
    );
    return;
  }

  if (isPlainObject(replacement.catalogue) && replacement.catalogue.retired !== undefined) {
    errors.push(`${label} "${replacementId}" is itself retired — point at a model that is still served.`);
  }
}
