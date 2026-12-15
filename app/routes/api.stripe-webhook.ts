/**
 * Stripe webhook (SPEC §4.6).
 *
 * **This is a public, unauthenticated URL that grants credits.** Three things keep it honest, and all
 * three are load-bearing:
 *
 * 1. **The signature.** `StripeGateway.readMessage` verifies the HMAC before trusting a single field. Without
 *    it, anyone who can POST here can mint themselves an unlimited balance.
 * 2. **The raw body.** We read `request.text()` and pass the bytes through UNPARSED. Parsing and
 *    re-serializing the JSON changes the bytes, the HMAC no longer matches, and every real payment
 *    starts failing — a bug that only ever shows up in production, against real money.
 * 3. **2xx on a duplicate.** Stripe retries deliveries. The ledger's unique index on `payment_ref`
 *    catches the replay, and we must answer 200 — a 500 makes Stripe retry the same event forever.
 *
 * There is no session here: Stripe is the caller, not the user. What was bought, and by whom, comes from our
 * own order, which the message only names.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { handlePaymentMessage } from '~/lib/.server/payments/route-helpers';

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return json({ error: true, message: 'Method not allowed.' }, { status: 405 });
  }

  // RAW bytes. Never `request.json()` — re-serializing breaks the HMAC.
  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');
  const handled = await handlePaymentMessage('stripe', { rawBody, signature }, context);

  if (handled.result === 'accepted') {
    return json({ received: true, ...handled.outcome });
  }

  // Trying again cannot help a bad signature, so this is the one refusal Stripe should take as final.
  if (handled.result === 'bad_signature') {
    return json({ error: true, message: 'Invalid signature.' }, { status: 400 });
  }

  // 5xx SO THAT Stripe sends it again: the customer may have paid and must get their credits.
  return json({ error: true, message: 'Could not process the event.' }, { status: 500 });
}
