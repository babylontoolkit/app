/**
 * The active media catalogue of a gateway on the server: the promoted price list (or the baked one) resolved with
 * the gateway's admin test-render records. Every server reader — the money path, the panel's read endpoint and the
 * agent tools — takes the catalogue from here, so all of them agree on which models are visible and which is the
 * default (SPEC §4.16, FR6–FR10).
 */
import { activeMarketPrices, ensureMarketPrices } from '~/lib/.server/billing/market-price-store';
import { readModelTests } from '~/lib/.server/billing/model-test-store';
import type { MediaGateway, ModelTestRecords } from '~/lib/media/media-catalogue-types';
import { resolveMediaCatalogue, type MediaCatalogue } from '~/lib/media/media-catalogue';

/** The test records each gateway's last asynchronous load saw, so the synchronous reader can use them. */
const lastTestRecords = new Map<MediaGateway, ModelTestRecords>();

/**
 * Loads a gateway's active catalogue: ensures its price list is read from storage and reads its test records
 * (each with the stores' 60-second cache), then resolves the catalogue.
 * @param provider The media gateway.
 * @param context The request's load context, for the object store binding.
 * @returns The resolved catalogue for the gateway.
 */
export async function loadActiveMediaCatalogue(provider: MediaGateway, context?: unknown): Promise<MediaCatalogue> {
  const [list, testRecords] = await Promise.all([
    ensureMarketPrices(provider, context),
    readModelTests(provider, context),
  ]);
  lastTestRecords.set(provider, testRecords);

  return resolveMediaCatalogue(list, provider, testRecords);
}

/**
 * Resolves a gateway's catalogue from the price list already in memory and the test records the last
 * `loadActiveMediaCatalogue` call saw. Use it only where an async load is impossible; before any load it treats
 * the gateway as having no test records, so only baked models are visible.
 * @param provider The media gateway.
 * @returns The resolved catalogue for the gateway.
 */
export function activeMediaCatalogue(provider: MediaGateway): MediaCatalogue {
  return resolveMediaCatalogue(activeMarketPrices(provider), provider, lastTestRecords.get(provider) ?? {});
}
