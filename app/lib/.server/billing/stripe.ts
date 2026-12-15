/**
 * The Stripe client, and the checkout of premium store assets (SPEC §4.6, §4.9).
 *
 * Plans, credit packs and everything Stripe tells us afterwards live in `payments/`, where Stripe and Xsolla
 * follow the same rules.
 *
 * The user id of a payment is set by the server, never by the browser, so a payment cannot reach the wrong
 * account.
 */
import type Stripe from 'stripe';
import { createScopedLogger } from '~/utils/logger';
import { env, NotConfiguredError } from '~/lib/.server/env';
import { getBillingConfig } from './rates';
import { findCatalogItem } from '~/lib/.server/assets/catalog';
import { readStandInUrl } from '~/lib/.server/payments/settings';

const logger = createScopedLogger('stripe');

/** The port of a stand-in address that names none. */
const DEFAULT_HTTP_PORT = 80;

/** Where a client sends its requests: the stand-in of the tests when one is set, otherwise Stripe. */
function readClientAddress(context: unknown): Stripe.StripeConfig | undefined {
  const standInUrl = readStandInUrl(context);

  if (!standInUrl) {
    return undefined;
  }

  const { hostname, port } = new URL(standInUrl);

  return { host: hostname, port: Number(port) || DEFAULT_HTTP_PORT, protocol: 'http' };
}

/**
 * The Stripe client of this server. It is the only one: every call to Stripe goes through it.
 *
 * @throws NotConfiguredError when the secret key is missing.
 */
export async function getStripeClient(context?: unknown): Promise<Stripe> {
  // Read first, because it refuses a retired price setting before any money moves.
  const config = getBillingConfig(context);
  const secretKey = env(context, 'STRIPE_SECRET_KEY') ?? config.stripeSecretKey;

  if (!secretKey) {
    throw new NotConfiguredError(
      'Stripe',
      'Set STRIPE_SECRET_KEY in the server environment to enable credit purchases.',
    );
  }

  const stripeSdk = await import('stripe');

  return new stripeSdk.default(secretKey, readClientAddress(context));
}

/**
 * Is Stripe configured? A RENDERING/REPORTING hint — it must never throw.
 *
 * 🔴 `getBillingConfig` refuses a retired price variable (§4.4a, `CREATION_FLAT_CREDITS`), and this
 * function is on `/api/health`'s path via `buildHealthReport`. Unguarded, a retired var in someone's
 * environment would 503 the health endpoint — so the container fails its own readiness check and the
 * operator gets NO report telling them why. That is the `premiumSessionHint` defect exactly (`/api/me`
 * taken down by an unguarded `getPremiumTier`): a misconfiguration must not make the thing that would
 * REPORT it unreachable.
 *
 * Fail-loud still binds where it matters — every money path calls `getBillingConfig` directly and gets
 * the throw. Here the honest degraded answer is "not configured", which is also the safe direction: it
 * reports a capability as OFF rather than inventing one.
 */
export function isStripeConfigured(context?: unknown): boolean {
  try {
    return Boolean(getBillingConfig(context).stripeSecretKey);
  } catch {
    return false;
  }
}

export interface AssetCheckoutInput {
  userId: string;
  userEmail: string;
  assetId: string;
  successUrl: string;
  cancelUrl: string;
  context?: unknown;
}

/**
 * Start a ONE-TIME purchase of a premium store asset (§4.9).
 *
 * Same money rules as a credit pack: the price is looked up server-side from the catalog (never from
 * the client), and the webhook grants ownership to the SERVER-ASSERTED user id in the metadata. The
 * `kind: 'asset'` marker is what routes the webhook to the entitlement grant instead of the ledger.
 */
export async function createAssetCheckoutSession(
  input: AssetCheckoutInput,
): Promise<{ url: string; sessionId: string }> {
  const item = findCatalogItem(input.assetId);

  if (!item) {
    throw new Error(`Unknown catalog asset: ${input.assetId}`);
  }

  if (!item.premium || !item.priceCents) {
    throw new Error(`Asset ${input.assetId} is not a premium purchasable item.`);
  }

  const stripe = await getStripeClient(input.context);

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: input.userEmail,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: item.priceCents,
          product_data: { name: item.title, description: item.description ?? 'Premium store asset.' },
        },
      },
    ],

    // The webhook reads THIS (not the browser) — a purchase can never grant on the wrong account.
    metadata: { userId: input.userId, assetId: item.id, kind: 'asset' },

    // Also on the payment itself, because a refund names only the payment. It must not take credits back.
    payment_intent_data: { metadata: { kind: 'asset' } },

    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  });

  if (!session.url) {
    throw new Error('Stripe did not return a checkout URL.');
  }

  logger.info(`Asset checkout ${session.id} created for ${input.userId} (${item.id})`);

  return { url: session.url, sessionId: session.id };
}
