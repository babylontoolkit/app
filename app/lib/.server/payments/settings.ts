/**
 * Which payment companies this server can use, from its settings (SPEC §4.6).
 *
 * A company is on only when all its keys are set. With some of them it is `incomplete`, and the names of the
 * missing ones are known, so staff can see what to add. Never a value: a key does not leave this module
 * except through the reader its own gateway uses.
 */
import { DEFAULT_APP_URL } from '~/config/brand';
import { env, NotConfiguredError } from '~/lib/.server/env';
import { configuredAppUrl, isProductionServer } from '~/lib/.server/platform-urls';
import { PAYMENT_PROVIDERS, PROVIDER_NAMES, type PaymentProviderId } from './types';

/** `test` and `live` are on. A `test` company takes no real money. */
export type ProviderState = 'off' | 'incomplete' | 'test' | 'live';

/** One company as staff see it. */
export interface ProviderSettings {
  provider: PaymentProviderId;
  state: ProviderState;

  /** Names of the missing settings. Never a value. */
  missing: string[];
}

/** Everything the Xsolla gateway needs to talk to Xsolla. */
export interface XsollaKeys {
  merchantId: string;
  projectId: string;
  apiKey: string;
  webhookSecret: string;
  isSandbox: boolean;
}

const REQUIRED_SETTINGS: Readonly<Record<PaymentProviderId, readonly string[]>> = {
  stripe: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
  xsolla: ['XSOLLA_MERCHANT_ID', 'XSOLLA_PROJECT_ID', 'XSOLLA_API_KEY', 'XSOLLA_WEBHOOK_SECRET'],
};

const STRIPE_LIVE_KEY = /^(sk|rk)_live_/;
const STRIPE_TEST_KEY = /^(sk|rk)_test_/;

/** The mode a Stripe key is for, or `null` when it is not a key our server can use. */
function readStripeMode(context: unknown): 'test' | 'live' | null {
  const secretKey = env(context, 'STRIPE_SECRET_KEY') ?? '';

  if (STRIPE_LIVE_KEY.test(secretKey)) {
    return 'live';
  }

  return STRIPE_TEST_KEY.test(secretKey) ? 'test' : null;
}

/** Xsolla has no mode in its keys. It takes real payments only when the setting says so in exactly this word. */
function isXsollaSandbox(context: unknown): boolean {
  return env(context, 'XSOLLA_SANDBOX') !== 'false';
}

function describeProvider(provider: PaymentProviderId, context: unknown): ProviderSettings {
  const required = REQUIRED_SETTINGS[provider];
  const missing = required.filter((name) => env(context, name) === undefined);

  if (missing.length === required.length) {
    return { provider, state: 'off', missing: [] };
  }

  if (missing.length > 0) {
    return { provider, state: 'incomplete', missing };
  }

  if (provider === 'xsolla') {
    return { provider, state: isXsollaSandbox(context) ? 'test' : 'live', missing: [] };
  }

  const stripeMode = readStripeMode(context);

  return stripeMode
    ? { provider, state: stripeMode, missing: [] }
    : { provider, state: 'incomplete', missing: ['STRIPE_SECRET_KEY'] };
}

/** Every company with its state, in the order they are offered. Never throws. */
export function describeProviders(context?: unknown): ProviderSettings[] {
  return PAYMENT_PROVIDERS.map((provider) => describeProvider(provider, context));
}

/** The companies a user can pay with now, in the order they are offered. */
export function availableProviders(context?: unknown): PaymentProviderId[] {
  return describeProviders(context)
    .filter(({ state }) => state === 'test' || state === 'live')
    .map(({ provider }) => provider);
}

/**
 * The Xsolla keys.
 *
 * @throws NotConfiguredError when one is missing. The message names the missing settings.
 */
export function readXsollaKeys(context?: unknown): XsollaKeys {
  const missing = REQUIRED_SETTINGS.xsolla.filter((name) => env(context, name) === undefined);

  if (missing.length > 0) {
    throw new NotConfiguredError('Xsolla', `Set ${missing.join(', ')} in the server environment.`);
  }

  const [merchantId, projectId, apiKey, webhookSecret] = REQUIRED_SETTINGS.xsolla.map((name) => env(context, name)!);

  return { merchantId, projectId, apiKey, webhookSecret, isSandbox: isXsollaSandbox(context) };
}

/**
 * The address of the stand-in payment server of the tests, or `null`.
 *
 * @throws Error in production, where it would send real buyers to a server that takes no money.
 */
export function readStandInUrl(context?: unknown): string | null {
  const standInUrl = env(context, 'PAYMENTS_STAND_IN_URL');

  if (!standInUrl) {
    return null;
  }

  if (isProductionServer(context)) {
    throw new Error('PAYMENTS_STAND_IN_URL is for tests and must not be set in production.');
  }

  return standInUrl;
}

/** A warning for staff when the keys do not fit the site, or `null`. */
export function describeModeProblem(settings: ProviderSettings, context?: unknown): string | null {
  const isLiveSite = isProductionServer(context) && configuredAppUrl(context) === DEFAULT_APP_URL;
  const name = PROVIDER_NAMES[settings.provider];

  if (isLiveSite && settings.state === 'test') {
    return `This live site takes test payments from ${name}. No real money arrives.`;
  }

  if (!isLiveSite && settings.state === 'live') {
    return `This is not the live site, but ${name} takes real payments here.`;
  }

  return null;
}
