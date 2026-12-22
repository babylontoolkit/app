/**
 * ADOPTING A NEW MODEL IS CONFIG, NEVER CODE (owner, 2026-09-29).
 *
 * *"what happens when i deploy app and six month later i wanna use the new model… do i have do thru all
 * this"* — no. Point `LLM_MODEL` / `PREMIUM_MODEL` / `PLATINUM_MODEL` / `ENHANCE_PROMPT_MODEL` at it: the
 * env line alone is enough (2026-12-21, section 5). Or price and pick it in Settings → Admin → Marketplace
 * prices, with no restart. These tests pin every seam that used to force a source edit instead:
 *
 *  1. Anthropic's prices were a hardcoded table (`MODEL_RATES`) — now a promotable list.
 *  2. A paid rung had to be priced by KIE's list, even on a deploy that never uses KIE.
 *  3. The provider picker gated on the STANDARD model, so a rung naming a model only some gateways sell
 *     could be routed to one that does not sell it.
 *  4. `canDisableThinking` was a deny-list, so an unknown model was sent `thinking: disabled` on the
 *     last retry — a hard 400 on every model of the 5.5 / 5.1 generation.
 *
 * Every model id below that is not a real Anthropic model is deliberately fictional (`claude-opus-9`),
 * because the property under test is "a model nobody has written code for".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anthropicRates, getModelTier, getModelTiers, MODEL_RATES, providerRates, ratesFor } from './rates';
import { closestPricedModel } from './family-price';
import { MODEL_SELECTOR_ENV_KEYS } from './model-tiers';
import { BAKED_ANTHROPIC_PRICES } from './baked-anthropic-prices';
import { invalidateMarketPricesCache, promoteMarketPrices } from './market-price-store';
import {
  ENHANCER_MODEL_ENV_KEY,
  enhancerModelEnvKeyFor,
  getEnhancerModel,
  getPlatformModel,
  getTierModel,
  resolvePlatformProvider,
} from '~/lib/.server/agent/config';
import { canDisableThinking } from '~/lib/modules/llm/capabilities';
import type { ObjectStore } from '~/lib/.server/storage';
import type { LlmMarketRate } from './market-prices';

/** Every variable that can decide a model, a rung, a gateway or a price — `.env.local` must not leak in. */
const ENV = [
  'LLM_MODEL',
  'ENHANCE_PROMPT_MODEL',
  'ANTHROPIC_ENHANCE_PROMPT_MODEL',
  'LLM_PROVIDER',
  'LLM_PROVIDER_CHAIN',
  'AUTO_MODEL_SELECT',
  'KIE_DEFAULT_MODEL',
  'KIE_API_KEY',
  'COMET_API_KEY',
  'ANTHROPIC_API_KEY',
  'PREMIUM_MODEL',
  'PREMIUM_MINIMUM_CREDITS',
  'PLATINUM_MODEL',
  'PLATINUM_MINIMUM_CREDITS',
  'ENABLE_EXTENDED_MODELS',
  'ENABLE_PLATINUM_MODEL',
  'ENABLE_PREMIUM_MODEL',
  'SUPERMAX_MODEL',
  'SUPERMAX_MINIMUM_CREDITS',
  'PREMIUM_INPUT_DOLLARS',
  'PREMIUM_OUTPUT_DOLLARS',
  'KIE_INPUT_DOLLARS',
  'KIE_OUTPUT_DOLLARS',
  'KIE_CACHED_INPUT',
  'KIE_CACHED_WRITES',
] as const;

function stubEnv(vars: Partial<Record<(typeof ENV)[number], string>> = {}) {
  for (const key of ENV) {
    vi.stubEnv(key, (vars[key] ?? undefined) as unknown as string);
  }
}

function memoryStore(): ObjectStore {
  const objects = new Map<string, Uint8Array>();

  return {
    backend: 'filesystem',
    put: async (key, bytes) => void objects.set(key, bytes),
    get: async (key) => objects.get(key) ?? null,
    delete: async (key) => void objects.delete(key),
    list: async (prefix) =>
      [...objects.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({ key: k, size: v.length })),
  };
}

/** Promote the baked Anthropic list plus `extra` rows, exactly as the Admin panel would. */
async function promoteAnthropic(extra: Record<string, LlmMarketRate>) {
  const result = await promoteMarketPrices(memoryStore(), 'Anthropic', {
    ...BAKED_ANTHROPIC_PRICES,
    llm: { ...BAKED_ANTHROPIC_PRICES.llm, ...extra },
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
}

beforeEach(() => {
  invalidateMarketPricesCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  invalidateMarketPricesCache();
});

describe('1. Anthropic prices come from a promotable list', () => {
  it('a price added in the Admin panel replaces the borrowed family price — no code', async () => {
    stubEnv({ LLM_PROVIDER: 'Anthropic', LLM_MODEL: 'claude-opus-9' });

    // CONTROL: before the promotion it borrows the newest Opus price.
    expect(providerRates({}).Anthropic['claude-opus-9'].inputPerMTok).toBe(4);

    await promoteAnthropic({ 'claude-opus-9': { inputPerMTok: 6, outputPerMTok: 30 } });

    expect(getPlatformModel({})).toBe('claude-opus-9');
    expect(providerRates({}).Anthropic['claude-opus-9']).toEqual({
      inputPerMTok: 6,
      outputPerMTok: 30,
      cacheReadPerMTok: expect.closeTo(0.3, 9), // Opus 5.6's 0.05x discount, not a flat 0.1x
      cacheWritePerMTok: 12,
    });
  });

  it('keeps a baked row’s EXACT vendor cache rates while its price is unchanged', () => {
    stubEnv();

    // Opus 5.5 reads cache at $0.20 (0.05x), not the family's derived 0.1x ($0.40).
    expect(anthropicRates({})['claude-opus-5-5'].cacheReadPerMTok).toBe(0.2);
    expect(anthropicRates({})['claude-fable-5-1'].cacheReadPerMTok).toBe(0.25);
    expect(anthropicRates({})['claude-opus-5-5']).toEqual(MODEL_RATES['claude-opus-5-5']);
  });

  it('keeps the DISCOUNT, not the number, once an operator REPRICES a baked row', async () => {
    stubEnv();
    await promoteAnthropic({ 'claude-opus-5-5': { inputPerMTok: 5, outputPerMTok: 25 } });

    const rates = anthropicRates({})['claude-opus-5-5'];
    expect(rates.inputPerMTok).toBe(5);
    expect(rates.cacheReadPerMTok).toBeCloseTo(0.25, 9);
    expect(rates.cacheWritePerMTok).toBeCloseTo(10, 9);
  });
});

describe('2. a paid rung is priced by Anthropic’s list', () => {
  it('accepts PLATINUM_MODEL=claude-fable-5-1, which KIE does not sell', () => {
    stubEnv({ PLATINUM_MODEL: 'claude-fable-5-1' });

    const tier = getModelTier('platinum', {});
    expect(tier.model).toBe('claude-fable-5-1');

    // Priced from Anthropic's list, the only LLM list since 2026-10-03.
    expect(tier.rates.outputPerMTok).toBe(50);
  });

  it('accepts a brand-new model promoted onto the Anthropic list alone', async () => {
    stubEnv({ PLATINUM_MODEL: 'claude-fable-9' });

    // CONTROL: until then it borrows the newest Fable price.
    expect(getModelTier('platinum', {}).rates.outputPerMTok).toBe(40);

    await promoteAnthropic({ 'claude-fable-9': { inputPerMTok: 12, outputPerMTok: 60 } });
    expect(getModelTier('platinum', {}).model).toBe('claude-fable-9');
    expect(getModelTier('platinum', {}).rates.outputPerMTok).toBe(60);
  });
});

describe('3. there is one gateway — a paid turn cannot be routed anywhere but Anthropic (2026-10-03)', () => {
  /* The multi-gateway ladder is dormant: whatever the chain says, every turn resolves to Anthropic. */
  const chain = {
    AUTO_MODEL_SELECT: 'true',
    LLM_PROVIDER: 'KIE',
    LLM_PROVIDER_CHAIN: 'KIE,Comet,Anthropic',
    ANTHROPIC_API_KEY: 'a',
    LLM_MODEL: 'claude-opus-5-5',
    PLATINUM_MODEL: 'claude-fable-5-1',
  } as const;

  it.each([undefined, 'claude-fable-5-1', 'claude-nobody-sells-this'])('rung model %s → Anthropic', (rung) => {
    stubEnv(chain);
    expect(resolvePlatformProvider({}, 0, rung)).toBe('Anthropic');
  });
});

describe('4. an unknown model is never sent thinking: disabled', () => {
  it.each(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-fable-5', 'claude-opus-9'])(
    '%s cannot disable thinking at any effort',
    (model) => {
      for (const effort of ['medium', 'high', 'xhigh', 'max'] as const) {
        expect(canDisableThinking(model, effort), `${model} @ ${effort}`).toBe(false);
      }
    },
  );

  it('CONTROL: the models known to accept it still do, dated ids included', () => {
    expect(canDisableThinking('claude-opus-4-8', 'max')).toBe(true);
    expect(canDisableThinking('claude-sonnet-5', 'high')).toBe(true);
    expect(canDisableThinking('claude-opus-4-8-20260101', 'high')).toBe(true);
  });

  it('keeps Opus 5’s effort ceiling', () => {
    expect(canDisableThinking('claude-opus-5', 'high')).toBe(true);
    expect(canDisableThinking('claude-opus-5', 'xhigh')).toBe(false);
  });

  it('never lets an older model’s prefix speak for a newer one', () => {
    expect(canDisableThinking('claude-sonnet-5', 'medium')).toBe(true);
    expect(canDisableThinking('claude-sonnet-5-5', 'medium')).toBe(false);
  });
});

describe('5. changing the environment is the WHOLE job (owner, 2026-12-21)', () => {
  it('runs models nobody has priced on every rung and the enhancer', () => {
    stubEnv({
      LLM_MODEL: 'claude-sonnet-5-9',
      PREMIUM_MODEL: 'claude-opus-6',
      PLATINUM_MODEL: 'claude-fable-6-1',
      ENHANCE_PROMPT_MODEL: 'claude-haiku-6',
    });

    expect(getPlatformModel({})).toBe('claude-sonnet-5-9');
    expect(getTierModel('premium', {})).toBe('claude-opus-6');
    expect(getTierModel('platinum', {})).toBe('claude-fable-6-1');
    expect(getEnhancerModel({})).toBe('claude-haiku-6');
    expect(getModelTiers('claude-sonnet-5-9', {}).every((tier) => tier.serveable)).toBe(true);
    expect(ratesFor('claude-opus-6', 'Anthropic', {}).outputPerMTok).toBe(20);
  });

  it('uses this build’s exact price when the promoted list predates the model', async () => {
    stubEnv({ PREMIUM_MODEL: 'claude-opus-5-6' });

    const { 'claude-opus-5-6': _newer, ...older } = BAKED_ANTHROPIC_PRICES.llm;
    const promoted = await promoteMarketPrices(memoryStore(), 'Anthropic', { ...BAKED_ANTHROPIC_PRICES, llm: older });

    expect(promoted.ok, JSON.stringify(promoted)).toBe(true);
    expect(getModelTier('premium', {}).model).toBe('claude-opus-5-6');
    expect(anthropicRates({})['claude-opus-5-6']).toEqual(MODEL_RATES['claude-opus-5-6']);
  });

  it('still bills a turn on a model the environment has stopped naming at its family price', () => {
    stubEnv();
    expect(ratesFor('claude-sonnet-5-9', 'Anthropic', {}).outputPerMTok).toBe(10);
  });

  it.each(['claude-sonet-5-6', 'claude-opus-5-6-latest', 'gpt-6', 'opus-5-6'])('still refuses %s', (model) => {
    stubEnv({ LLM_MODEL: model });
    expect(() => getPlatformModel({})).toThrow(model);
  });

  it('an unlisted model borrows the cache-read price too, not a flat 0.1x', () => {
    stubEnv({ LLM_MODEL: 'claude-sonnet-5-7' });
    expect(anthropicRates({})['claude-sonnet-5-7']).toEqual(MODEL_RATES['claude-sonnet-5-6']);
  });

  it('a cache-read price stated in Admin wins, and later versions borrow its discount', async () => {
    stubEnv({ LLM_MODEL: 'claude-sonnet-5-8' });
    await promoteAnthropic({
      'claude-sonnet-5-6': { inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.08 },
      'claude-sonnet-5-7': { inputPerMTok: 3, outputPerMTok: 15, cachedInputPerMTok: 0.03 },
      'claude-sonnet-5-9': { inputPerMTok: 6, outputPerMTok: 30 },
    });

    const rates = anthropicRates({});
    expect(rates['claude-sonnet-5-6'].cacheReadPerMTok, 'beats the baked number').toBe(0.08);
    expect(rates['claude-sonnet-5-7'].cacheReadPerMTok).toBe(0.03);
    expect(rates['claude-sonnet-5-7'].cacheWritePerMTok, 'writes stay 2x').toBe(6);
    expect(rates['claude-sonnet-5-8'].cacheReadPerMTok, 'unlisted').toBe(0.03);
    expect(rates['claude-sonnet-5-9'].cacheReadPerMTok, 'listed without a cache price').toBeCloseTo(0.06, 9);
  });

  it('accepts a dated id at its version’s price', () => {
    stubEnv({ LLM_MODEL: 'claude-opus-5-6-20261201' });
    expect(getPlatformModel({})).toBe('claude-opus-5-6-20261201');
    expect(anthropicRates({})['claude-opus-5-6-20261201']).toEqual(MODEL_RATES['claude-opus-5-6']);
  });

  it('covers both enhancer variables', () => {
    expect(MODEL_SELECTOR_ENV_KEYS).toContain(ENHANCER_MODEL_ENV_KEY);
    expect(MODEL_SELECTOR_ENV_KEYS).toContain(enhancerModelEnvKeyFor('Anthropic'));
  });

  it('borrows from the newest version at or below, else the oldest above', () => {
    const priced = ['claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-6', 'claude-fable-5'];

    expect(closestPricedModel('claude-opus-5-10', priced)).toBe('claude-opus-5-6');
    expect(closestPricedModel('claude-opus-5-2', priced)).toBe('claude-opus-5');
    expect(closestPricedModel('claude-opus-4-7', priced)).toBe('claude-opus-4-8');
    expect(closestPricedModel('claude-mythos-5', priced)).toBeUndefined();
  });
});
