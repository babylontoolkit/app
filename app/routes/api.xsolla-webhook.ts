/**
 * Xsolla webhook (SPEC §4.6).
 *
 * A public URL that grants credits, kept honest like `api.stripe-webhook.ts`: the signature is checked over
 * the raw text before anything in it is read, and a message that comes twice is answered with 200.
 *
 * Xsolla also asks here whether a user exists, before it opens its payment page. Its answers have a fixed
 * shape, `{ error: { code, message } }`, and it shows or retries by the code.
 */
import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { handlePaymentMessage } from '~/lib/.server/payments/route-helpers';

function refuse(status: 400 | 405 | 500, code: string, message: string): Response {
  return json({ error: { code, message } }, { status });
}

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return refuse(405, 'INVALID_PARAMETER', 'Method not allowed.');
  }

  // The signature covers the exact bytes, so the body goes on unparsed.
  const rawBody = await request.text();
  const signature = request.headers.get('authorization');
  const handled = await handlePaymentMessage('xsolla', { rawBody, signature }, context);

  if (handled.result === 'accepted') {
    return json({});
  }

  if (handled.result === 'bad_signature') {
    return refuse(400, 'INVALID_SIGNATURE', 'Invalid signature');
  }

  if (handled.result === 'unknown_buyer') {
    return refuse(400, 'INVALID_USER', 'Invalid user');
  }

  // 5xx so that Xsolla sends it again: the customer may have paid.
  return refuse(500, 'TEMPORARY_ERROR', 'Please send this again.');
}
