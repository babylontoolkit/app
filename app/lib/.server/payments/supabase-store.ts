/**
 * The payment records in Postgres (SPEC §4.6, migration 0037).
 *
 * Every call runs as the service role: the tables have no policy, so a browser can neither read nor write
 * them. What must not depend on timing is kept by the database: the unique `payment_ref` saves a payment
 * once, and `make_subscription_current` is the only writer of which plan counts.
 *
 * Every failed call throws. Nothing here answers "none" when the truth is "we could not look".
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '~/lib/.server/supabase/client';
import { isUuid } from '~/lib/.server/uuid';
import type {
  NewOrder,
  NewPayment,
  OrderChange,
  PaymentsStore,
  PaymentUpdate,
  SubscriptionFields,
  SubscriptionUpdate,
} from './store';
import type {
  OrderStatus,
  PaymentOrder,
  PaymentProviderId,
  PaymentRecord,
  PaymentReversal,
  SubscriptionRecord,
} from './types';

/** Orders that can still be paid. */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = ['pending', 'processing'];

/** A payment we received but did not credit for this long did not finish. */
export const STUCK_PAYMENT_MS = 15 * 60 * 1000;

/** How long a refund may wait for its payment before staff should know. */
export const UNMATCHED_REVERSAL_MS = 60 * 60 * 1000;

/** What Postgres answers when a row breaks a unique key. */
const UNIQUE_VIOLATION = '23505';

/** Reversals looked up at once, so the list of payment ids fits in one request address. */
const REVERSAL_PAGE_SIZE = 100;

type Row = Record<string, unknown>;

/** Every field of a record and the column that holds it. */
type Columns<RecordType> = Readonly<Record<keyof RecordType & string, string>>;

/** The part of a `supabase-js` answer this store reads. */
interface Answer {
  data: unknown;
  error: { code?: string; message: string } | null;
}

const ORDER_COLUMNS: Columns<PaymentOrder> = {
  id: 'id',
  userId: 'user_id',
  kind: 'kind',
  provider: 'provider',
  itemId: 'item_id',
  credits: 'credits',
  priceCents: 'price_cents',
  status: 'status',
  providerCheckoutId: 'provider_checkout_id',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

const SUBSCRIPTION_COLUMNS: Columns<SubscriptionRecord> = {
  id: 'id',
  userId: 'user_id',
  provider: 'provider',
  providerSubscriptionId: 'provider_subscription_id',
  providerCustomerId: 'provider_customer_id',
  planId: 'plan_id',
  priceCents: 'price_cents',
  creditsPerMonth: 'credits_per_month',
  pendingPlanId: 'pending_plan_id',
  status: 'status',
  isCurrent: 'is_current',
  currentPeriodEnd: 'current_period_end',
  cancelAtPeriodEnd: 'cancel_at_period_end',
  billingCountry: 'billing_country',
  stopRequestedAt: 'stop_requested_at',
  checkedAt: 'checked_at',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

const PAYMENT_COLUMNS: Columns<PaymentRecord> = {
  id: 'id',
  userId: 'user_id',
  provider: 'provider',
  paymentRef: 'payment_ref',
  providerPaymentId: 'provider_payment_id',
  orderId: 'order_id',
  providerSubscriptionId: 'provider_subscription_id',
  kind: 'kind',
  itemId: 'item_id',
  credits: 'credits',
  paidCents: 'paid_cents',
  currency: 'currency',
  billingCountry: 'billing_country',
  isTest: 'is_test',
  status: 'status',
  reviewReason: 'review_reason',
  receiptUrl: 'receipt_url',
  refundedCents: 'refunded_cents',
  isCountryChecked: 'is_country_checked',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

const REVERSAL_COLUMNS: Columns<PaymentReversal> = {
  id: 'id',
  provider: 'provider',
  providerPaymentId: 'provider_payment_id',
  amountCents: 'amount_cents',
  cause: 'cause',
  createdAt: 'created_at',
};

/** Fields that hold a time. They are handed out in one format, the one `Date.toISOString` writes. */
const TIME_FIELDS: ReadonlySet<string> = new Set([
  'createdAt',
  'updatedAt',
  'checkedAt',
  'stopRequestedAt',
  'currentPeriodEnd',
]);

const toIsoTime = (time: string): string => new Date(time).toISOString();

/** The columns for the fields that are given. A field left out is left to the database. */
function toRow<RecordType>(columns: Columns<RecordType>, fields: Partial<RecordType>): Row {
  const row: Row = {};

  for (const [field, value] of Object.entries(fields)) {
    if (value !== undefined) {
      row[columns[field as keyof RecordType & string]] = value;
    }
  }

  return row;
}

function fromRow<RecordType>(columns: Columns<RecordType>, row: Row): RecordType {
  const record: Row = {};

  for (const [field, column] of Object.entries<string>(columns)) {
    const value = row[column] ?? null;

    record[field] = TIME_FIELDS.has(field) && value !== null ? toIsoTime(value as string) : value;
  }

  return record as RecordType;
}

/** @throws Error when the database refused the call. `action` says what could not be done. */
function assertNoError({ error }: Answer, action: string): void {
  if (error) {
    throw new Error(`Payment records: could not ${action}: ${error.message}`);
  }
}

function readRows<RecordType>(answer: Answer, columns: Columns<RecordType>, action: string): RecordType[] {
  assertNoError(answer, action);

  return ((answer.data ?? []) as Row[]).map((row) => fromRow(columns, row));
}

function readRow<RecordType>(answer: Answer, columns: Columns<RecordType>, action: string): RecordType | null {
  assertNoError(answer, action);

  return answer.data ? fromRow(columns, answer.data as Row) : null;
}

const timeAgo = (milliseconds: number): string => new Date(Date.now() - milliseconds).toISOString();
const now = (): string => new Date().toISOString();

export class SupabasePaymentsStore implements PaymentsStore {
  constructor(private readonly _context?: unknown) {}

  async createOrder(order: NewOrder): Promise<PaymentOrder> {
    const db = await this._db();
    const answer = await db
      .from('payment_orders')
      .insert(toRow<PaymentOrder>(ORDER_COLUMNS, order))
      .select('*')
      .single();

    return readRow(answer, ORDER_COLUMNS, 'save an order')!;
  }

  async getOrder(orderId: string): Promise<PaymentOrder | null> {
    if (!isUuid(orderId)) {
      return null;
    }

    const db = await this._db();
    const answer = await db.from('payment_orders').select('*').eq('id', orderId).maybeSingle();

    return readRow(answer, ORDER_COLUMNS, 'read an order');
  }

  async updateOrder(orderId: string, change: OrderChange): Promise<void> {
    await this._update<PaymentOrder>('payment_orders', ORDER_COLUMNS, orderId, change);
  }

  async listOpenOrders(userId: string): Promise<PaymentOrder[]> {
    const db = await this._db();
    const answer = await db
      .from('payment_orders')
      .select('*')
      .eq('user_id', userId)
      .in('status', [...OPEN_ORDER_STATUSES])
      .order('created_at', { ascending: false });

    return readRows(answer, ORDER_COLUMNS, 'list the open orders');
  }

  async findScheduledDowngrade(userId: string): Promise<PaymentOrder | null> {
    const db = await this._db();
    const answer = await db
      .from('payment_orders')
      .select('*')
      .eq('user_id', userId)
      .eq('kind', 'downgrade')
      .eq('status', 'scheduled')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    return readRow(answer, ORDER_COLUMNS, 'read the scheduled downgrade');
  }

  async getCurrentSubscription(userId: string): Promise<SubscriptionRecord | null> {
    const db = await this._db();
    const answer = await db
      .from('payment_subscriptions')
      .select('*')
      .eq('user_id', userId)
      .eq('is_current', true)
      .maybeSingle();

    return readRow(answer, SUBSCRIPTION_COLUMNS, 'read the current plan');
  }

  async getSubscription(
    provider: PaymentProviderId,
    providerSubscriptionId: string,
  ): Promise<SubscriptionRecord | null> {
    const db = await this._db();
    const answer = await db
      .from('payment_subscriptions')
      .select('*')
      .eq('provider', provider)
      .eq('provider_subscription_id', providerSubscriptionId)
      .maybeSingle();

    return readRow(answer, SUBSCRIPTION_COLUMNS, 'read a plan');
  }

  async listSubscriptions(userId: string): Promise<SubscriptionRecord[]> {
    const db = await this._db();
    const answer = await db
      .from('payment_subscriptions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    return readRows(answer, SUBSCRIPTION_COLUMNS, "list a user's plans");
  }

  /** Only the given columns are replaced, so `is_current` and the stop mark of a known record stay. */
  async saveSubscription(fields: SubscriptionFields): Promise<SubscriptionRecord> {
    const db = await this._db();
    const row = toRow<SubscriptionRecord>(SUBSCRIPTION_COLUMNS, fields);
    const inserted = await db.from('payment_subscriptions').insert(row).select('*').single();

    if (inserted.error?.code !== UNIQUE_VIOLATION) {
      return readRow(inserted, SUBSCRIPTION_COLUMNS, 'save a plan')!;
    }

    // Plan records are never deleted, so the one that was in the way is still there.
    const known = await this.getSubscription(fields.provider, fields.providerSubscriptionId);

    return this._changeSubscription(known!.id, fields);
  }

  async updateSubscription(id: string, change: SubscriptionUpdate): Promise<void> {
    await this._changeSubscription(id, change);
  }

  async makeCurrent(subscriptionId: string): Promise<void> {
    const db = await this._db();
    const answer = await db.rpc('make_subscription_current', { p_subscription_id: subscriptionId });

    assertNoError(answer, 'make a plan the current one');
  }

  async listSubscriptionsToStop(limit: number): Promise<SubscriptionRecord[]> {
    const db = await this._db();
    const answer = await db
      .from('payment_subscriptions')
      .select('*')
      .not('stop_requested_at', 'is', null)
      .order('stop_requested_at', { ascending: true })
      .limit(limit);

    return readRows(answer, SUBSCRIPTION_COLUMNS, 'list the plans to stop');
  }

  async listStaleSubscriptions(
    endedBefore: string,
    checkedBefore: string,
    limit: number,
  ): Promise<SubscriptionRecord[]> {
    const db = await this._db();
    const answer = await db
      .from('payment_subscriptions')
      .select('*')
      .not('status', 'eq', 'canceled')
      .lt('current_period_end', endedBefore)
      .lt('checked_at', checkedBefore)
      .order('checked_at', { ascending: true })
      .limit(limit);

    return readRows(answer, SUBSCRIPTION_COLUMNS, 'list the plans to check again');
  }

  async savePayment(payment: NewPayment): Promise<PaymentRecord> {
    const db = await this._db();
    const inserted = await db
      .from('payments')
      .insert(toRow<PaymentRecord>(PAYMENT_COLUMNS, payment))
      .select('*')
      .single();

    if (inserted.error?.code !== UNIQUE_VIOLATION) {
      return readRow(inserted, PAYMENT_COLUMNS, 'save a payment')!;
    }

    const known = await db.from('payments').select('*').eq('payment_ref', payment.paymentRef).single();

    return readRow(known, PAYMENT_COLUMNS, 'read a saved payment')!;
  }

  async updatePayment(id: string, change: PaymentUpdate): Promise<PaymentRecord> {
    return this._update<PaymentRecord>('payments', PAYMENT_COLUMNS, id, change);
  }

  async getPayment(id: string): Promise<PaymentRecord | null> {
    if (!isUuid(id)) {
      return null;
    }

    const db = await this._db();
    const answer = await db.from('payments').select('*').eq('id', id).maybeSingle();

    return readRow(answer, PAYMENT_COLUMNS, 'read a payment');
  }

  async findPaymentByProviderId(provider: PaymentProviderId, providerPaymentId: string): Promise<PaymentRecord | null> {
    const db = await this._db();
    const answer = await db
      .from('payments')
      .select('*')
      .eq('provider', provider)
      .eq('provider_payment_id', providerPaymentId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    return readRow(answer, PAYMENT_COLUMNS, 'find a payment');
  }

  async listPayments(userId: string, limit: number): Promise<PaymentRecord[]> {
    const db = await this._db();
    const answer = await db
      .from('payments')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);

    return readRows(answer, PAYMENT_COLUMNS, "list a user's payments");
  }

  /** One question per reason, because a payment needs attention for one of three unrelated reasons. */
  async listPaymentsToCheck(limit: number): Promise<PaymentRecord[]> {
    const db = await this._db();
    const oldest = { ascending: true };
    const answers = await Promise.all([
      db.from('payments').select('*').eq('status', 'needs_review').order('created_at', oldest).limit(limit),
      db
        .from('payments')
        .select('*')
        .eq('status', 'received')
        .lt('created_at', timeAgo(STUCK_PAYMENT_MS))
        .order('created_at', oldest)
        .limit(limit),
      db
        .from('payments')
        .select('*')
        .eq('status', 'credited')
        .is('billing_country', null)
        .eq('is_country_checked', false)
        .order('created_at', oldest)
        .limit(limit),
    ]);

    return answers
      .flatMap((answer) => readRows(answer, PAYMENT_COLUMNS, 'list the payments to check'))
      .sort((first, second) => first.createdAt.localeCompare(second.createdAt))
      .slice(0, limit);
  }

  /** The amount is compared inside the update, so of two repeats at once the larger one always stays. */
  async saveReversal(reversal: PaymentReversal): Promise<void> {
    const db = await this._db();
    const inserted = await db.from('payment_reversals').insert(toRow(REVERSAL_COLUMNS, reversal));

    if (inserted.error?.code !== UNIQUE_VIOLATION) {
      assertNoError(inserted, 'save a refund');
      return;
    }

    const update = db.from('payment_reversals').update({ amount_cents: reversal.amountCents }).eq('id', reversal.id);
    const isAllOfIt = reversal.amountCents === null;

    assertNoError(await (isAllOfIt ? update : update.lt('amount_cents', reversal.amountCents)), 'update a refund');
  }

  async listReversals(provider: PaymentProviderId, providerPaymentId: string): Promise<PaymentReversal[]> {
    const db = await this._db();
    const answer = await db
      .from('payment_reversals')
      .select('*')
      .eq('provider', provider)
      .eq('provider_payment_id', providerPaymentId)
      .order('created_at', { ascending: true });

    return readRows(answer, REVERSAL_COLUMNS, 'list the refunds of a payment');
  }

  async listUnmatchedReversals(limit: number): Promise<PaymentReversal[]> {
    const db = await this._db();
    const waitingSince = timeAgo(UNMATCHED_REVERSAL_MS);
    const unmatched: PaymentReversal[] = [];

    for (let offset = 0; unmatched.length < limit; offset += REVERSAL_PAGE_SIZE) {
      const answer = await db
        .from('payment_reversals')
        .select('*')
        .lt('created_at', waitingSince)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + REVERSAL_PAGE_SIZE - 1);
      const reversals = readRows(answer, REVERSAL_COLUMNS, 'list the refunds');

      unmatched.push(...(await this._withoutPayment(db, reversals)));

      if (reversals.length < REVERSAL_PAGE_SIZE) {
        break;
      }
    }

    return unmatched.slice(0, limit);
  }

  async getStripeCustomerId(userId: string): Promise<string | null> {
    const db = await this._db();
    const answer: Answer = await db.from('profiles').select('stripe_customer_id').eq('id', userId).maybeSingle();

    assertNoError(answer, 'read the Stripe customer');

    return (answer.data as { stripe_customer_id: string | null } | null)?.stripe_customer_id ?? null;
  }

  async setStripeCustomerId(userId: string, customerId: string): Promise<void> {
    const db = await this._db();
    const answer = await db.from('profiles').update({ stripe_customer_id: customerId }).eq('id', userId);

    assertNoError(answer, 'save the Stripe customer');
  }

  async recordMessage(provider: PaymentProviderId, receivedAt: string): Promise<void> {
    const db = await this._db();
    const answer = await db
      .from('payment_provider_status')
      .upsert({ provider, last_message_at: receivedAt }, { onConflict: 'provider' });

    assertNoError(answer, 'save the time of a payment message');
  }

  async lastMessageTimes(): Promise<Partial<Record<PaymentProviderId, string>>> {
    const db = await this._db();
    const answer: Answer = await db.from('payment_provider_status').select('provider, last_message_at');

    assertNoError(answer, 'read the times of the payment messages');

    const rows = (answer.data ?? []) as Array<{ provider: PaymentProviderId; last_message_at: string }>;

    return Object.fromEntries(rows.map((row) => [row.provider, toIsoTime(row.last_message_at)]));
  }

  private async _db(): Promise<SupabaseClient> {
    return createAdminClient(this._context);
  }

  /**
   * Change one plan record and keep `canceled` final. The status is compared inside the update, so a message that
   * cancels the plan at the same moment always wins.
   */
  private async _changeSubscription(id: string, change: Partial<SubscriptionRecord>): Promise<SubscriptionRecord> {
    const { status, ...otherFields } = change;

    if (status !== undefined && status !== 'canceled') {
      const db = await this._db();
      const answer = await db
        .from('payment_subscriptions')
        .update({ ...toRow(SUBSCRIPTION_COLUMNS, change), updated_at: now() })
        .eq('id', id)
        .not('status', 'eq', 'canceled')
        .select('*')
        .maybeSingle();
      const changed = readRow(answer, SUBSCRIPTION_COLUMNS, 'update a plan');

      // Without an answer the plan is cancelled for good, so everything but its status is saved.
      return changed ?? this._changeSubscription(id, otherFields);
    }

    return this._update<SubscriptionRecord>('payment_subscriptions', SUBSCRIPTION_COLUMNS, id, change);
  }

  /** @throws Error when there is no record with this id: a change that reaches nothing must not pass as done. */
  private async _update<RecordType>(
    table: string,
    columns: Columns<RecordType>,
    id: string,
    change: Partial<RecordType>,
  ): Promise<RecordType> {
    const db = await this._db();
    const answer = await db
      .from(table)
      .update({ ...toRow(columns, change), updated_at: now() })
      .eq('id', id)
      .select('*')
      .single();

    return readRow(answer, columns, `update ${table}`)!;
  }

  /** The reversals whose payment has no record of ours. */
  private async _withoutPayment(db: SupabaseClient, reversals: PaymentReversal[]): Promise<PaymentReversal[]> {
    if (reversals.length === 0) {
      return [];
    }

    const answer: Answer = await db
      .from('payments')
      .select('provider, provider_payment_id')
      .in(
        'provider_payment_id',
        reversals.map((reversal) => reversal.providerPaymentId),
      );

    assertNoError(answer, 'match the refunds with their payments');

    const payments = (answer.data ?? []) as Array<{ provider: string; provider_payment_id: string }>;

    return reversals.filter(
      (reversal) =>
        !payments.some(
          (payment) =>
            payment.provider === reversal.provider && payment.provider_payment_id === reversal.providerPaymentId,
        ),
    );
  }
}
