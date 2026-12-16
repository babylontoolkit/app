/**
 * The baked-catalogue diff for the Admin Marketplace panel (SPEC §4.6, plan D7).
 *
 * A promoted price list replaces the baked list WHOLESALE (`market-price-store.ts`
 * `activeMarketPrices`), so a model added to the baked catalogue in a deploy prices nothing on a
 * deploy whose operator has promoted a list — and a model kie retired keeps a price row nobody can
 * use. This module says which rows differ and builds the list that adopting the baked updates would
 * promote. It never writes: adoption goes through the store's existing validate-before-write
 * `promoteMarketPrices`, as a new immutable version, and only on an admin's confirmed click.
 *
 * Everything here is PURE (no store, no clock), so the panel's notice and the route's server-side
 * recomputation are the same function of the same two lists.
 */
import { BAKED_RETIRED_MEDIA_MODELS } from '~/lib/media/baked-catalogue';
import { findMediaModel, type MarketPriceList, type MediaModelPricing } from './market-prices';

/**
 * Media model ids kie has retired. Derived from the baked catalogue's `BAKED_RETIRED_MEDIA_MODELS.KIE`
 * (retired id → replacement and refusal) so the refusal on the media path and the adoption here can
 * never disagree about which ids are gone.
 */
export const RETIRED_KIE_MEDIA_IDS: readonly string[] = Object.keys(BAKED_RETIRED_MEDIA_MODELS.KIE);

/** How the active price list differs from the baked catalogue, and what adopting it would promote. */
export interface CatalogueDiff {
  /** Baked media rows the active list does not price (by id or alias), in baked-catalogue order. */
  missingIds: string[];

  /** Retired ids the active list still prices — as a row id or as an alias of another row. */
  retiredStillListed: string[];

  /**
   * The active list plus the missing baked media rows, minus the retired ids — the candidate an
   * adoption promotes. LLM rows and search are carried over untouched. `null` when there is nothing
   * to adopt.
   */
  adoptedList: MarketPriceList | null;
}

/** The diff when the active list already matches the baked catalogue — nothing to show or adopt. */
export const EMPTY_CATALOGUE_DIFF: CatalogueDiff = { missingIds: [], retiredStillListed: [], adoptedList: null };

/**
 * Compare an active price list with the baked catalogue.
 *
 * A retired id is only flagged once the baked catalogue has dropped it too: adopting means "converge
 * on the baked catalogue", so an id the baked list still prices is not an update to adopt. Rows the
 * operator added that the baked list never had are kept — only the retired ones are removed.
 *
 * @param active - The list billing uses right now (a promoted version, or the baked list itself).
 * @param baked - The build-time catalogue for the same provider.
 * @param retiredIds - Media model ids kie no longer serves (`RETIRED_KIE_MEDIA_IDS` for KIE).
 * @returns The missing and retired ids, and the list to promote (`null` when both are empty).
 */
export function diffAgainstBaked(
  active: MarketPriceList,
  baked: MarketPriceList,
  retiredIds: readonly string[],
): CatalogueDiff {
  const removableRetiredIds = retiredIds.filter((retiredId) => findMediaModel(baked, retiredId) === null);
  const retiredStillListed = removableRetiredIds.filter((retiredId) => findMediaModel(active, retiredId) !== null);
  const missingIds = Object.keys(baked.media).filter(
    (bakedId) => !retiredIds.includes(bakedId) && findMediaModel(active, bakedId) === null,
  );

  if (missingIds.length === 0 && retiredStillListed.length === 0) {
    return EMPTY_CATALOGUE_DIFF;
  }

  return {
    missingIds,
    retiredStillListed,
    adoptedList: buildAdoptedList(active, baked, missingIds, retiredStillListed),
  };
}

/**
 * The list an adoption promotes: a copy of the active list with the missing baked rows appended and
 * every retired id removed — a retired row is dropped, a retired alias is taken off the row carrying it.
 *
 * `capturedAt` becomes the later of the two lists' dates (ISO dates compare as strings), since the
 * adopted list now carries the baked catalogue's newer rows; `source` records what was merged.
 */
function buildAdoptedList(
  active: MarketPriceList,
  baked: MarketPriceList,
  missingIds: readonly string[],
  retiredStillListed: readonly string[],
): MarketPriceList {
  const media: Record<string, MediaModelPricing> = {};

  for (const [modelId, pricing] of Object.entries(active.media)) {
    if (retiredStillListed.includes(modelId)) {
      continue;
    }

    media[modelId] = withoutRetiredAliases(pricing, retiredStillListed);
  }

  for (const missingId of missingIds) {
    media[missingId] = structuredClone(baked.media[missingId]);
  }

  const capturedAt = baked.capturedAt > active.capturedAt ? baked.capturedAt : active.capturedAt;

  return {
    ...structuredClone(active),
    capturedAt,
    source: `${active.source} + baked catalogue ${baked.capturedAt}`,
    media,
  };
}

/** A copy of a media row with any retired alias removed; the `aliases` key is dropped when none remain. */
function withoutRetiredAliases(pricing: MediaModelPricing, retiredIds: readonly string[]): MediaModelPricing {
  const copy = structuredClone(pricing);

  if (!copy.aliases) {
    return copy;
  }

  const keptAliases = copy.aliases.filter((alias) => !retiredIds.includes(alias));

  if (keptAliases.length === 0) {
    delete copy.aliases;
  } else {
    copy.aliases = keptAliases;
  }

  return copy;
}

/**
 * The version note an adoption is promoted with, e.g. `Adopt baked catalogue 2026-12-15`.
 *
 * @param adoptedOn - When the admin adopted (the UTC calendar day is used).
 * @returns The note shown in the version history.
 */
export function adoptBakedNote(adoptedOn: Date): string {
  return `Adopt baked catalogue ${adoptedOn.toISOString().slice(0, 10)}`;
}
