/** Settings → Admin → AI models: changing what the deployed app runs, with no code and no restart. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEnhancerModel, getPlatformModel, getTierModel } from '~/lib/.server/agent/config';
import type { ObjectStore } from '~/lib/.server/storage';
import { ensureMarketPrices, invalidateMarketPricesCache } from './market-price-store';
import { describeModelSelection, saveModelSelection, type ModelSelectionChange } from './model-selection';
import { ratesFor } from './rates';
import type { VendorFetchResult } from './vendor-models';

const ENV_MODELS = {
  LLM_MODEL: 'claude-sonnet-5-6',
  PREMIUM_MODEL: 'claude-opus-5-6',
  PLATINUM_MODEL: 'claude-fable-5-2',
  ENHANCE_PROMPT_MODEL: 'claude-sonnet-5-6',
  ANTHROPIC_ENHANCE_PROMPT_MODEL: '',
  ENABLE_EXTENDED_MODELS: '',
  ENABLE_PLATINUM_MODEL: '',
  ENABLE_PREMIUM_MODEL: '',
};

/** Models released after this build, plus Haiku 4.5 as Anthropic really lists it. */
const OFFERED = [
  'claude-sonnet-6',
  'claude-opus-6',
  'claude-nova-1',
  'claude-sonnet-5-6',
  'claude-opus-5-6',
  'claude-fable-5-2',
  'claude-haiku-4-5-20251001',
];

const anthropicOffers = async (): Promise<VendorFetchResult> => ({
  ok: true,
  models: OFFERED.map((id) => ({ id, displayName: id, kind: 'llm' as const })),
});
const anthropicIsDown = async (): Promise<VendorFetchResult> => ({ ok: false, message: 'HTTP 503' });

let store: ObjectStore;

const save = (change: ModelSelectionChange, fetchModels = anthropicOffers) =>
  saveModelSelection(store, change, {}, fetchModels);
const view = async (fetchModels = anthropicOffers) =>
  describeModelSelection(await ensureMarketPrices('Anthropic', {}), {}, fetchModels);

beforeEach(() => {
  const objects = new Map<string, Uint8Array>();
  store = {
    backend: 'filesystem',
    put: async (key, bytes) => void objects.set(key, bytes),
    get: async (key) => objects.get(key) ?? null,
    delete: async (key) => void objects.delete(key),
    list: async () => [],
  };

  for (const [key, value] of Object.entries(ENV_MODELS)) {
    vi.stubEnv(key, value);
  }

  invalidateMarketPricesCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  invalidateMarketPricesCache();
});

describe('saving models', () => {
  it('changes every slot to models this build has never heard of', async () => {
    const saved = await save({
      models: {
        standard: 'claude-sonnet-6',
        premium: 'claude-opus-6',
        platinum: 'claude-opus-5-6',
        enhancer: 'claude-haiku-4-5',
      },
    });

    expect(saved).toEqual({ ok: true, warning: undefined });
    expect(getPlatformModel({})).toBe('claude-sonnet-6');
    expect(getTierModel('premium', {})).toBe('claude-opus-6');
    expect(getTierModel('platinum', {})).toBe('claude-opus-5-6');
    expect(getEnhancerModel({})).toBe('claude-haiku-4-5');
    expect(ratesFor('claude-sonnet-6', 'Anthropic', {})).toEqual(ratesFor('claude-sonnet-5-6', 'Anthropic', {}));
  });

  it('returns a slot to its environment variable, leaving the others', async () => {
    await save({ models: { standard: 'claude-sonnet-6', enhancer: 'claude-opus-6' } });
    await save({ models: { standard: null } });

    expect(getPlatformModel({})).toBe(ENV_MODELS.LLM_MODEL);
    expect(getEnhancerModel({})).toBe('claude-opus-6');
  });

  it('refuses a model Anthropic does not offer and changes nothing', async () => {
    const saved = await save({ models: { standard: 'claude-sonnet-7' } });

    expect(saved.ok ? '' : saved.errors.join()).toContain('Anthropic does not offer "claude-sonnet-7"');
    expect(getPlatformModel({})).toBe(ENV_MODELS.LLM_MODEL);
  });

  it('saves with a warning when Anthropic cannot be asked', async () => {
    const saved = await save({ models: { standard: 'claude-sonnet-6' } }, anthropicIsDown);

    expect(saved.ok && saved.warning).toContain('HTTP 503');
    expect(getPlatformModel({})).toBe('claude-sonnet-6');
  });

  it('a brand-new family needs its price, and works once it has one', async () => {
    const refused = await save({ models: { platinum: 'claude-nova-1' } });
    expect(refused.ok ? '' : refused.errors.join()).toContain('claude-nova-1');

    const prices = { 'claude-nova-1': { inputPerMTok: 12, outputPerMTok: 60, cachedInputPerMTok: 0.3 } };
    expect(await save({ models: { platinum: 'claude-nova-1' }, prices })).toEqual({ ok: true, warning: undefined });
    expect(getTierModel('platinum', {})).toBe('claude-nova-1');
    expect(ratesFor('claude-nova-1', 'Anthropic', {})).toMatchObject({ inputPerMTok: 12, cacheReadPerMTok: 0.3 });
  });

  it('never saves over a list it could not read', async () => {
    store = { ...store, get: async () => Promise.reject(new Error('storage down')) };
    await expect(save({ models: { standard: 'claude-sonnet-6' } })).rejects.toThrow('storage down');
  });
});

describe('showing models', () => {
  it('says what runs, why, and at what price', async () => {
    await save({ models: { standard: 'claude-sonnet-6' } });

    const [standard, premium, , enhancer] = (await view()).slots;

    expect(standard).toMatchObject({
      model: 'claude-sonnet-6',
      chosen: 'claude-sonnet-6',
      serverModel: ENV_MODELS.LLM_MODEL,
      price: { input: 2, output: 10, cachedInput: 0.1, estimatedFrom: 'claude-sonnet-5-6' },
      isUnknown: false,
    });
    expect(premium).toMatchObject({ chosen: null, model: 'claude-opus-5-6', serverSetting: 'PREMIUM_MODEL' });
    expect(premium.price?.estimatedFrom).toBeNull();
    expect(enhancer).toMatchObject({ model: 'claude-sonnet-5-6', serverSetting: 'ENHANCE_PROMPT_MODEL' });
  });

  it('flags a model the environment misspells, and only when Anthropic answered', async () => {
    vi.stubEnv('LLM_MODEL', 'claude-sonnet-5-66');
    expect((await view()).slots[0].isUnknown).toBe(true);
    expect((await view(anthropicIsDown)).slots[0].isUnknown).toBe(false);
  });

  it('the enhancer follows Standard when nothing names its model', async () => {
    vi.stubEnv('ENHANCE_PROMPT_MODEL', '');
    await save({ models: { standard: 'claude-sonnet-6' } });
    expect((await view()).slots[3]).toMatchObject({ model: getEnhancerModel({}), serverSetting: null });
  });
});
