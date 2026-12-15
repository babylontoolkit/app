/**
 * Xsolla, the second payment company (SPEC §4.6).
 *
 * Xsolla holds the prices and works out the country itself, so neither is ever sent. A pack is an item of its
 * shop, found by SKU. A plan is found by our own plan id. Every plan change is a new plan on Xsolla's payment
 * page, because its own plan change splits the price.
 */
import { createScopedLogger } from '~/utils/logger';
import { getCreditPack, xsollaSku } from '~/lib/.server/billing/catalog';
import { describeCreditRules, readCreditAgeSettings } from '~/lib/.server/billing/credit-age';
import { ALERT_SIGNALS, getMonitor } from '~/lib/.server/monitoring';
import { readStandInUrl, readXsollaKeys } from './settings';
import {
  InvalidPaymentSignatureError,
  PaymentProviderError,
  PurchaseRefusedError,
  type CheckoutPage,
  type CheckoutRequest,
  type CompanySubscription,
  type PaymentEvent,
  type PaymentGateway,
  type PaymentMessage,
  type SubscriptionChange,
  type SubscriptionRecord,
} from './types';
import {
  describeUnmatchedMoney,
  isValidXsollaSignature,
  readText,
  readXsollaMessage,
  readXsollaPlan,
} from './xsolla-messages';

const logger = createScopedLogger('xsolla');

const REQUEST_TIMEOUT_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

/** How much of a refusal goes to the log. */
const LOGGED_ANSWER_LENGTH = 500;

const UNREACHABLE = 'Xsolla could not be reached. Please try again.';

/** The plan states we can set at Xsolla. */
type RequestedPlanStatus = 'canceled' | 'non_renewing' | 'active';

/** What Xsolla answered to one call. `body` is `null` when it was empty, or a refusal that is not JSON. */
interface XsollaAnswer {
  status: number;
  isOk: boolean;
  body: unknown;
}

interface XsollaAddresses {
  store: string;
  api: string;
  subscriptions: string;

  /** The payment page, up to where the token goes. */
  paymentPage: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Whole days until the paid month ends, so the lower plan starts when the current one stops. At least 1. */
function countTrialDays(currentPeriodEnd: string | null): number {
  const periodEnd = currentPeriodEnd ? Date.parse(currentPeriodEnd) : NaN;

  if (Number.isNaN(periodEnd)) {
    throw new PurchaseRefusedError('We do not know yet when your paid month ends. Please try again later.', 409);
  }

  return Math.max(1, Math.ceil((periodEnd - Date.now()) / DAY_MS));
}

/** Sells through Xsolla. Its keys are read on each call, so a server without them can still create it. */
export class XsollaGateway implements PaymentGateway {
  readonly provider = 'xsolla';

  private readonly _context: unknown;
  private readonly _fetcher: typeof fetch;

  constructor(context?: unknown, fetcher: typeof fetch = (input, init) => fetch(input, init)) {
    this._context = context;
    this._fetcher = fetcher;
  }

  async createCheckout(request: CheckoutRequest): Promise<CheckoutPage> {
    const { kind } = request.order;

    if (kind === 'downgrade') {
      // Without trial days it would be charged today.
      throw new Error('A downgrade is started with scheduleDowngrade.');
    }

    return kind === 'pack' ? this._openPackPage(request) : this._openPlanPage(request);
  }

  /**
   * The page where the buyer confirms the lower plan, which is free until the paid month ends. The current plan
   * is set not to renew only when Xsolla says the lower one was created.
   */
  async scheduleDowngrade(request: CheckoutRequest & { current: SubscriptionRecord }): Promise<CheckoutPage> {
    return this._openPlanPage(request, countTrialDays(request.current.currentPeriodEnd));
  }

  /** The lower plan goes first. If the second call fails, trying again does both without harm. */
  async cancelDowngrade(current: SubscriptionRecord, scheduled: SubscriptionRecord | null): Promise<void> {
    if (scheduled) {
      await this.cancelNow(scheduled);
    }

    await this.setRenewal(current, true);
  }

  async setRenewal(subscription: SubscriptionRecord, renews: boolean): Promise<void> {
    this._requireOk(await this._requestPlanStatus(subscription, renews ? 'active' : 'non_renewing'));
  }

  async cancelNow(subscription: CompanySubscription): Promise<void> {
    const answer = await this._requestPlanStatus(subscription, 'canceled');

    if (answer.isOk) {
      return;
    }

    // Xsolla may refuse to cancel a plan that has ended or is gone, and that plan is as good as cancelled.
    const plan = await this._readPlan(subscription);

    if (plan && plan.status !== 'canceled') {
      throw new PaymentProviderError(UNREACHABLE);
    }
  }

  async readSubscription(subscription: SubscriptionRecord): Promise<SubscriptionChange | null> {
    return this._readPlan(subscription);
  }

  /** Xsolla's page has its own way out, so it takes no return address. */
  async openCardPage(subscription: SubscriptionRecord): Promise<{ url: string }> {
    const { projectId } = readXsollaKeys(this._context);
    const address = `${this._addresses().subscriptions}/api/v1/projects/${projectId}/subscriptions/user_account`;
    const answer = await this._request('POST', address, { user_v1: subscription.userId, locale: 'en' });

    return { url: this._requireField(answer, 'redirect_url') };
  }

  async readMessage(message: PaymentMessage): Promise<PaymentEvent[]> {
    const { webhookSecret } = readXsollaKeys(this._context);

    if (!isValidXsollaSignature(message.rawBody, message.signature, webhookSecret)) {
      throw new InvalidPaymentSignatureError('The message was not signed by Xsolla.');
    }

    const body = parseJson(message.rawBody);
    const events = readXsollaMessage(body);
    const unmatchedMoney = describeUnmatchedMoney(body);

    // The message is still accepted: sent again, it would say the same.
    if (unmatchedMoney) {
      getMonitor(this._context).alert(ALERT_SIGNALS.WEBHOOK_FAILURE, unmatchedMoney, {
        severity: 'critical',
        scope: 'payments',
      });
    } else if (events.length === 0) {
      const messageType = readText((body as { notification_type?: unknown } | null)?.notification_type);
      logger.info(`Nothing to do for a message of type ${messageType ?? 'unknown'}.`);
    }

    return events;
  }

  /* ------------------------------------------------------------ payment pages */

  private async _openPackPage({ order, user, returnUrl, buyerAddress }: CheckoutRequest): Promise<CheckoutPage> {
    const pack = getCreditPack(order.itemId);

    if (!pack) {
      throw new PurchaseRefusedError('That is no longer for sale.', 404);
    }

    const { projectId, isSandbox } = readXsollaKeys(this._context);
    const rules = describeCreditRules(readCreditAgeSettings(this._context));

    const answer = await this._request(
      'POST',
      `${this._addresses().store}/api/v3/project/${projectId}/admin/payment/token`,
      {
        user: { id: { value: user.id }, email: { value: user.email } },
        purchase: {
          items: [
            {
              sku: xsollaSku(pack),
              quantity: 1,
              description: rules.countries ? `${rules.pack} ${rules.countries}` : rules.pack,
            },
          ],
        },
        sandbox: isSandbox,
        settings: { external_id: order.id, return_url: returnUrl },
        custom_parameters: { orderId: order.id },
      },
      buyerAddress ? { 'X-User-Ip': buyerAddress } : {},
    );

    return this._readPaymentPage(answer);
  }

  private async _openPlanPage(
    { order, user, returnUrl }: CheckoutRequest,
    trialDays: number | null = null,
  ): Promise<CheckoutPage> {
    const { merchantId, projectId, isSandbox } = readXsollaKeys(this._context);

    const answer = await this._request('POST', `${this._addresses().api}/merchant/v2/merchants/${merchantId}/token`, {
      user: { id: { value: user.id }, email: { value: user.email } },
      settings: {
        project_id: Number(projectId),
        external_id: order.id,
        currency: 'USD',
        return_url: returnUrl,
        ...(isSandbox ? { mode: 'sandbox' } : {}),
      },
      purchase: {
        subscription: { plan_id: order.itemId, ...(trialDays === null ? {} : { trial_days: trialDays }) },
      },
      custom_parameters: { orderId: order.id },
    });

    return this._readPaymentPage(answer);
  }

  private _readPaymentPage(answer: XsollaAnswer): CheckoutPage {
    const token = this._requireField(answer, 'token');

    return { url: `${this._addresses().paymentPage}${encodeURIComponent(token)}`, providerCheckoutId: null };
  }

  /* --------------------------------------------------------------------- plans */

  /**
   * Staff can give a plan to another account, but Xsolla keeps it under the user who bought it. So when this user
   * has no such plan, the plan itself is asked whose it is.
   */
  private async _requestPlanStatus(
    subscription: CompanySubscription,
    status: RequestedPlanStatus,
  ): Promise<XsollaAnswer> {
    const answer = await this._putPlanStatus(subscription, status);

    if (answer.status !== HTTP_NOT_FOUND) {
      return answer;
    }

    const buyerId = (await this._readPlan(subscription))?.userId;

    return buyerId && buyerId !== subscription.userId
      ? this._putPlanStatus({ ...subscription, userId: buyerId }, status)
      : answer;
  }

  private async _putPlanStatus(
    { userId, providerSubscriptionId }: CompanySubscription,
    status: RequestedPlanStatus,
  ): Promise<XsollaAnswer> {
    const { projectId } = readXsollaKeys(this._context);
    const userPath = `projects/${projectId}/users/${encodeURIComponent(userId)}`;
    const planPath = `subscriptions/${encodeURIComponent(providerSubscriptionId)}`;

    return this._request('PUT', `${this._addresses().api}/merchant/v2/${userPath}/${planPath}`, { status });
  }

  /** The plan as Xsolla has it, or `null` when it has no such plan. */
  private async _readPlan(subscription: CompanySubscription): Promise<SubscriptionChange | null> {
    const { projectId } = readXsollaKeys(this._context);
    const planPath = `subscriptions/${encodeURIComponent(subscription.providerSubscriptionId)}`;
    const answer = await this._request(
      'GET',
      `${this._addresses().api}/merchant/v2/projects/${projectId}/${planPath}`,
      null,
    );

    if (answer.status === HTTP_NOT_FOUND) {
      return null;
    }

    const plan = readXsollaPlan(this._requireOk(answer), subscription, Date.now());

    if (!plan) {
      logger.error(`Xsolla's answer about plan ${subscription.providerSubscriptionId} has no status we know.`);
      throw new PaymentProviderError(UNREACHABLE);
    }

    return plan;
  }

  /* ------------------------------------------------------------------ requests */

  private _addresses(): XsollaAddresses {
    const standInUrl = readStandInUrl(this._context)?.replace(/\/+$/, '');

    if (standInUrl) {
      return {
        store: `${standInUrl}/xsolla-store`,
        api: `${standInUrl}/xsolla-api`,
        subscriptions: `${standInUrl}/xsolla-subscriptions`,
        paymentPage: `${standInUrl}/xsolla-pay?token=`,
      };
    }

    const paymentHost = readXsollaKeys(this._context).isSandbox ? 'sandbox-secure.xsolla.com' : 'secure.xsolla.com';

    return {
      store: 'https://store.xsolla.com',
      api: 'https://api.xsolla.com',
      subscriptions: 'https://subscriptions.xsolla.com',
      paymentPage: `https://${paymentHost}/paystation4/?token=`,
    };
  }

  /**
   * One call to Xsolla. A refusal (4xx) is answered, because for some calls it is good news.
   *
   * @throws PaymentProviderError when there is no answer in time, it is not JSON, or Xsolla has a fault of its own.
   */
  private async _request(
    method: 'GET' | 'POST' | 'PUT',
    address: string,
    requestBody: object | null,
    headers: Record<string, string> = {},
  ): Promise<XsollaAnswer> {
    const { merchantId, apiKey } = readXsollaKeys(this._context);
    const fetcher = this._fetcher;

    try {
      const response = await fetcher(address, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${merchantId}:${apiKey}`).toString('base64')}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...headers,
        },
        body: requestBody ? JSON.stringify(requestBody) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();

      if (!response.ok) {
        logger.error(`${method} ${address} answered ${response.status}: ${text.slice(0, LOGGED_ANSWER_LENGTH)}`);
      }

      if (response.status >= HTTP_SERVER_ERROR) {
        throw new PaymentProviderError(UNREACHABLE);
      }

      const body = parseJson(text);

      // A web page with status 200 comes from something in between, not from Xsolla, and confirms nothing.
      if (response.ok && text && body === null) {
        throw new Error('the answer is not JSON');
      }

      return { status: response.status, isOk: response.ok, body };
    } catch (error) {
      if (error instanceof PaymentProviderError) {
        throw error;
      }

      logger.error(`${method} ${address} failed: ${(error as Error)?.message ?? error}`);
      throw new PaymentProviderError(UNREACHABLE);
    }
  }

  /** The body of an answer that must be a success. The refusal itself is already in the log. */
  private _requireOk(answer: XsollaAnswer): unknown {
    if (!answer.isOk) {
      throw new PaymentProviderError(UNREACHABLE);
    }

    return answer.body;
  }

  private _requireField(answer: XsollaAnswer, field: 'token' | 'redirect_url'): string {
    const body = this._requireOk(answer) as Record<string, unknown> | null;
    const value = readText(body?.[field]);

    if (!value) {
      logger.error(`Xsolla answered ${answer.status} without ${field}.`);
      throw new PaymentProviderError(UNREACHABLE);
    }

    return value;
  }
}
