-- 0037 — our own orders, subscriptions and payments (SPEC §4.6, accounts-and-payments T5).
--
-- Until now Stripe was the only place that knew who has a plan, and the credits of a purchase came from the
-- payment message. With two payment companies we keep our own records: what a user set out to buy
-- (`payment_orders`), the plans they have or had (`payment_subscriptions`), what was paid (`payments`) and
-- what was given back (`payment_reversals`). The credits always come from our record, never from a message.
--
-- The database holds the two rules that must not depend on timing: a payment is saved once
-- (`payments.payment_ref`), and a user has at most one plan that counts (`payment_subscriptions_one_current`).
-- Only `make_subscription_current` changes which plan that is.
--
-- There is no policy, so only the server (service role) reads or writes these tables. There is no foreign key
-- to `auth.users`: payment records stay when an account is deleted, like the ledger since 0017.
create table public.payment_orders (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null,
  kind                 text not null check (kind in ('plan', 'upgrade', 'downgrade', 'pack')),
  provider             text not null check (provider in ('stripe', 'xsolla')),
  item_id              text not null,
  credits              integer not null check (credits > 0),
  price_cents          integer not null check (price_cents > 0),
  status               text not null default 'pending'
    check (status in ('pending', 'processing', 'paid', 'scheduled', 'failed', 'expired')),
  provider_checkout_id text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create table public.payment_subscriptions (
  id                       uuid primary key default gen_random_uuid(),
  user_id                  uuid not null,
  provider                 text not null check (provider in ('stripe', 'xsolla')),
  provider_subscription_id text not null,
  provider_customer_id     text,
  plan_id                  text not null,
  price_cents              integer not null check (price_cents > 0),
  credits_per_month        integer not null check (credits_per_month > 0),
  pending_plan_id          text,
  status                   text not null
    check (status in ('active', 'trialing', 'past_due', 'scheduled', 'paused', 'unpaid', 'incomplete', 'canceled')),
  is_current               boolean not null default false,
  current_period_end       timestamptz,
  cancel_at_period_end     boolean not null default false,
  billing_country          text,
  stop_requested_at        timestamptz,
  checked_at               timestamptz not null default now(),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create table public.payments (
  id                       uuid primary key default gen_random_uuid(),
  user_id                  uuid,
  provider                 text not null check (provider in ('stripe', 'xsolla')),
  payment_ref              text not null,
  provider_payment_id      text,
  order_id                 uuid,
  provider_subscription_id text,
  kind                     text not null
    check (kind in ('plan', 'upgrade', 'downgrade', 'pack', 'renewal', 'unknown')),
  item_id                  text,
  credits                  integer not null default 0 check (credits >= 0),
  paid_cents               integer not null,
  currency                 text not null,
  billing_country          text,
  is_test                  boolean not null,
  status                   text not null check (status in ('received', 'credited', 'needs_review', 'dismissed')),
  review_reason            text
    check (review_reason in ('unknown_order', 'amount_mismatch', 'item_mismatch', 'mode_mismatch', 'account_missing')),
  receipt_url              text,
  refunded_cents           integer not null default 0,
  is_country_checked       boolean not null default false,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create table public.payment_reversals (
  id                  text primary key,
  provider            text not null check (provider in ('stripe', 'xsolla')),
  provider_payment_id text not null,
  amount_cents        integer,
  cause               text not null check (cause in ('refund', 'dispute')),
  created_at          timestamptz not null default now()
);

-- When each company last sent a message we accepted.
create table public.payment_provider_status (
  provider        text primary key check (provider in ('stripe', 'xsolla')),
  last_message_at timestamptz not null
);

create unique index payment_subscriptions_one_current on public.payment_subscriptions (user_id) where is_current;
alter table public.payment_subscriptions
  add constraint payment_subscriptions_provider_key unique (provider, provider_subscription_id);
alter table public.payments add constraint payments_ref_key unique (payment_ref);
create index payments_provider_payment_idx on public.payments (provider, provider_payment_id);
create index payments_user_idx on public.payments (user_id, created_at desc);
create index payment_reversals_payment_idx on public.payment_reversals (provider, provider_payment_id);
create index payment_orders_user_idx on public.payment_orders (user_id, created_at desc);

create function public.make_subscription_current(p_subscription_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_user_id uuid;
begin
  select user_id into strict v_user_id from public.payment_subscriptions where id = p_subscription_id;
  perform pg_advisory_xact_lock(hashtextextended('subscription:' || v_user_id::text, 0));

  update public.payment_subscriptions
  set is_current = false, pending_plan_id = null, updated_at = now(),
      stop_requested_at = case when status = 'canceled' then null else coalesce(stop_requested_at, now()) end
  where user_id = v_user_id and id <> p_subscription_id;

  update public.payment_subscriptions
  set is_current = true, stop_requested_at = null, updated_at = now() where id = p_subscription_id;
end;
$$;

alter table public.payment_orders enable row level security;
alter table public.payment_subscriptions enable row level security;
alter table public.payments enable row level security;
alter table public.payment_reversals enable row level security;
alter table public.payment_provider_status enable row level security;

revoke all on public.payment_orders, public.payment_subscriptions, public.payments, public.payment_reversals,
  public.payment_provider_status from public, anon, authenticated;
grant select, insert, update, delete on public.payment_orders, public.payment_subscriptions, public.payments,
  public.payment_reversals, public.payment_provider_status to service_role;
revoke all on function public.make_subscription_current(uuid) from public, anon, authenticated;
grant execute on function public.make_subscription_current(uuid) to service_role;
