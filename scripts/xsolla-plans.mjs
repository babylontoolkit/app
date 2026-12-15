#!/usr/bin/env node
/**
 * Create the three monthly plans at Xsolla, once per Xsolla project (SPEC §4.6).
 *
 * Xsolla lets nobody choose a plan's external id in its website, and our checkout finds a plan by that id. So
 * the plans are made here. The packs are entered by hand.
 *
 *   node scripts/xsolla-plans.mjs
 *
 * Running it again is safe: a plan that is already there is left alone. It changes no price of an existing plan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * A copy of `SUBSCRIPTION_PLANS` in `app/lib/.server/billing/catalog.ts`, which plain Node cannot import.
 * The test "the plan script holds the same plans as our price list" fails when the two differ.
 */
export const MONTHLY_PLANS = [
  { id: 'sub_starter', name: 'Starter', priceCents: 3000 },
  { id: 'sub_pro', name: 'Pro', priceCents: 9000 },
  { id: 'sub_studio', name: 'Studio', priceCents: 22500 },
];

const API_URL = 'https://api.xsolla.com/merchant/v2';
const REQUEST_TIMEOUT_MS = 15_000;
const CENTS_PER_DOLLAR = 100;

/** Resolve a var from process.env, then from .env.local / .env. The first one with a value wins, as in the app. */
function resolveEnv(name) {
  if (process.env[name]) {
    return process.env[name];
  }

  for (const file of ['.env.local', '.env']) {
    const full = path.join(process.cwd(), file);

    if (!fs.existsSync(full)) {
      continue;
    }

    for (const raw of fs.readFileSync(full, 'utf8').split('\n')) {
      const line = raw.trim();

      if (!line || line.startsWith('#')) {
        continue;
      }

      const separatorIndex = line.indexOf('=');

      if (separatorIndex <= 0 || line.slice(0, separatorIndex).trim() !== name) {
        continue;
      }

      const value = line
        .slice(separatorIndex + 1)
        .trim()
        .replace(/^["']|["']$/g, '');

      if (value) {
        return value;
      }
    }
  }

  return undefined;
}

/**
 * The external ids in Xsolla's list of plans. Guessing here could make the same plan twice.
 *
 * @param {unknown} plans
 * @returns {string[]}
 * @throws {Error} When it is not a list, or a plan in it has no external id we can read.
 */
function readPlanIds(plans) {
  if (!Array.isArray(plans)) {
    throw new Error('Xsolla did not answer with a list of plans.');
  }

  return plans.map((plan) => {
    const externalId = plan?.external_id;

    if (typeof externalId !== 'string' || externalId.trim() === '') {
      throw new Error(
        `Xsolla listed a plan without an external_id we can read (plan ${plan?.id ?? 'unknown'}). ` +
          'Nothing was created. Look at the plans of this project at Xsolla first.',
      );
    }

    return externalId;
  });
}

/**
 * Creates the plans that Xsolla does not have yet.
 *
 * @param {{ merchantId: string, projectId: string, apiKey: string }} keys
 * @param {typeof fetch} fetcher
 * @param {(line: string) => void} print - Receives one line per plan. Never a key.
 * @returns {Promise<void>}
 * @throws {Error} When Xsolla refuses a call, or lists plans in a way we cannot read. Every list is read before
 *   the first plan is made. Plans made before a later refusal stay, and the next run skips them.
 */
export async function createMissingPlans({ merchantId, projectId, apiKey }, fetcher, print) {
  const plansUrl = `${API_URL}/projects/${projectId}/subscriptions/plans`;
  const headers = {
    Authorization: `Basic ${Buffer.from(`${merchantId}:${apiKey}`).toString('base64')}`,
    'Content-Type': 'application/json',
  };

  const request = async (url, options = {}) => {
    const response = await fetcher(url, { ...options, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const text = await response.text();

    if (!response.ok) {
      throw new Error(`Xsolla answered ${response.status}: ${text}`);
    }

    return text ? JSON.parse(text) : null;
  };

  const knownPlanIds = new Set();

  for (const plan of MONTHLY_PLANS) {
    for (const knownPlanId of readPlanIds(await request(`${plansUrl}?external_id=${plan.id}`))) {
      knownPlanIds.add(knownPlanId);
    }
  }

  for (const plan of MONTHLY_PLANS) {
    if (knownPlanIds.has(plan.id)) {
      print(`${plan.id}: already there, left alone.`);
      continue;
    }

    await request(plansUrl, {
      method: 'POST',
      body: JSON.stringify({
        name: { en: plan.name },
        charge: {
          amount: plan.priceCents / CENTS_PER_DOLLAR,
          currency: 'USD',
          period: { value: 1, type: 'month' },
        },
        external_id: plan.id,
      }),
    });
    print(`${plan.id}: created.`);
  }
}

async function main() {
  const merchantId = resolveEnv('XSOLLA_MERCHANT_ID');
  const projectId = resolveEnv('XSOLLA_PROJECT_ID');
  const apiKey = resolveEnv('XSOLLA_API_KEY');

  if (!merchantId || !projectId || !apiKey) {
    console.error('Set XSOLLA_MERCHANT_ID, XSOLLA_PROJECT_ID and XSOLLA_API_KEY in .env.local first.');
    process.exit(1);
  }

  try {
    await createMissingPlans({ merchantId, projectId, apiKey }, fetch, console.log);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
