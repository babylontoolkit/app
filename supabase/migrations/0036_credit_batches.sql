-- 0036 — credits are held in batches with a date (SPEC §4.6, accounts-and-payments T3).
--
-- A balance was one number, so nothing could say when a credit was bought or when it ends. Now every
-- addition of credits makes a batch with its own expiry date, a spend takes from the batch that ends first,
-- and a refund goes back to the batch it came from. The ledger stays the append-only history; the batches
-- say which of those credits are left.
--
-- `append_ledger_entry` keeps both under the per-user lock it already had, so two changes at once cannot use
-- the same credits. It expires what is due before it writes, and `spendable_balance` leaves out credits whose
-- date has passed, so an expired credit is never spent or shown, also before the clean-up has run.
--
-- The ages live in `credit_age_settings`, which the server writes from its own settings. The rule in
-- `credit_lifetime_days` is the same as `creditLifetimeDays` in `credit-age.ts`.
--
-- Credits that exist before this migration were promised without an end, so each user's balance becomes one
-- `opening` batch that never expires.
--
-- The three new parameters of `append_ledger_entry` have defaults, so a server from before this migration
-- still reads and writes the ledger.
alter table public.credit_ledger drop constraint if exists credit_ledger_reason_check;
alter table public.credit_ledger add constraint credit_ledger_reason_check
  check (reason in ('grant', 'purchase', 'generation', 'media', 'search', 'project_create', 'refund', 'promo',
                    'adjustment', 'expiry', 'payment_reversal'));

-- One row: the ages the server runs with. The server writes it before its first use of the ledger.
create table public.credit_age_settings (
  id             boolean primary key default true check (id),
  plan_days      integer not null check (plan_days >= 0),
  pack_days      integer not null check (pack_days >= 0),
  country_limits jsonb not null,
  updated_at     timestamptz not null default now()
);
insert into public.credit_age_settings (plan_days, pack_days, country_limits)
values (90, 365, '{"CA": 0, "TW": 0, "JP": 180}');

create table public.credit_batches (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null,
  source              text not null
    check (source in ('plan', 'pack', 'grant', 'staff', 'refund', 'late_refund', 'opening')),
  payment_ref         text unique,

  -- For credits returned after their batch had expired: the batch they came from.
  origin_batch_id     uuid references public.credit_batches (id) on delete cascade,
  billing_country     text check (billing_country ~ '^[A-Z]{2}$'),
  amount              integer not null check (amount > 0),
  remaining           integer not null check (remaining >= 0),
  expired             integer not null default 0 check (expired >= 0),
  taken_back          integer not null default 0 check (taken_back >= 0),
  created_at          timestamptz not null default now(),
  expires_at          timestamptz,
  warned_at           timestamptz,
  notice_dismissed_at timestamptz
);
create index credit_batches_user_idx on public.credit_batches (user_id, expires_at);
create index credit_batches_expiry_idx on public.credit_batches (expires_at) where remaining > 0;

-- Which batches a charge used, so a refund can go back to them.
create table public.credit_batch_uses (
  id            bigint generated always as identity primary key,
  user_id       uuid not null,
  ledger_id     uuid not null,
  generation_id text,
  batch_id      uuid not null references public.credit_batches (id) on delete cascade,
  amount        integer not null check (amount > 0),
  returned      integer not null default 0 check (returned between 0 and amount)
);
create index credit_batch_uses_ledger_idx on public.credit_batch_uses (ledger_id);
create index credit_batch_uses_generation_idx on public.credit_batch_uses (user_id, generation_id);

create table public.outgoing_emails (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  kind       text not null check (kind in ('credit_expiry')),
  batch_ids  uuid[] not null,
  status     text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'skipped', 'failed', 'unknown')),
  attempts   integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at    timestamptz
);
create index outgoing_emails_status_idx on public.outgoing_emails (status, created_at);

-- Days a batch lasts, or null for never. The same rule as creditLifetimeDays in credit-age.ts.
create function public.credit_lifetime_days(p_source text, p_country text) returns integer
language plpgsql stable security definer set search_path = public as $$
declare
  v_settings public.credit_age_settings;
  v_base     integer;
  v_limit    integer;
begin
  select * into strict v_settings from public.credit_age_settings;

  if p_source = 'opening' then return null; end if;

  v_base := case when p_source = 'pack' then v_settings.pack_days else v_settings.plan_days end;

  if p_source = 'late_refund' then
    return case when v_base = 0 then null else 7 end;
  end if;

  if p_source not in ('plan', 'pack') then
    return nullif(v_base, 0);
  end if;

  if p_country is null then return null; end if;

  v_limit := (v_settings.country_limits ->> p_country)::integer;

  if v_limit is null then return nullif(v_base, 0); end if;
  if v_limit = 0 then return null; end if;
  if v_base = 0 then return v_limit; end if;

  return least(v_base, v_limit);
end;
$$;

create function public.credit_expiry(p_source text, p_country text, p_created_at timestamptz) returns timestamptz
language sql stable security definer set search_path = public as $$
  select p_created_at + make_interval(days => public.credit_lifetime_days(p_source, p_country));
$$;

-- Every caller below takes this lock first; taking it twice in one transaction is free.
create function public.expire_credit_batches(p_user_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_batch   public.credit_batches;
  v_balance integer;
  v_total   integer := 0;
begin
  -- Shared: appends do not wait for each other, only for a change of the age settings.
  perform pg_advisory_xact_lock_shared(hashtextextended('credit-age-settings', 0));
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  for v_batch in
    select * from public.credit_batches
    where user_id = p_user_id and remaining > 0 and expires_at <= now()
    order by expires_at, created_at, id
    for update
  loop
    select balance_after into v_balance from public.credit_ledger
    where user_id = p_user_id order by seq desc limit 1;

    insert into public.credit_ledger (user_id, delta, reason, balance_after, note, created_at)
    values (p_user_id, -v_batch.remaining, 'expiry', v_balance - v_batch.remaining,
            'credit_batch:' || v_batch.id, v_batch.expires_at);

    update public.credit_batches set expired = expired + remaining, remaining = 0 where id = v_batch.id;

    -- Returned credits that expire count for the purchase they came from, so a refund never takes them again.
    update public.credit_batches set expired = expired + v_batch.remaining where id = v_batch.origin_batch_id;
    v_total := v_total + v_batch.remaining;
  end loop;

  return v_total;
end;
$$;

-- Take p_amount out of the batches, the soonest to expire first. What no batch covers is debt.
create function public.spend_credit_batches(
  p_user_id uuid, p_ledger_id uuid, p_generation_id text, p_amount integer
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_batch public.credit_batches;
  v_left  integer := p_amount;
  v_take  integer;
begin
  for v_batch in
    select * from public.credit_batches
    where user_id = p_user_id and remaining > 0
    order by expires_at asc nulls last, created_at, id
    for update
  loop
    exit when v_left = 0;
    v_take := least(v_batch.remaining, v_left);
    update public.credit_batches set remaining = remaining - v_take where id = v_batch.id;
    insert into public.credit_batch_uses (user_id, ledger_id, generation_id, batch_id, amount)
    values (p_user_id, p_ledger_id, p_generation_id, v_batch.id, v_take);
    v_left := v_left - v_take;
  end loop;
end;
$$;

create function public.add_credit_batch(
  p_user_id uuid, p_source text, p_payment_ref text, p_country text, p_amount integer, p_remaining integer,
  p_origin_batch_id uuid default null
) returns void
language sql security definer set search_path = public as $$
  insert into public.credit_batches
    (user_id, source, payment_ref, billing_country, amount, remaining, expires_at, origin_batch_id)
  values
    (p_user_id, p_source, p_payment_ref, p_country, p_amount, p_remaining,
     public.credit_expiry(p_source, p_country, now()), p_origin_batch_id);
$$;

-- Give p_amount spendable credits back to the batches the charge used.
create function public.return_credit_batches(
  p_user_id uuid, p_generation_id text, p_refund_of uuid, p_amount integer
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_use  record;
  v_left integer := p_amount;
  v_take integer;
begin
  for v_use in
    select u.id, u.batch_id, u.amount - u.returned as open_amount, b.expires_at, b.billing_country,
           coalesce(b.origin_batch_id, b.id) as origin_batch_id
    from public.credit_batch_uses u
    join public.credit_batches b on b.id = u.batch_id
    where u.user_id = p_user_id and u.amount > u.returned
      and case when p_refund_of is not null then u.ledger_id = p_refund_of
               else u.generation_id = p_generation_id end
    order by b.expires_at desc nulls first, u.id desc
    for update of u
  loop
    exit when v_left = 0;
    v_take := least(v_use.open_amount, v_left);
    update public.credit_batch_uses set returned = returned + v_take where id = v_use.id;

    if v_use.expires_at is null or v_use.expires_at > now() then
      update public.credit_batches set remaining = remaining + v_take where id = v_use.batch_id;
    else
      perform public.add_credit_batch(
        p_user_id, 'late_refund', null, v_use.billing_country, v_take, v_take, v_use.origin_batch_id);
    end if;

    v_left := v_left - v_take;
  end loop;

  if v_left > 0 then
    perform public.add_credit_batch(p_user_id, 'refund', null, null, v_left, v_left);
  end if;
end;
$$;

drop function public.append_ledger_entry(uuid, integer, text, text, text, text, text, boolean);

create function public.append_ledger_entry(
  p_user_id          uuid,
  p_delta            integer,
  p_reason           text,
  p_generation_id    text default null,
  p_payment_provider text default null,
  p_payment_ref      text default null,
  p_note             text default null,
  p_allow_negative   boolean default false,
  p_batch_source     text default null,
  p_billing_country  text default null,
  p_refund_of        uuid default null
) returns public.credit_ledger
language plpgsql security definer set search_path = public as $$
declare
  v_previous  integer;
  v_balance   integer;
  v_spendable integer;
  v_row       public.credit_ledger;
begin
  perform public.expire_credit_batches(p_user_id);

  select balance_after into v_previous from public.credit_ledger
  where user_id = p_user_id order by seq desc limit 1;

  v_previous := coalesce(v_previous, 0);
  v_balance  := v_previous + p_delta;

  -- Only a rise can cross zero from below, so a refund into debt is always allowed.
  if v_balance < 0 and p_delta < 0 and not p_allow_negative then
    raise exception 'Insufficient credits: balance would become %', v_balance using errcode = 'check_violation';
  end if;

  insert into public.credit_ledger
    (user_id, delta, reason, generation_id, payment_provider, payment_ref, balance_after, note)
  values
    (p_user_id, p_delta, p_reason, p_generation_id, p_payment_provider, p_payment_ref, v_balance, p_note)
  returning * into v_row;

  if p_delta < 0 then
    perform public.spend_credit_batches(p_user_id, v_row.id, p_generation_id, -p_delta);
  elsif p_delta > 0 then
    -- A debt is paid first; only the rest can be spent.
    v_spendable := greatest(0, p_delta - greatest(0, -v_previous));

    if p_reason = 'refund' then
      perform public.return_credit_batches(p_user_id, p_generation_id, p_refund_of, v_spendable);
    else
      perform public.add_credit_batch(
        p_user_id,
        coalesce(p_batch_source,
                 case p_reason when 'purchase' then 'pack' when 'adjustment' then 'staff' else 'grant' end),
        p_payment_ref, p_billing_country, p_delta, v_spendable);
    end if;
  end if;

  return v_row;
end;
$$;

-- Take back a refunded payment. p_target is the total to have taken back by now, so a repeat takes nothing.
create function public.take_back_payment_credits(p_user_id uuid, p_payment_ref text, p_target integer)
returns setof public.credit_ledger
language plpgsql security definer set search_path = public as $$
declare
  v_batch    public.credit_batches;
  v_previous integer;
  v_take     integer;
  v_own      integer;
  v_row      public.credit_ledger;
begin
  perform public.expire_credit_batches(p_user_id);

  select * into v_batch from public.credit_batches
  where user_id = p_user_id and payment_ref = p_payment_ref for update;

  if not found then return; end if;

  v_take := least(p_target - v_batch.taken_back, v_batch.amount - v_batch.expired - v_batch.taken_back);

  if v_take <= 0 then return; end if;

  select balance_after into v_previous from public.credit_ledger
  where user_id = p_user_id order by seq desc limit 1;

  insert into public.credit_ledger (user_id, delta, reason, payment_ref, balance_after, note)
  values (p_user_id, -v_take, 'payment_reversal', p_payment_ref || '#taken-back-' || (v_batch.taken_back + v_take),
          v_previous - v_take, 'credit_batch:' || v_batch.id)
  returning * into v_row;

  -- The purchase's own credits go first, then the user's other credits. The rest is debt.
  v_own := least(v_batch.remaining, v_take);
  update public.credit_batches
  set remaining = remaining - v_own, taken_back = taken_back + v_take where id = v_batch.id;

  if v_take > v_own then
    perform public.spend_credit_batches(p_user_id, v_row.id, null, v_take - v_own);
  end if;

  return next v_row;
end;
$$;

-- What the user can really spend: the latest row without credits whose date has passed.
create function public.spendable_balance(p_user_id uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select balance_after from public.credit_ledger
                   where user_id = p_user_id order by seq desc limit 1), 0)
       - coalesce((select sum(remaining) from public.credit_batches
                   where user_id = p_user_id and expires_at <= now()), 0)::integer;
$$;

-- Save the server's ages. Credits people hold get the new rule only when it is better for them (D16).
create function public.sync_credit_age_settings(p_plan_days integer, p_pack_days integer, p_country_limits jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.credit_age_settings
             where plan_days = p_plan_days and pack_days = p_pack_days and country_limits = p_country_limits) then
    return;
  end if;

  -- Waits for every append that is running and holds back new ones, so no batch is added with the old ages.
  perform pg_advisory_xact_lock(hashtextextended('credit-age-settings', 0));

  update public.credit_age_settings
  set plan_days = p_plan_days, pack_days = p_pack_days, country_limits = p_country_limits, updated_at = now()
  where id;

  -- A batch with a new date can be warned about again, unless its warning still waits: that email uses the new date.
  update public.credit_batches batch
  set expires_at = changed.new_expires_at,
      notice_dismissed_at = null,
      warned_at = case
        when exists (select 1 from public.outgoing_emails email
                     where email.status = 'pending' and batch.id = any (email.batch_ids)) then batch.warned_at
      end
  from (
    select id, case
             when public.credit_expiry(source, billing_country, created_at) is null then null
             else greatest(expires_at, public.credit_expiry(source, billing_country, created_at))
           end as new_expires_at
    from public.credit_batches where expires_at > now()
  ) changed
  where batch.id = changed.id and changed.new_expires_at is distinct from batch.expires_at;
end;
$$;

-- Batches with credits that can still be spent, the soonest to expire first.
create function public.list_credit_batches(p_user_id uuid) returns setof public.credit_batches
language sql stable security definer set search_path = public as $$
  select * from public.credit_batches
  where user_id = p_user_id and remaining > 0 and (expires_at is null or expires_at > now())
  order by expires_at asc nulls last, created_at, id;
$$;

create function public.users_with_due_credits(p_limit integer) returns setof uuid
language sql stable security definer set search_path = public as $$
  select user_id from public.credit_batches
  where remaining > 0 and expires_at <= now()
  group by user_id order by min(expires_at) limit p_limit;
$$;

create function public.users_to_warn(p_warning_days integer, p_limit integer) returns setof uuid
language sql stable security definer set search_path = public as $$
  select user_id from public.credit_batches
  where remaining > 0 and warned_at is null and expires_at > now()
    and expires_at <= now() + make_interval(days => p_warning_days)
    and expires_at - created_at >= make_interval(days => p_warning_days)
  group by user_id order by min(expires_at) limit p_limit;
$$;

-- Mark the credits and queue the email in one step. Credits within 7 days of the first share the email.
create function public.claim_expiry_warning(p_user_id uuid, p_warning_days integer)
returns public.outgoing_emails
language plpgsql security definer set search_path = public as $$
declare
  v_first timestamptz;
  v_ids   uuid[];
  v_email public.outgoing_emails;
begin
  perform public.expire_credit_batches(p_user_id);

  select min(expires_at) into v_first from public.credit_batches
  where user_id = p_user_id and remaining > 0 and warned_at is null
    and expires_at <= now() + make_interval(days => p_warning_days)
    and expires_at - created_at >= make_interval(days => p_warning_days);

  if v_first is null then return null; end if;

  with warned as (
    update public.credit_batches set warned_at = now()
    where user_id = p_user_id and remaining > 0 and warned_at is null
      and expires_at <= v_first + interval '7 days'
      and expires_at - created_at >= make_interval(days => p_warning_days)
    returning id
  )
  select array_agg(id) into v_ids from warned;

  insert into public.outgoing_emails (user_id, kind, batch_ids)
  values (p_user_id, 'credit_expiry', v_ids) returning * into v_email;

  return v_email;
end;
$$;

-- Everything bought or granted before batches existed was promised without an end (D21).
insert into public.credit_batches (user_id, source, amount, remaining, expires_at)
select latest.user_id, 'opening', latest.balance_after, latest.balance_after, null
from (select distinct on (user_id) user_id, balance_after from public.credit_ledger order by user_id, seq desc) latest
where latest.balance_after > 0;

alter table public.credit_age_settings enable row level security;
alter table public.credit_batches enable row level security;
alter table public.credit_batch_uses enable row level security;
alter table public.outgoing_emails enable row level security;

revoke all on public.credit_age_settings, public.credit_batches, public.credit_batch_uses, public.outgoing_emails
  from public, anon, authenticated;
grant select, insert, update, delete
  on public.credit_age_settings, public.credit_batches, public.credit_batch_uses, public.outgoing_emails to service_role;

revoke all on function
  public.credit_lifetime_days(text, text),
  public.credit_expiry(text, text, timestamptz),
  public.expire_credit_batches(uuid),
  public.spend_credit_batches(uuid, uuid, text, integer),
  public.add_credit_batch(uuid, text, text, text, integer, integer, uuid),
  public.return_credit_batches(uuid, text, uuid, integer),
  public.append_ledger_entry(uuid, integer, text, text, text, text, text, boolean, text, text, uuid),
  public.take_back_payment_credits(uuid, text, integer),
  public.spendable_balance(uuid),
  public.sync_credit_age_settings(integer, integer, jsonb),
  public.list_credit_batches(uuid),
  public.users_with_due_credits(integer),
  public.users_to_warn(integer, integer),
  public.claim_expiry_warning(uuid, integer)
from public, anon, authenticated;

grant execute on function
  public.credit_lifetime_days(text, text),
  public.credit_expiry(text, text, timestamptz),
  public.expire_credit_batches(uuid),
  public.spend_credit_batches(uuid, uuid, text, integer),
  public.add_credit_batch(uuid, text, text, text, integer, integer, uuid),
  public.return_credit_batches(uuid, text, uuid, integer),
  public.append_ledger_entry(uuid, integer, text, text, text, text, text, boolean, text, text, uuid),
  public.take_back_payment_credits(uuid, text, integer),
  public.spendable_balance(uuid),
  public.sync_credit_age_settings(integer, integer, jsonb),
  public.list_credit_batches(uuid),
  public.users_with_due_credits(integer),
  public.users_to_warn(integer, integer),
  public.claim_expiry_warning(uuid, integer)
to service_role;
