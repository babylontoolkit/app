/**
 * WHICH MODEL EACH PART OF THE APP RUNS — read and changed from Settings → Admin → AI models (owner, 2026-12-21:
 * *"once deployed i need to be able to change the models"*).
 *
 * A choice is stored in the promoted Anthropic price list's `rungs`, so it is live at once, survives a restart
 * and can be rolled back like a price. No choice means the environment variable, then the built-in default.
 *
 * Saving asks Anthropic whether each newly chosen model exists: a mistyped id would otherwise be accepted here
 * and fail every turn. When Anthropic cannot be asked the choice is saved with a warning, never blocked.
 */
import {
  ENHANCER_MODEL_ENV_KEY,
  enhancerModelEnvKeyFor,
  getEnhancerModel,
  rungEnvironmentDefaults,
} from '~/lib/.server/agent/config';
import { env } from '~/lib/.server/env';
import type { ObjectStore } from '~/lib/.server/storage';
import type { ModelPrice, ModelSelectionView, ModelSlotView } from '~/types/admin-models';
import { MODEL_SLOTS, paidModelTierDefinition, STANDARD_TIER_LABEL, type ModelSlot } from './model-tiers';
import { loadPromotedMarketPrices, promoteMarketPrices } from './market-price-store';
import type { MarketPriceList } from './market-prices';
import { anthropicRates, borrowedPriceSource } from './rates';
import { fetchVendorModels, type VendorFetchResult } from './vendor-models';

const PROVIDER = 'Anthropic';

/** Anthropic lists some models under a dated id only (`claude-haiku-4-5-20251001`) and serves the bare one too. */
const DATE_SUFFIX = /^-\d{8}$/;

export interface ModelSelectionChange {
  /** The model per slot; `null` returns the slot to its environment variable. An absent slot is unchanged. */
  models?: Partial<Record<ModelSlot, string | null>>;

  /** Prices to add or replace, by model id. */
  prices?: Record<string, { inputPerMTok: number; outputPerMTok: number; cachedInputPerMTok?: number }>;
}

export type SaveModelSelectionResult = { ok: true; warning?: string } | { ok: false; errors: string[] };

type FetchModels = () => Promise<VendorFetchResult>;

function isOffered(model: string, offered: readonly string[]): boolean {
  return offered.some((id) => id === model || (id.startsWith(model) && DATE_SUFFIX.test(id.slice(model.length))));
}

function slotLabel(slot: ModelSlot): string {
  if (slot === 'enhancer') {
    return 'Prompt enhancer';
  }

  return slot === 'standard' ? STANDARD_TIER_LABEL : paidModelTierDefinition(slot).label;
}

/**
 * What every slot runs now, why, and at what price, with the models Anthropic offers.
 *
 * @param list - The active Anthropic price list (already loaded, so the synchronous readers agree with it).
 */
export async function describeModelSelection(
  list: MarketPriceList,
  context: unknown,
  fetchModels: FetchModels = () => fetchVendorModels(PROVIDER, { context }),
): Promise<ModelSelectionView> {
  const fetched = await fetchModels();
  const offered = fetched.ok ? fetched.models.filter((model) => model.id.startsWith('claude-')) : [];
  const offeredIds = offered.map((model) => model.id);
  const rates = anthropicRates(context);
  const defaults = rungEnvironmentDefaults(context);

  const priceOf = (model: string): ModelPrice | null => {
    const rate = rates[model];

    return rate
      ? {
          input: rate.inputPerMTok,
          output: rate.outputPerMTok,
          cachedInput: rate.cacheReadPerMTok,
          estimatedFrom: borrowedPriceSource(model) ?? null,
        }
      : null;
  };

  const slots = MODEL_SLOTS.map((slot): ModelSlotView => {
    const chosen = list.rungs?.[slot]?.trim() || null;
    const server = slot === 'enhancer' ? enhancerServerSetting(context, list, defaults.standard.model) : defaults[slot];
    const model = chosen ?? server.model;

    return {
      slot,
      label: slotLabel(slot),
      chosen,
      serverModel: server.model,
      serverSetting: server.fromEnv ? server.envKey : null,
      model,
      price: priceOf(model),
      isUnknown: fetched.ok && !isOffered(model, offeredIds),
    };
  });

  return {
    slots,
    options: fetched.ok
      ? offered.map(({ id, displayName }) => ({ id, name: displayName }))
      : Object.keys(list.llm).map((id) => ({ id, name: id })),
    warning: fetched.ok ? null : `Anthropic's model list could not be read: ${fetched.message}`,
  };
}

/** The enhancer's model with no Admin choice: its own variable, else whatever Standard runs. */
function enhancerServerSetting(context: unknown, list: MarketPriceList, standardDefault: string) {
  const specificKey = enhancerModelEnvKeyFor(PROVIDER);
  const envKey = env(context, specificKey)?.trim() ? specificKey : ENHANCER_MODEL_ENV_KEY;
  const model = env(context, envKey)?.trim();

  return { envKey, model: model || list.rungs?.standard || standardDefault, fromEnv: Boolean(model) };
}

/**
 * Applies a change to the STORED list, never to a possibly stale cached copy. An unreadable store throws: saving
 * over it would replace the operator's prices with the built-in ones.
 *
 * @returns Every reason it was refused, in words an operator can act on.
 */
export async function saveModelSelection(
  store: ObjectStore,
  change: ModelSelectionChange,
  context: unknown,
  fetchModels: FetchModels = () => fetchVendorModels(PROVIDER, { context }),
): Promise<SaveModelSelectionResult> {
  const { list } = await loadPromotedMarketPrices(store, PROVIDER);
  const rungs: Record<string, string> = { ...list.rungs };
  const newModels: string[] = [];

  for (const [slot, value] of Object.entries(change.models ?? {})) {
    const model = typeof value === 'string' ? value.trim() : '';

    if (!model) {
      delete rungs[slot];
    } else if (rungs[slot] !== model) {
      rungs[slot] = model;
      newModels.push(model);
    }
  }

  let warning: string | undefined;

  if (newModels.length > 0) {
    const fetched = await fetchModels();

    if (fetched.ok) {
      const offered = fetched.models.map((model) => model.id);
      const unknown = newModels.filter((model) => !isOffered(model, offered));

      if (unknown.length > 0) {
        return {
          ok: false,
          errors: unknown.map((model) => `Anthropic does not offer "${model}". Available: ${offered.join(', ')}.`),
        };
      }
    } else {
      warning = `Saved, but Anthropic could not confirm the model exists: ${fetched.message}`;
    }
  }

  const { rungs: _previous, ...rest } = list;
  const hasNewPrices = Object.keys(change.prices ?? {}).length > 0;
  const result = await promoteMarketPrices(
    store,
    PROVIDER,
    {
      ...rest,
      ...(hasNewPrices ? { capturedAt: new Date().toISOString().slice(0, 10) } : {}),
      llm: { ...list.llm, ...change.prices },
      ...(Object.keys(rungs).length > 0 ? { rungs } : {}),
    },
    { note: 'AI models changed in Admin' },
  );

  if (!result.ok) {
    return { ok: false, errors: result.errors };
  }

  /* Proves the enhancer's whole chain resolves; the ladder's models were validated by the promotion. */
  getEnhancerModel(context, PROVIDER);

  return { ok: true, warning };
}
