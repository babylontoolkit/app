/**
 * Our own orders, subscriptions and payments (SPEC §4.6).
 *
 * Two backends behind one getter, like the ledger: Postgres in production (`supabase-store.ts`, migration
 * 0037) and files in local development. Both keep the same promises: a payment is saved once, at most one
 * plan per user is current, and a failed read throws. "We could not read it" must never look like "there is
 * none", because the second answer can cost a paying user their plan.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { FsJsonTable } from '~/lib/.server/projects/store';
import { platformDataDir } from '~/lib/.server/prompt/store';
import { isSupabaseConfigured } from '~/lib/.server/supabase/client';
import { isUuid } from '~/lib/.server/uuid';
import { OPEN_ORDER_STATUSES, STUCK_PAYMENT_MS, SupabasePaymentsStore, UNMATCHED_REVERSAL_MS } from './supabase-store';
import type { PaymentOrder, PaymentProviderId, PaymentRecord, PaymentReversal, SubscriptionRecord } from './types';

/** An order as a user starts it. The store adds the id, the dates and the status `pending`. */
export interface NewOrder
  extends Omit<PaymentOrder, 'id' | 'status' | 'providerCheckoutId' | 'createdAt' | 'updatedAt'> {}

/** A payment as a company reported it, before anything was given back. */
export type NewPayment = Omit<PaymentRecord, 'id' | 'refundedCents' | 'isCountryChecked' | 'createdAt' | 'updatedAt'>;

/** What a company says about one of its subscriptions. Which plan is current is not among it. */
export type SubscriptionFields = Omit<
  SubscriptionRecord,
  'id' | 'isCurrent' | 'stopRequestedAt' | 'createdAt' | 'updatedAt'
>;

export type OrderChange = Partial<Pick<PaymentOrder, 'status' | 'providerCheckoutId'>>;

export type SubscriptionUpdate = Partial<
  Pick<
    SubscriptionRecord,
    | 'planId'
    | 'priceCents'
    | 'creditsPerMonth'
    | 'pendingPlanId'
    | 'status'
    | 'currentPeriodEnd'
    | 'cancelAtPeriodEnd'
    | 'stopRequestedAt'
    | 'checkedAt'
  >
>;

export type PaymentUpdate = Partial<Omit<PaymentRecord, 'id' | 'provider' | 'paymentRef' | 'createdAt' | 'updatedAt'>>;

export interface PaymentsStore {
  createOrder(order: NewOrder): Promise<PaymentOrder>;

  /** `null` also for an id that is not a UUID: a company may send anything. */
  getOrder(orderId: string): Promise<PaymentOrder | null>;
  updateOrder(orderId: string, change: OrderChange): Promise<void>;

  /** Orders of this user still waiting for a payment, newest first. */
  listOpenOrders(userId: string): Promise<PaymentOrder[]>;

  /** The user's newest `downgrade` order with status `scheduled`. It holds the price and credits they agreed to. */
  findScheduledDowngrade(userId: string): Promise<PaymentOrder | null>;

  getCurrentSubscription(userId: string): Promise<SubscriptionRecord | null>;
  getSubscription(provider: PaymentProviderId, providerSubscriptionId: string): Promise<SubscriptionRecord | null>;

  /** Every plan this user has or had, newest first. */
  listSubscriptions(userId: string): Promise<SubscriptionRecord[]>;

  /**
   * Create or replace the record of one company subscription. Never changes which plan is current. `canceled` is
   * final: a record with that status keeps it, and only the other fields change. The answer is what was saved.
   */
  saveSubscription(fields: SubscriptionFields): Promise<SubscriptionRecord>;

  /** `canceled` is final here too. */
  updateSubscription(id: string, change: SubscriptionUpdate): Promise<void>;

  /**
   * Make this the user's one current plan, clear its own stop mark, and mark every other plan of theirs that
   * is not cancelled to be stopped.
   */
  makeCurrent(subscriptionId: string): Promise<void>;

  /** Plans that must still be cancelled at their company, the longest waiting first. */
  listSubscriptionsToStop(limit: number): Promise<SubscriptionRecord[]>;

  /**
   * Live records, which is every one that is not `canceled`, whose paid month ended before `endedBefore` and
   * that were last checked before `checkedBefore`. The longest unchecked first.
   */
  listStaleSubscriptions(endedBefore: string, checkedBefore: string, limit: number): Promise<SubscriptionRecord[]>;

  /** Save a payment once. A repeat returns the record that is already there. */
  savePayment(payment: NewPayment): Promise<PaymentRecord>;
  updatePayment(id: string, change: PaymentUpdate): Promise<PaymentRecord>;

  /** `null` also for an id that is not a UUID. */
  getPayment(id: string): Promise<PaymentRecord | null>;
  findPaymentByProviderId(provider: PaymentProviderId, providerPaymentId: string): Promise<PaymentRecord | null>;

  /** The user's payments, newest first. */
  listPayments(userId: string, limit: number): Promise<PaymentRecord[]>;

  /**
   * Payments staff should look at, the longest waiting first: needs review, stuck in `received` for 15
   * minutes, or credited with no country and not seen yet.
   */
  listPaymentsToCheck(limit: number): Promise<PaymentRecord[]>;

  /** Save a refund or dispute. A repeat keeps the larger amount. */
  saveReversal(reversal: PaymentReversal): Promise<void>;
  listReversals(provider: PaymentProviderId, providerPaymentId: string): Promise<PaymentReversal[]>;

  /** Reversals older than an hour whose payment we do not know, the oldest first. */
  listUnmatchedReversals(limit: number): Promise<PaymentReversal[]>;

  getStripeCustomerId(userId: string): Promise<string | null>;
  setStripeCustomerId(userId: string, customerId: string): Promise<void>;

  /** Remember that a company sent a message we accepted. */
  recordMessage(provider: PaymentProviderId, receivedAt: string): Promise<void>;
  lastMessageTimes(): Promise<Partial<Record<PaymentProviderId, string>>>;
}

/** A reversal's id may hold any character, so its file is named after the id in hex. */
interface StoredReversal {
  id: string;
  reversal: PaymentReversal;
}

interface StoredCustomer {
  id: string;
  stripeCustomerId: string;
}

interface StoredProviderStatus {
  id: PaymentProviderId;
  lastMessageAt: string;
}

const byOldest = (first: { createdAt: string }, second: { createdAt: string }): number =>
  first.createdAt.localeCompare(second.createdAt);

const byNewest = (first: { createdAt: string }, second: { createdAt: string }): number => byOldest(second, first);

/** Whether a refund of `next` cents is more than one of `known` cents. `null` is all of it, the largest. */
function isLargerReversal(next: number | null, known: number | null): boolean {
  if (known === null) {
    return false;
  }

  return next === null || next > known;
}

/**
 * The payment records of local development, one file per record.
 *
 * Every change runs after the one before it, which is what the unique keys and the lock are in Postgres.
 * Single-process only, like `FsLedger`.
 */
export class FsPaymentsStore implements PaymentsStore {
  private readonly _orders: FsJsonTable<PaymentOrder>;
  private readonly _subscriptions: FsJsonTable<SubscriptionRecord>;
  private readonly _payments: FsJsonTable<PaymentRecord>;
  private readonly _reversals: FsJsonTable<StoredReversal>;
  private readonly _customers: FsJsonTable<StoredCustomer>;
  private readonly _providerStatus: FsJsonTable<StoredProviderStatus>;
  private _chain: Promise<unknown> = Promise.resolve();

  /**
   * @param folder - The folder of the records. Absent = the platform's data folder.
   * @param _clock - The time in milliseconds. A test sets it to let records grow old.
   */
  constructor(
    folder: string = path.join(platformDataDir(), 'payments'),
    private readonly _clock: () => number = Date.now,
  ) {
    this._orders = new FsJsonTable(path.join(folder, 'orders'));
    this._subscriptions = new FsJsonTable(path.join(folder, 'subscriptions'));
    this._payments = new FsJsonTable(path.join(folder, 'payments'));
    this._reversals = new FsJsonTable(path.join(folder, 'reversals'));
    this._customers = new FsJsonTable(path.join(folder, 'customers'));
    this._providerStatus = new FsJsonTable(path.join(folder, 'provider-status'));
  }

  async createOrder(order: NewOrder): Promise<PaymentOrder> {
    return this._serialize(async () => {
      const saved: PaymentOrder = { ...order, ...this._newRecord(), status: 'pending', providerCheckoutId: null };

      await this._orders.put(saved);

      return saved;
    });
  }

  async getOrder(orderId: string): Promise<PaymentOrder | null> {
    return isUuid(orderId) ? this._orders.get(orderId) : null;
  }

  async updateOrder(orderId: string, change: OrderChange): Promise<void> {
    await this._serialize(() => this._update<PaymentOrder>(this._orders, orderId, change));
  }

  async listOpenOrders(userId: string): Promise<PaymentOrder[]> {
    const orders = await this._orders.all();

    return orders
      .filter((order) => order.userId === userId && OPEN_ORDER_STATUSES.includes(order.status))
      .sort(byNewest);
  }

  async findScheduledDowngrade(userId: string): Promise<PaymentOrder | null> {
    const orders = await this._orders.all();
    const scheduled = orders.filter(
      (order) => order.userId === userId && order.kind === 'downgrade' && order.status === 'scheduled',
    );

    return scheduled.sort(byNewest)[0] ?? null;
  }

  async getCurrentSubscription(userId: string): Promise<SubscriptionRecord | null> {
    return (await this.listSubscriptions(userId)).find((subscription) => subscription.isCurrent) ?? null;
  }

  async getSubscription(
    provider: PaymentProviderId,
    providerSubscriptionId: string,
  ): Promise<SubscriptionRecord | null> {
    const subscriptions = await this._subscriptions.all();

    return (
      subscriptions.find(
        (subscription) =>
          subscription.provider === provider && subscription.providerSubscriptionId === providerSubscriptionId,
      ) ?? null
    );
  }

  async listSubscriptions(userId: string): Promise<SubscriptionRecord[]> {
    const subscriptions = await this._subscriptions.all();

    return subscriptions.filter((subscription) => subscription.userId === userId).sort(byNewest);
  }

  async saveSubscription(fields: SubscriptionFields): Promise<SubscriptionRecord> {
    return this._serialize(async () => {
      const known = await this.getSubscription(fields.provider, fields.providerSubscriptionId);
      const record = known ?? { ...this._newRecord(), isCurrent: false, stopRequestedAt: null };
      const status = known?.status === 'canceled' ? known.status : fields.status;
      const saved: SubscriptionRecord = { ...record, ...fields, status, updatedAt: this._now() };

      await this._subscriptions.put(saved);

      return saved;
    });
  }

  async updateSubscription(id: string, change: SubscriptionUpdate): Promise<void> {
    await this._serialize(async () => {
      const known = await this._subscriptions.get(id);
      const allowed: SubscriptionUpdate = known?.status === 'canceled' ? { ...change, status: known.status } : change;

      await this._update<SubscriptionRecord>(this._subscriptions, id, allowed);
    });
  }

  async makeCurrent(subscriptionId: string): Promise<void> {
    await this._serialize(async () => {
      const current = await this._subscriptions.get(subscriptionId);

      if (!current) {
        throw new Error(`Subscription not found: ${subscriptionId}`);
      }

      const now = this._now();
      const others = (await this.listSubscriptions(current.userId)).filter(({ id }) => id !== subscriptionId);

      for (const other of others) {
        await this._subscriptions.put({
          ...other,
          isCurrent: false,
          pendingPlanId: null,
          stopRequestedAt: other.status === 'canceled' ? null : (other.stopRequestedAt ?? now),
          updatedAt: now,
        });
      }

      await this._subscriptions.put({ ...current, isCurrent: true, stopRequestedAt: null, updatedAt: now });
    });
  }

  async listSubscriptionsToStop(limit: number): Promise<SubscriptionRecord[]> {
    const subscriptions = await this._subscriptions.all();

    return subscriptions
      .filter((subscription) => subscription.stopRequestedAt !== null)
      .sort((first, second) => first.stopRequestedAt!.localeCompare(second.stopRequestedAt!))
      .slice(0, limit);
  }

  async listStaleSubscriptions(
    endedBefore: string,
    checkedBefore: string,
    limit: number,
  ): Promise<SubscriptionRecord[]> {
    const subscriptions = await this._subscriptions.all();

    return subscriptions
      .filter(
        ({ status, currentPeriodEnd, checkedAt }) =>
          status !== 'canceled' &&
          currentPeriodEnd !== null &&
          Date.parse(currentPeriodEnd) < Date.parse(endedBefore) &&
          Date.parse(checkedAt) < Date.parse(checkedBefore),
      )
      .sort((first, second) => Date.parse(first.checkedAt) - Date.parse(second.checkedAt))
      .slice(0, limit);
  }

  async savePayment(payment: NewPayment): Promise<PaymentRecord> {
    return this._serialize(async () => {
      const known = (await this._payments.all()).find(({ paymentRef }) => paymentRef === payment.paymentRef);

      if (known) {
        return known;
      }

      const saved: PaymentRecord = { ...payment, ...this._newRecord(), refundedCents: 0, isCountryChecked: false };

      await this._payments.put(saved);

      return saved;
    });
  }

  async updatePayment(id: string, change: PaymentUpdate): Promise<PaymentRecord> {
    return this._serialize(() => this._update<PaymentRecord>(this._payments, id, change));
  }

  async getPayment(id: string): Promise<PaymentRecord | null> {
    return isUuid(id) ? this._payments.get(id) : null;
  }

  async findPaymentByProviderId(provider: PaymentProviderId, providerPaymentId: string): Promise<PaymentRecord | null> {
    const payments = (await this._payments.all()).filter(
      (payment) => payment.provider === provider && payment.providerPaymentId === providerPaymentId,
    );

    return payments.sort(byOldest)[0] ?? null;
  }

  async listPayments(userId: string, limit: number): Promise<PaymentRecord[]> {
    const payments = await this._payments.all();

    return payments
      .filter((payment) => payment.userId === userId)
      .sort(byNewest)
      .slice(0, limit);
  }

  async listPaymentsToCheck(limit: number): Promise<PaymentRecord[]> {
    const stuckSince = this._clock() - STUCK_PAYMENT_MS;
    const payments = await this._payments.all();

    return payments
      .filter(({ status, createdAt, billingCountry, isCountryChecked }) => {
        if (status === 'received') {
          return Date.parse(createdAt) < stuckSince;
        }

        return status === 'needs_review' || (status === 'credited' && billingCountry === null && !isCountryChecked);
      })
      .sort(byOldest)
      .slice(0, limit);
  }

  async saveReversal(reversal: PaymentReversal): Promise<void> {
    await this._serialize(async () => {
      const fileId = Buffer.from(reversal.id).toString('hex');
      const known = (await this._reversals.get(fileId))?.reversal;

      if (!known) {
        await this._reversals.put({ id: fileId, reversal });
        return;
      }

      if (isLargerReversal(reversal.amountCents, known.amountCents)) {
        await this._reversals.put({ id: fileId, reversal: { ...known, amountCents: reversal.amountCents } });
      }
    });
  }

  async listReversals(provider: PaymentProviderId, providerPaymentId: string): Promise<PaymentReversal[]> {
    return (await this._allReversals()).filter(
      (reversal) => reversal.provider === provider && reversal.providerPaymentId === providerPaymentId,
    );
  }

  async listUnmatchedReversals(limit: number): Promise<PaymentReversal[]> {
    const waitingSince = this._clock() - UNMATCHED_REVERSAL_MS;
    const payments = await this._payments.all();
    const isUnmatched = (reversal: PaymentReversal) =>
      !payments.some(
        (payment) => payment.provider === reversal.provider && payment.providerPaymentId === reversal.providerPaymentId,
      );

    return (await this._allReversals())
      .filter((reversal) => Date.parse(reversal.createdAt) < waitingSince && isUnmatched(reversal))
      .slice(0, limit);
  }

  async getStripeCustomerId(userId: string): Promise<string | null> {
    return (await this._customers.get(userId))?.stripeCustomerId ?? null;
  }

  async setStripeCustomerId(userId: string, customerId: string): Promise<void> {
    await this._serialize(() => this._customers.put({ id: userId, stripeCustomerId: customerId }));
  }

  async recordMessage(provider: PaymentProviderId, receivedAt: string): Promise<void> {
    await this._serialize(() => this._providerStatus.put({ id: provider, lastMessageAt: receivedAt }));
  }

  async lastMessageTimes(): Promise<Partial<Record<PaymentProviderId, string>>> {
    const statuses = await this._providerStatus.all();

    return Object.fromEntries(statuses.map(({ id, lastMessageAt }) => [id, lastMessageAt]));
  }

  /** Run a change after every change before it, so two at once never work on the same old record. */
  private _serialize<T>(change: () => Promise<T>): Promise<T> {
    const run = this._chain.then(change, change);
    this._chain = run.catch(() => undefined);

    return run;
  }

  private _now(): string {
    return new Date(this._clock()).toISOString();
  }

  private _newRecord(): { id: string; createdAt: string; updatedAt: string } {
    const now = this._now();

    return { id: randomUUID(), createdAt: now, updatedAt: now };
  }

  private async _update<T extends { id: string; updatedAt: string }>(
    table: FsJsonTable<T>,
    id: string,
    change: Partial<T>,
  ): Promise<T> {
    const known = await table.get(id);

    if (!known) {
      throw new Error(`Payment record not found: ${id}`);
    }

    const saved: T = { ...known, ...change, updatedAt: this._now() };

    await table.put(saved);

    return saved;
  }

  private async _allReversals(): Promise<PaymentReversal[]> {
    return (await this._reversals.all()).map(({ reversal }) => reversal).sort(byOldest);
  }
}

let _paymentsStore: PaymentsStore | undefined;

/** The server's payment records: Supabase when it is configured, otherwise files. */
export function getPaymentsStore(context?: unknown): PaymentsStore {
  if (!_paymentsStore) {
    _paymentsStore = isSupabaseConfigured(context) ? new SupabasePaymentsStore(context) : new FsPaymentsStore();
  }

  return _paymentsStore;
}

/** Test seam. */
export function setPaymentsStore(store: PaymentsStore | undefined): void {
  _paymentsStore = store;
}
