/** What the payment routes share (SPEC §4.6): the limit on how often a person may ask, and one way to answer. */
import { json } from '@remix-run/cloudflare';
import { ALERT_SIGNALS, getMonitor } from '~/lib/.server/monitoring';
import { enforceUserRateLimit, type UserRateLimitRule } from '~/lib/.server/security/user-rate-limit';
import { createScopedLogger } from '~/utils/logger';
import { receivePaymentMessage, UnknownBuyerError, type MessageOutcome } from './apply-event';
import type { PurchaseStart } from './purchase';
import { describeProviders } from './settings';
import { InvalidPaymentSignatureError, PROVIDER_NAMES, type PaymentMessage, type PaymentProviderId } from './types';

const logger = createScopedLogger('payment-routes');

/** Every purchase and plan change asks a payment company something, so one person gets this many. */
const BILLING_RATE_LIMIT: UserRateLimitRule = { windowMs: 10 * 60 * 1000, max: 20 };

/** How a company's message ended, for the route to say in that company's own words. */
export type MessageResult =
  | { result: 'accepted'; outcome: MessageOutcome }
  | { result: 'bad_signature' }
  | { result: 'unknown_buyer' }
  | { result: 'failed' };

/**
 * Count one purchase or plan change of this user.
 *
 * @throws RateLimitedError when there were too many. The purchase and plan routes share one count.
 */
export async function enforceBillingRateLimit(userId: string): Promise<void> {
  await enforceUserRateLimit({ userId, bucket: 'billing', rule: BILLING_RATE_LIMIT, subject: 'billing requests' });
}

/** The fields of a JSON body, none of them checked yet. A body that is not a JSON object has no fields. */
export async function readBodyFields(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();

    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** An id from a body. Anything that is not text becomes the empty id, which nothing has. */
export function readIdField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** A request we cannot use, in the shape of `errorResponse`. */
export function badRequest(message: string): Response {
  return json({ error: true, message, statusCode: 400, isRetryable: false }, { status: 400 });
}

/** Tell the browser where to pay, or that the change is planned and needs no payment today. */
export function answerPurchaseStart(start: PurchaseStart): Response {
  return start.kind === 'checkout'
    ? json({ url: start.url, orderId: start.orderId })
    : json({ scheduled: true, startsAt: start.startsAt });
}

/**
 * Hand a company's message over, and alert staff when it was refused or our side failed. Never throws.
 *
 * A company without any settings sends us nothing, so a message in its name is a stranger's. It is refused
 * without an alert, or anyone could bury a real one.
 *
 * @param message - The body exactly as it arrived, and its signature header.
 */
export async function handlePaymentMessage(
  provider: PaymentProviderId,
  message: PaymentMessage,
  context: unknown,
): Promise<MessageResult> {
  const name = PROVIDER_NAMES[provider];

  if (describeProviders(context).some((settings) => settings.provider === provider && settings.state === 'off')) {
    logger.warn(`Refused a ${name} message: ${name} is not set up on this server.`);

    return { result: 'failed' };
  }

  try {
    return { result: 'accepted', outcome: await receivePaymentMessage(provider, message, context) };
  } catch (error) {
    if (error instanceof UnknownBuyerError) {
      return { result: 'unknown_buyer' };
    }

    if (error instanceof InvalidPaymentSignatureError) {
      // Somebody is trying out a public address that adds credits.
      getMonitor(context).alert(ALERT_SIGNALS.WEBHOOK_FAILURE, `${name} webhook rejected: invalid signature`, {
        severity: 'warning',
        scope: 'payments',
      });

      return { result: 'bad_signature' };
    }

    const reason = (error as Error)?.message ?? String(error);

    // The customer may have paid. Their money is in limbo until the company sends the message again.
    logger.error(`A ${name} message failed, asking for it again: ${reason}`);
    getMonitor(context).alert(ALERT_SIGNALS.WEBHOOK_FAILURE, `${name} webhook processing failed: ${reason}`, {
      severity: 'critical',
      scope: 'payments',
    });

    return { result: 'failed' };
  }
}
