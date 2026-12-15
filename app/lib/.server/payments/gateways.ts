/**
 * The one door to a payment company (SPEC §4.6). Everything that is not about one company's own format asks
 * for a gateway here and never knows which company it talks to.
 */
import { StripeGateway } from './stripe-gateway';
import type { PaymentGateway, PaymentProviderId } from './types';
import { XsollaGateway } from './xsolla-gateway';

let _testGateways: Partial<Record<PaymentProviderId, PaymentGateway>> | undefined;

/** The gateway of one company, with the settings of this request. */
export function getPaymentGateway(provider: PaymentProviderId, context?: unknown): PaymentGateway {
  const testGateway = _testGateways?.[provider];

  if (testGateway) {
    return testGateway;
  }

  return provider === 'stripe' ? new StripeGateway(context) : new XsollaGateway(context);
}

/** Test seam. `undefined` brings the real companies back. */
export function setPaymentGateways(gateways: Partial<Record<PaymentProviderId, PaymentGateway>> | undefined): void {
  _testGateways = gateways;
}
