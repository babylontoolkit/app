-- codewrx Game Backend kit — 050: the shop — products, Xsolla checkouts, orders and what players own (D17, D20,
-- D21, D48, D58, D62).
--
-- Each game sells its own products (`codewrx_private.products`): one-time items, bundles, virtual currency and
-- currency packs, and subscriptions. A bundle or pack lists what it holds in `product_contents`. A purchase starts
-- with `begin_checkout` (the function route `POST /shop/checkout`), which records who buys what; Xsolla's signed
-- messages (`POST /xsolla/<game_id>`) then land here through the `apply_*` functions, each in one transaction:
--
-- - **What a paid order grants comes from `product_contents`**, never from the message's item list: every line of
--   the message names one of the game's products (`xsolla_sku`, else `product_id`) and a quantity, and grants what
--   that product holds (or the product itself, `quantity` of it, when it holds nothing) times the line's quantity.
-- - **One grant per `(provider, order_id)`**: a second delivery of a paid order is a duplicate and changes nothing.
--   Orders are never deleted. Every payment message takes one lock, so concurrent deliveries run one at a time.
-- - **A refund or a cancel revokes** what the order granted (`revoked_at`); a refund of an order never seen stores a
--   `refunded` order, so a later paid message grants nothing. A partial refund is recorded and the items are kept.
-- - **Test orders** (`order.mode = 'sandbox'`) carry `is_test`; once a game's `live_payments` is on, a test order is
--   recorded but grants nothing, and earlier test grants stop counting as owned.
-- - **A paid order that cannot be matched** (no checkout, an unknown product) is kept in `unmatched_orders` with its
--   reason, for the developer to grant by hand.
--
-- Players read `codewrx.list_products` (no sign-in) and `codewrx.my_ownership`, and see their grants arrive through
-- Realtime on `codewrx.entitlements` (they can read only their own rows and write none). Xsolla messages do not
-- need the backend online (D58): a payment is always recorded.
--
-- The game's Xsolla keys live in Vault as `codewrx:<game_id>:xsolla_<key>`, written by `save_xsolla_keys` and read
-- only by the function (`xsolla_keys`); no player call can reach them.
--
-- 🔴 Safe to run again, and again: `create … if not exists`, `create or replace`, guarded policy and publication
-- changes. Nothing here resets an order, a grant or a product.

-- ── Tables ─────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists codewrx_private.products (
  game_id text not null references codewrx_private.games,
  product_id text not null check (product_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  kind text not null check (kind in ('item', 'bundle', 'currency', 'currency_pack', 'subscription')),
  name text not null,
  description text not null default '',
  picture_url text,
  quantity int not null default 1 check (quantity >= 1),
  period text check (period is null or period in ('1 month', '3 months', '1 year')),
  prices jsonb not null default '[]'::jsonb,
  is_for_sale boolean not null default true,
  xsolla_sku text,
  xsolla_plan_id text,
  sync_state text not null default 'in_step' check (sync_state in ('in_step', 'out_of_step')),
  sync_reason text,
  ever_sold boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (game_id, product_id)
);

create table if not exists codewrx_private.product_contents (
  game_id text not null,
  product_id text not null,
  content_product_id text not null,
  quantity int not null check (quantity >= 1),
  primary key (game_id, product_id, content_product_id),
  foreign key (game_id, product_id) references codewrx_private.products on delete cascade,
  foreign key (game_id, content_product_id) references codewrx_private.products (game_id, product_id) on delete cascade
);

-- Payment records: no foreign key to `games` or `products`, so nothing ever deletes them by cascade (D62).
create table if not exists codewrx_private.orders (
  provider text not null check (provider in ('xsolla', 'manual', 'import')),
  order_id text not null,
  game_id text not null,
  user_id uuid references auth.users on delete set null,
  discord_id text,
  status text not null check (status in ('paid', 'refunded', 'canceled', 'partially_refunded')),
  is_test boolean not null default false,
  amount numeric,
  currency text,
  transaction_id text,
  checkout_id text,
  history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (provider, order_id)
);

create index if not exists orders_by_transaction on codewrx_private.orders (provider, transaction_id)
  where transaction_id is not null;
create index if not exists orders_by_checkout on codewrx_private.orders (checkout_id) where checkout_id is not null;
create index if not exists orders_by_player on codewrx_private.orders (game_id, user_id);

create table if not exists codewrx_private.order_lines (
  provider text not null,
  order_id text not null,
  line int not null,
  product_id text not null,
  quantity int not null check (quantity >= 1),
  primary key (provider, order_id, line),
  foreign key (provider, order_id) references codewrx_private.orders on delete cascade
);

create table if not exists codewrx_private.checkouts (
  checkout_id text primary key,
  game_id text not null references codewrx_private.games,
  user_id uuid not null references auth.users on delete cascade,
  product_id text not null,
  quantity int not null check (quantity >= 1),
  is_test boolean not null,
  created_at timestamptz not null default now()
);

create table if not exists codewrx_private.subscriptions (
  provider text not null check (provider in ('xsolla', 'manual', 'import')),
  subscription_id text not null,
  game_id text not null,
  user_id uuid references auth.users on delete set null,
  discord_id text,
  product_id text not null,
  status text not null check (status in ('active', 'canceled', 'ended')),
  active_until timestamptz,
  is_test boolean not null default false,
  history jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (provider, subscription_id)
);

create table if not exists codewrx_private.unmatched_orders (
  id bigint generated always as identity primary key,
  game_id text not null references codewrx_private.games,
  received_at timestamptz not null default now(),
  reason text not null,
  message jsonb not null,
  resolved_at timestamptz,
  resolved_by text
);

create table if not exists codewrx_private.payment_status (
  game_id text primary key references codewrx_private.games,
  last_message_at timestamptz,
  last_message_type text,
  last_failure_at timestamptz,
  last_failure text
);

-- What each player owns. In `codewrx` so Realtime can tell the Discord Game Client about a new grant; players read only
-- their own rows and write none. `source_ref` names where a grant came from: `order:<provider>:<order_id>:<line>`,
-- `subscription:<provider>:<id>`, `manual:<uuid>` or `import:<ref>`.
create table if not exists codewrx.entitlements (
  game_id text not null,
  user_id uuid references auth.users on delete set null,
  product_id text not null,
  quantity int not null check (quantity >= 1),
  source_ref text not null,
  is_test boolean not null default false,
  active_until timestamptz,
  revoked_at timestamptz,
  granted_at timestamptz not null default now(),
  primary key (game_id, source_ref, product_id)
);

create index if not exists entitlements_by_owner on codewrx.entitlements (game_id, user_id);

alter table codewrx_private.products enable row level security;
alter table codewrx_private.product_contents enable row level security;
alter table codewrx_private.orders enable row level security;
alter table codewrx_private.order_lines enable row level security;
alter table codewrx_private.checkouts enable row level security;
alter table codewrx_private.subscriptions enable row level security;
alter table codewrx_private.unmatched_orders enable row level security;
alter table codewrx_private.payment_status enable row level security;
alter table codewrx.entitlements enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies
                  where schemaname = 'codewrx' and tablename = 'entitlements' and policyname = 'entitlements_owner_reads') then
    create policy entitlements_owner_reads on codewrx.entitlements
      for select to authenticated using (user_id = auth.uid());
  end if;

  -- Realtime sends players their new grants; a database without the publication simply has no live updates.
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'codewrx' and tablename = 'entitlements') then
    alter publication supabase_realtime add table codewrx.entitlements;
  end if;
end;
$$;

-- ── Xsolla keys (Vault) and payment status ─────────────────────────────────────────────────────────────

-- The Vault name of one of a game's Xsolla keys: `codewrx:<game_id>:xsolla_<key>`.
create or replace function codewrx_private.xsolla_secret_name(game_id text, key text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select 'codewrx:' || xsolla_secret_name.game_id || ':xsolla_' || xsolla_secret_name.key;
$$;

-- Stores the keys given in `keys` (`projectId`, `merchantId`, `apiKey`, `companyApiKey`, `webhookSecret`; a key
-- left out or empty is kept as it was) in Vault, and clears the last payment failure (new keys, a fresh start).
-- Answers `{ stored: [<Vault names>] }` — never a value.
create or replace function codewrx_private.save_xsolla_keys(game_id text, keys jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  key_names constant text[] := array['project_id', 'merchant_id', 'api_key', 'company_api_key', 'webhook_secret'];
  field_names constant text[] := array['projectId', 'merchantId', 'apiKey', 'companyApiKey', 'webhookSecret'];
  maximum_key_length constant int := 512;
  key_value text;
  secret_name text;
  existing_secret_id uuid;
  stored_names text[] := array[]::text[];
begin
  perform codewrx_private.require_game(save_xsolla_keys.game_id);

  if keys is null or jsonb_typeof(keys) <> 'object' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  for i in 1 .. array_length(key_names, 1) loop
    key_value := nullif(trim(coalesce(keys ->> field_names[i], '')), '');

    if key_value is null then
      continue;
    end if;

    if length(key_value) > maximum_key_length
       or (key_names[i] in ('project_id', 'merchant_id') and key_value !~ '^[0-9]{1,20}$') then
      raise exception using message = 'invalid_request', errcode = 'P0001';
    end if;

    secret_name := codewrx_private.xsolla_secret_name(save_xsolla_keys.game_id, key_names[i]);
    select secret.id into existing_secret_id from vault.secrets as secret where secret.name = secret_name;

    if existing_secret_id is null then
      perform vault.create_secret(key_value, secret_name);
    else
      perform vault.update_secret(existing_secret_id, key_value);
    end if;

    stored_names := stored_names || secret_name;
  end loop;

  update codewrx_private.payment_status as status
     set last_failure = null, last_failure_at = null
   where status.game_id = save_xsolla_keys.game_id;

  return jsonb_build_object('stored', to_jsonb(stored_names));
end;
$$;

-- A game's Xsolla keys, for the function only: `{ projectId, merchantId, apiKey, companyApiKey, webhookSecret }`,
-- each `null` when not stored.
create or replace function codewrx_private.xsolla_keys(game_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'projectId', (select secret.decrypted_secret from vault.decrypted_secrets as secret
                   where secret.name = codewrx_private.xsolla_secret_name(xsolla_keys.game_id, 'project_id')),
    'merchantId', (select secret.decrypted_secret from vault.decrypted_secrets as secret
                    where secret.name = codewrx_private.xsolla_secret_name(xsolla_keys.game_id, 'merchant_id')),
    'apiKey', (select secret.decrypted_secret from vault.decrypted_secrets as secret
                where secret.name = codewrx_private.xsolla_secret_name(xsolla_keys.game_id, 'api_key')),
    'companyApiKey', (select secret.decrypted_secret from vault.decrypted_secrets as secret
                       where secret.name = codewrx_private.xsolla_secret_name(xsolla_keys.game_id, 'company_api_key')),
    'webhookSecret', (select secret.decrypted_secret from vault.decrypted_secrets as secret
                       where secret.name = codewrx_private.xsolla_secret_name(xsolla_keys.game_id, 'webhook_secret'))
  );
$$;

-- Records what the payment address last saw, for the Shop status: a verified message of `message_type`, and/or a
-- `failure` (`signature`: a message signed with another secret; `xsolla_key_refused`: Xsolla refused the API key).
-- A verified message clears a `signature` failure. An unknown game records nothing.
create or replace function codewrx_private.record_payment_event(game_id text, message_type text, failure text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from codewrx_private.games as game where game.game_id = record_payment_event.game_id) then
    return;
  end if;

  insert into codewrx_private.payment_status (game_id) values (record_payment_event.game_id)
  on conflict on constraint payment_status_pkey do nothing;

  update codewrx_private.payment_status as status
     set last_message_at = case when record_payment_event.message_type is null then status.last_message_at else now() end,
         last_message_type = coalesce(left(record_payment_event.message_type, 64), status.last_message_type),
         last_failure = case
           when record_payment_event.failure is not null then left(record_payment_event.failure, 64)
           when record_payment_event.message_type is not null and status.last_failure = 'signature' then null
           else status.last_failure end,
         last_failure_at = case
           when record_payment_event.failure is not null then now()
           when record_payment_event.message_type is not null and status.last_failure = 'signature' then null
           else status.last_failure_at end
   where status.game_id = record_payment_event.game_id;
end;
$$;

-- ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────

-- The product a line of an Xsolla message names: its `xsolla_sku`, else its own id.
create or replace function codewrx_private.product_for_sku(game_id text, sku text)
returns codewrx_private.products
language sql
stable
security definer
set search_path = ''
as $$
  select product.*
    from codewrx_private.products as product
   where product.game_id = product_for_sku.game_id
     and coalesce(product.xsolla_sku, product.product_id) = product_for_sku.sku
   order by (product.xsolla_sku is not null) desc
   limit 1;
$$;

-- One entry of an order's or a subscription's `history`.
create or replace function codewrx_private.history_entry(message_type text, details jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_array(
    jsonb_build_object('type', history_entry.message_type, 'at', now()) || coalesce(history_entry.details, '{}'::jsonb)
  );
$$;

-- The Xsolla order a message names: by order id, else transaction id, else checkout id (in that order).
create or replace function codewrx_private.find_xsolla_order(order_id text, transaction_id text, checkout_id text)
returns codewrx_private.orders
language sql
stable
security definer
set search_path = ''
as $$
  select found.*
    from codewrx_private.orders as found
   where found.provider = 'xsolla'
     and (found.order_id = find_xsolla_order.order_id
          or found.transaction_id = find_xsolla_order.transaction_id
          or found.checkout_id = find_xsolla_order.checkout_id)
   order by (found.order_id = find_xsolla_order.order_id) is true desc,
            (found.transaction_id = find_xsolla_order.transaction_id) is true desc,
            found.created_at
   limit 1;
$$;

-- Serialises every payment message of this backend, so concurrent deliveries of one order grant once.
create or replace function codewrx_private.lock_payments()
returns void
language sql
security definer
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtext('codewrx:payments'));
$$;

-- ── Purchases (service; `POST /shop/checkout` and `POST /xsolla/<game_id>`) ────────────────────────────

-- Records that a player is about to buy a product, so the paid message can name its buyer. Answers
-- `{ checkoutId, productId, kind, xsollaSku, xsollaPlanId, quantity, isTest }`; `isTest` is `true` until the game's
-- real payments are on. Refusals: `not_found` (no game), `product_unknown`, `not_for_sale`, `invalid_request`
-- (quantity outside 1–100, or more than 1 of a subscription), `sign_in_required` (no player row).
create or replace function codewrx_private.begin_checkout(game_id text, user_id uuid, product_id text, quantity int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  most_units constant int := 100;
  units int := coalesce(begin_checkout.quantity, 1);
  game codewrx_private.games;
  product codewrx_private.products;
  new_checkout_id text := gen_random_uuid()::text;
begin
  select * into game from codewrx_private.games as known where known.game_id = begin_checkout.game_id;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  select * into product
    from codewrx_private.products as sold
   where sold.game_id = begin_checkout.game_id and sold.product_id = begin_checkout.product_id;

  if not found then
    raise exception using message = 'product_unknown', errcode = 'P0001';
  end if;

  if not product.is_for_sale then
    raise exception using message = 'not_for_sale', errcode = 'P0001';
  end if;

  if units not between 1 and most_units or (product.kind = 'subscription' and units <> 1) then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  if not exists (select 1 from codewrx_private.players as player where player.user_id = begin_checkout.user_id) then
    raise exception using message = 'sign_in_required', errcode = 'P0001';
  end if;

  insert into codewrx_private.checkouts (checkout_id, game_id, user_id, product_id, quantity, is_test)
  values (new_checkout_id, begin_checkout.game_id, begin_checkout.user_id, product.product_id, units, not game.live_payments);

  return jsonb_build_object(
    'checkoutId', new_checkout_id,
    'productId', product.product_id,
    'kind', product.kind,
    'xsollaSku', coalesce(product.xsolla_sku, product.product_id),
    'xsollaPlanId', coalesce(product.xsolla_plan_id, product.product_id),
    'quantity', units,
    'isTest', not game.live_payments
  );
end;
$$;

-- Keeps a payment message that could not be matched, with its reason, for the developer to grant by hand. The same
-- message with the same reason is kept once while unresolved (Xsolla sends a refused message again). Answers
-- `{ outcome: 'unmatched', reason }`.
create or replace function codewrx_private.record_unmatched(game_id text, reason text, message jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from codewrx_private.unmatched_orders as kept
                  where kept.game_id = record_unmatched.game_id and kept.reason = record_unmatched.reason
                    and kept.message = coalesce(record_unmatched.message, '{}'::jsonb) and kept.resolved_at is null) then
    insert into codewrx_private.unmatched_orders (game_id, reason, message)
    values (record_unmatched.game_id, record_unmatched.reason, coalesce(record_unmatched.message, '{}'::jsonb));
  end if;

  return jsonb_build_object('outcome', 'unmatched', 'reason', record_unmatched.reason);
end;
$$;

-- Grants what one order line bought: the product's contents (or the product itself, `quantity` of it) times the
-- line's quantity. A subscription line grants nothing here: subscription messages do.
create or replace function codewrx_private.grant_order_line(
  game_id text, user_id uuid, product_id text, line_quantity int, source_ref text, is_test boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into codewrx.entitlements (game_id, user_id, product_id, quantity, source_ref, is_test)
  select grant_order_line.game_id, grant_order_line.user_id, granted.product_id,
         granted.quantity * grant_order_line.line_quantity, grant_order_line.source_ref, grant_order_line.is_test
    from (
      select content.content_product_id as product_id, content.quantity
        from codewrx_private.product_contents as content
       where content.game_id = grant_order_line.game_id and content.product_id = grant_order_line.product_id
      union all
      select product.product_id, product.quantity
        from codewrx_private.products as product
       where product.game_id = grant_order_line.game_id and product.product_id = grant_order_line.product_id
         and product.kind <> 'subscription'
         and not exists (select 1 from codewrx_private.product_contents as content
                          where content.game_id = product.game_id and content.product_id = product.product_id)
    ) as granted
  on conflict on constraint entitlements_pkey do nothing;
end;
$$;

-- `order_paid`: records the order and grants what it bought, once. `order` is the message as the function read it:
-- `{ orderId, transactionId, checkoutId, mode, amount, currency, items: [{ sku, quantity }], message }`. Answers
-- `{ outcome }`: `granted`, `duplicate` (already recorded), `refunded` (a refund came first: nothing granted),
-- `test_not_granted` (a test order once real payments are on: recorded, nothing granted) or `unmatched` with its
-- `reason` (`no_order_id`, `no_checkout`, `unknown_product`; kept in `unmatched_orders`).
create or replace function codewrx_private.apply_paid_order(game_id text, "order" jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  paid jsonb := coalesce(apply_paid_order."order", '{}'::jsonb);
  order_key text := coalesce(nullif(paid ->> 'orderId', ''), nullif(paid ->> 'transactionId', ''));
  transaction_ref text := nullif(paid ->> 'transactionId', '');
  checkout_ref text := nullif(paid ->> 'checkoutId', '');
  is_test_order boolean := coalesce(paid ->> 'mode', '') = 'sandbox';
  kept_message jsonb := coalesce(paid -> 'message', paid);
  game codewrx_private.games;
  checkout codewrx_private.checkouts;
  existing codewrx_private.orders;
  line_product codewrx_private.products;
  lines jsonb := '[]'::jsonb;
  line jsonb;
  line_number int;
  buyer_discord_id text;
begin
  perform codewrx_private.lock_payments();

  select * into game from codewrx_private.games as known where known.game_id = apply_paid_order.game_id;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  if order_key is null then
    return codewrx_private.record_unmatched(apply_paid_order.game_id, 'no_order_id', kept_message);
  end if;

  existing := codewrx_private.find_xsolla_order(order_key, transaction_ref, null);

  if existing.order_id is null and checkout_ref is not null then
    -- A cancel or refund that named only the checkout left its record under the checkout.
    select * into existing
      from codewrx_private.orders as revoked
     where revoked.provider = 'xsolla' and revoked.checkout_id = checkout_ref and revoked.status in ('refunded', 'canceled')
     limit 1;
  end if;

  if existing.order_id is not null then
    if existing.status not in ('refunded', 'canceled') then
      return jsonb_build_object('outcome', 'duplicate');
    end if;

    if existing.order_id <> order_key then
      -- The refund was recorded under another reference; keep this order id refused too.
      insert into codewrx_private.orders (provider, order_id, game_id, user_id, discord_id, status, is_test, amount,
                                          currency, transaction_id, checkout_id, history)
      values ('xsolla', order_key, apply_paid_order.game_id, existing.user_id, existing.discord_id, existing.status,
              is_test_order, (paid ->> 'amount')::numeric, paid ->> 'currency', transaction_ref, checkout_ref,
              codewrx_private.history_entry('order_paid', jsonb_build_object('note', 'refunded before paid')))
      on conflict on constraint orders_pkey do nothing;
    end if;

    return jsonb_build_object('outcome', 'refunded');
  end if;

  select * into checkout
    from codewrx_private.checkouts as started
   where started.checkout_id = checkout_ref and started.game_id = apply_paid_order.game_id;

  if not found then
    return codewrx_private.record_unmatched(apply_paid_order.game_id, 'no_checkout', kept_message);
  end if;

  -- Every line of the message counts; a message without lines bought what the checkout named.
  if jsonb_typeof(paid -> 'items') = 'array' and jsonb_array_length(paid -> 'items') > 0 then
    for line in select item from jsonb_array_elements(paid -> 'items') as item loop
      line_product := codewrx_private.product_for_sku(apply_paid_order.game_id, line ->> 'sku');

      if line_product.product_id is null then
        return codewrx_private.record_unmatched(apply_paid_order.game_id, 'unknown_product', kept_message);
      end if;

      lines := lines || jsonb_build_array(jsonb_build_object(
        'productId', line_product.product_id,
        'quantity', greatest(coalesce((line ->> 'quantity')::int, 1), 1)));
    end loop;
  else
    if not exists (select 1 from codewrx_private.products as product
                    where product.game_id = checkout.game_id and product.product_id = checkout.product_id) then
      return codewrx_private.record_unmatched(apply_paid_order.game_id, 'unknown_product', kept_message);
    end if;

    lines := jsonb_build_array(jsonb_build_object('productId', checkout.product_id, 'quantity', checkout.quantity));
  end if;

  select player.discord_id into buyer_discord_id from codewrx_private.players as player where player.user_id = checkout.user_id;

  insert into codewrx_private.orders (provider, order_id, game_id, user_id, discord_id, status, is_test, amount,
                                      currency, transaction_id, checkout_id, history)
  values ('xsolla', order_key, apply_paid_order.game_id, checkout.user_id, buyer_discord_id, 'paid', is_test_order,
          (paid ->> 'amount')::numeric, paid ->> 'currency', transaction_ref, checkout_ref,
          codewrx_private.history_entry('order_paid', '{}'::jsonb));

  for line_number in 1 .. jsonb_array_length(lines) loop
    line := lines -> (line_number - 1);

    insert into codewrx_private.order_lines (provider, order_id, line, product_id, quantity)
    values ('xsolla', order_key, line_number, line ->> 'productId', (line ->> 'quantity')::int);
  end loop;

  if is_test_order and game.live_payments then
    return jsonb_build_object('outcome', 'test_not_granted');
  end if;

  for line_number in 1 .. jsonb_array_length(lines) loop
    line := lines -> (line_number - 1);
    perform codewrx_private.grant_order_line(
      apply_paid_order.game_id, checkout.user_id, line ->> 'productId', (line ->> 'quantity')::int,
      'order:xsolla:' || order_key || ':' || line_number, is_test_order);
  end loop;

  -- A product that was really sold (and everything it holds) is a payment record from now on.
  if not is_test_order then
    update codewrx_private.products as product
       set ever_sold = true
     where product.game_id = apply_paid_order.game_id
       and (product.product_id in (select bought ->> 'productId' from jsonb_array_elements(lines) as bought)
            or product.product_id in (select content.content_product_id
                                        from codewrx_private.product_contents as content
                                       where content.game_id = apply_paid_order.game_id
                                         and content.product_id in (select bought ->> 'productId'
                                                                      from jsonb_array_elements(lines) as bought)));
  end if;

  return jsonb_build_object('outcome', 'granted');
end;
$$;

-- `refund` and `order_canceled`: revokes what the order granted and marks it `refunded` / `canceled`. `refund` is
-- `{ orderId, transactionId, checkoutId, kind: 'refund' | 'order_canceled' }`. A refund of an order never seen is
-- stored as a `refunded` order (under the first reference it names), so a later paid message grants nothing.
-- Answers `{ outcome }`: `revoked`, `duplicate`, `recorded_before_paid` or `ignored` (it named no order).
create or replace function codewrx_private.apply_refund(game_id text, refund jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  message jsonb := coalesce(apply_refund.refund, '{}'::jsonb);
  order_ref text := nullif(message ->> 'orderId', '');
  transaction_ref text := nullif(message ->> 'transactionId', '');
  checkout_ref text := nullif(message ->> 'checkoutId', '');
  message_type text := case when message ->> 'kind' = 'order_canceled' then 'order_canceled' else 'refund' end;
  new_status text := case when message_type = 'order_canceled' then 'canceled' else 'refunded' end;
  existing codewrx_private.orders;
  checkout codewrx_private.checkouts;
begin
  perform codewrx_private.lock_payments();

  existing := codewrx_private.find_xsolla_order(order_ref, transaction_ref, checkout_ref);

  if existing.order_id is not null then
    if existing.status in ('refunded', 'canceled') then
      return jsonb_build_object('outcome', 'duplicate');
    end if;

    update codewrx_private.orders as revoked
       set status = new_status,
           history = revoked.history || codewrx_private.history_entry(message_type, '{}'::jsonb),
           updated_at = now()
     where revoked.provider = existing.provider and revoked.order_id = existing.order_id;

    update codewrx.entitlements as granted
       set revoked_at = now()
     where starts_with(granted.source_ref, 'order:' || existing.provider || ':' || existing.order_id || ':')
       and granted.revoked_at is null;

    return jsonb_build_object('outcome', 'revoked');
  end if;

  if coalesce(order_ref, transaction_ref, checkout_ref) is null then
    return jsonb_build_object('outcome', 'ignored');
  end if;

  select * into checkout from codewrx_private.checkouts as started where started.checkout_id = checkout_ref;

  insert into codewrx_private.orders (provider, order_id, game_id, user_id, discord_id, status, transaction_id,
                                      checkout_id, history)
  values ('xsolla', coalesce(order_ref, transaction_ref, checkout_ref), apply_refund.game_id, checkout.user_id,
          (select player.discord_id from codewrx_private.players as player where player.user_id = checkout.user_id),
          new_status, transaction_ref, checkout_ref,
          codewrx_private.history_entry(message_type, jsonb_build_object('note', 'before paid')))
  on conflict on constraint orders_pkey do nothing;

  return jsonb_build_object('outcome', 'recorded_before_paid');
end;
$$;

-- `partial_refund`: part of an order's money went back. The order is marked `partially_refunded` with the refund in
-- its history; what it granted is kept. `refund` is `{ orderId, transactionId, checkoutId, amount, currency }`.
-- Answers `{ outcome }`: `recorded`, `duplicate` (the order was already fully refunded) or `unmatched` (no such order).
create or replace function codewrx_private.apply_partial_refund(game_id text, refund jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  message jsonb := coalesce(apply_partial_refund.refund, '{}'::jsonb);
  existing codewrx_private.orders;
begin
  perform codewrx_private.lock_payments();

  existing := codewrx_private.find_xsolla_order(
    nullif(message ->> 'orderId', ''), nullif(message ->> 'transactionId', ''), nullif(message ->> 'checkoutId', ''));

  if existing.order_id is null then
    return codewrx_private.record_unmatched(apply_partial_refund.game_id, 'partial_refund_unknown_order',
                                            coalesce(message -> 'message', message));
  end if;

  if existing.status in ('refunded', 'canceled') then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  update codewrx_private.orders as refunded
     set status = 'partially_refunded',
         history = refunded.history || codewrx_private.history_entry('partial_refund', jsonb_build_object(
           'amount', message -> 'amount', 'currency', message -> 'currency')),
         updated_at = now()
   where refunded.provider = existing.provider and refunded.order_id = existing.order_id;

  return jsonb_build_object('outcome', 'recorded');
end;
$$;

-- `create_subscription`, `update_subscription`, `cancel_subscription`, `non_renewal_subscription`: keeps the
-- player's subscription and its grant current. `subscription` is `{ type, subscriptionId, planId, checkoutId,
-- discordId, activeUntil }` (`activeUntil`: the end date, else the next charge, as ISO 8601). A cancelled
-- subscription counts until `active_until`. Answers `{ outcome: 'applied' }` or `{ outcome: 'unmatched', reason }`
-- (`no_subscription_id`, `unknown_product`, `unknown_player`).
create or replace function codewrx_private.apply_subscription(game_id text, subscription jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  message jsonb := coalesce(apply_subscription.subscription, '{}'::jsonb);
  subscription_ref text := nullif(message ->> 'subscriptionId', '');
  message_type text := coalesce(nullif(message ->> 'type', ''), 'update_subscription');
  new_status text := case when message_type in ('cancel_subscription', 'non_renewal_subscription') then 'canceled'
                          else 'active' end;
  new_active_until timestamptz := nullif(message ->> 'activeUntil', '')::timestamptz;
  kept_message jsonb := coalesce(message -> 'message', message);
  game codewrx_private.games;
  checkout codewrx_private.checkouts;
  existing codewrx_private.subscriptions;
  subscribed_product_id text;
  subscriber_id uuid;
  is_test_subscription boolean;
begin
  perform codewrx_private.lock_payments();

  select * into game from codewrx_private.games as known where known.game_id = apply_subscription.game_id;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  if subscription_ref is null then
    return codewrx_private.record_unmatched(apply_subscription.game_id, 'no_subscription_id', kept_message);
  end if;

  select * into existing
    from codewrx_private.subscriptions as kept
   where kept.provider = 'xsolla' and kept.subscription_id = subscription_ref;

  select * into checkout
    from codewrx_private.checkouts as started
   where started.checkout_id = nullif(message ->> 'checkoutId', '') and started.game_id = apply_subscription.game_id;

  subscribed_product_id := coalesce(
    (select product.product_id from codewrx_private.products as product
      where product.game_id = apply_subscription.game_id and product.product_id = checkout.product_id
        and product.kind = 'subscription'),
    existing.product_id,
    (select product.product_id from codewrx_private.products as product
      where product.game_id = apply_subscription.game_id and product.kind = 'subscription'
        and coalesce(product.xsolla_plan_id, product.product_id) = message ->> 'planId'
      order by (product.xsolla_plan_id is not null) desc
      limit 1));

  if subscribed_product_id is null then
    return codewrx_private.record_unmatched(apply_subscription.game_id, 'unknown_product', kept_message);
  end if;

  subscriber_id := coalesce(checkout.user_id, existing.user_id,
                            codewrx_private.user_id_for_discord(nullif(message ->> 'discordId', '')));

  if subscriber_id is null then
    return codewrx_private.record_unmatched(apply_subscription.game_id, 'unknown_player', kept_message);
  end if;

  is_test_subscription := coalesce(checkout.is_test, existing.is_test, false);

  insert into codewrx_private.subscriptions as kept (provider, subscription_id, game_id, user_id, discord_id,
                                                     product_id, status, active_until, is_test, history)
  values ('xsolla', subscription_ref, apply_subscription.game_id, subscriber_id,
          (select player.discord_id from codewrx_private.players as player where player.user_id = subscriber_id),
          subscribed_product_id, new_status, new_active_until, is_test_subscription,
          codewrx_private.history_entry(message_type, '{}'::jsonb))
  on conflict on constraint subscriptions_pkey do update
    set status = excluded.status,
        active_until = coalesce(excluded.active_until, kept.active_until),
        history = kept.history || excluded.history,
        updated_at = now();

  if is_test_subscription and game.live_payments then
    return jsonb_build_object('outcome', 'applied');
  end if;

  insert into codewrx.entitlements as granted (game_id, user_id, product_id, quantity, source_ref, is_test, active_until)
  values (apply_subscription.game_id, subscriber_id, subscribed_product_id, 1, 'subscription:xsolla:' || subscription_ref,
          is_test_subscription, new_active_until)
  on conflict on constraint entitlements_pkey do update
    set active_until = coalesce(excluded.active_until, granted.active_until),
        revoked_at = null;

  if not is_test_subscription then
    update codewrx_private.products as product
       set ever_sold = true
     where product.game_id = apply_subscription.game_id and product.product_id = subscribed_product_id;
  end if;

  return jsonb_build_object('outcome', 'applied');
end;
$$;

-- ── Player calls (`codewrx`) ───────────────────────────────────────────────────────────────────────────

-- The game's products as the Discord Game Client shows them (`ProductView`), by name. Needs no sign-in, but needs the
-- backend online.
create or replace function codewrx.list_products(game_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform codewrx_private.require_online();
  perform codewrx_private.require_game(list_products.game_id);

  return coalesce(
    (select jsonb_agg(
              jsonb_build_object(
                'productId', product.product_id,
                'name', product.name,
                'description', product.description,
                'pictureUrl', product.picture_url,
                'kind', product.kind,
                'prices', coalesce(
                  (select jsonb_agg(jsonb_build_object('currency', price ->> 'currency', 'amount', price ->> 'amount'))
                     from jsonb_array_elements(case when jsonb_typeof(product.prices) = 'array'
                                                    then product.prices else '[]'::jsonb end) as price),
                  '[]'::jsonb),
                'isForSale', product.is_for_sale)
              order by product.name, product.product_id)
       from codewrx_private.products as product
      where product.game_id = list_products.game_id),
    '[]'::jsonb);
end;
$$;

-- What the caller owns in one game (`Ownership`): `{ items: [{ productId, quantity }], subscriptions: [{ productId,
-- isActive, activeUntil }] }`. Revoked grants never count; test grants stop counting once real payments are on.
create or replace function codewrx.my_ownership(game_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_play(game_id);
  live_payments_on boolean := (select game.live_payments from codewrx_private.games as game
                                where game.game_id = my_ownership.game_id);
begin
  return (
    with owned as (
      select granted.product_id, granted.quantity, granted.active_until, product.kind
        from codewrx.entitlements as granted
        left join codewrx_private.products as product
          on product.game_id = granted.game_id and product.product_id = granted.product_id
       where granted.game_id = my_ownership.game_id
         and granted.user_id = caller_id
         and granted.revoked_at is null
         and not (granted.is_test and live_payments_on)
    )
    select jsonb_build_object(
      'items', coalesce(
        (select jsonb_agg(jsonb_build_object('productId', item.product_id, 'quantity', item.quantity) order by item.product_id)
           from (select owned.product_id, sum(owned.quantity)::int as quantity
                   from owned
                  where owned.kind is distinct from 'subscription'
                    and (owned.active_until is null or owned.active_until > now())
                  group by owned.product_id) as item),
        '[]'::jsonb),
      'subscriptions', coalesce(
        (select jsonb_agg(jsonb_build_object('productId', plan.product_id, 'isActive', plan.is_active,
                                             'activeUntil', plan.active_until) order by plan.product_id)
           from (select owned.product_id,
                        bool_or(owned.active_until is null or owned.active_until > now()) as is_active,
                        case when bool_or(owned.active_until is null) then null else max(owned.active_until) end as active_until
                   from owned
                  where owned.kind = 'subscription'
                  group by owned.product_id) as plan),
        '[]'::jsonb))
  );
end;
$$;

-- ── Panel service functions (replaced with the shop's data) ────────────────────────────────────────────

-- The panel's view of one game, now with the last payment message and failure.
create or replace function codewrx_private.status_report(game_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'kitVersion', (select info.version from codewrx_private.kit_info as info where info.id = 1),
    'gameExists', exists (select 1 from codewrx_private.games as game where game.game_id = status_report.game_id),
    'playMode', (select game.play_mode from codewrx_private.games as game where game.game_id = status_report.game_id),
    'pass', (select jsonb_build_object(
               'state', pass.state,
               'online', pass.valid_until > now(),
               'validUntil', pass.valid_until,
               'noticeEndsAt', pass.notice_ends_at,
               'receivedAt', pass.received_at,
               'lastAttemptAt', pass.last_attempt_at,
               'lastAttemptOk', pass.last_attempt_ok,
               'lastRefusal', pass.last_refusal)
             from codewrx_private.pass as pass where pass.id = 1),
    'counts', jsonb_build_object(
      'players', (select count(*) from codewrx_private.players),
      'playersWithGameData', (select count(*) from codewrx_private.player_game_data as stored
                               where stored.game_id = status_report.game_id)
    ),
    'lastPaymentMessage', (select jsonb_build_object(
                             'at', status.last_message_at,
                             'type', status.last_message_type,
                             'lastFailure', status.last_failure,
                             'lastFailureAt', status.last_failure_at)
                           from codewrx_private.payment_status as status
                          where status.game_id = status_report.game_id)
  );
$$;

-- One page (50, from page 1) of one game's players: everyone with game data, a save, a score, a purchase or a
-- locked Discord Invite Only entry in it, most recently active first. `search` matches the Discord id, username or
-- display name. Answers `{ players: [{ discordId, username, displayName, firstSeen, lastSeen, saves, scores,
-- purchases }], total }`; `purchases` counts the player's real (not test) paid orders in this game.
create or replace function codewrx_private.player_list(game_id text, search text, page int)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  page_size constant int := 50;
  page_number int := greatest(coalesce(player_list.page, 1), 1);
  search_pattern text := '%' || replace(replace(replace(lower(trim(coalesce(search, ''))), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  score_counts text := 'select null::uuid as user_id, 0::bigint as scores, null::timestamptz as last_at where false';
  answer jsonb;
begin
  perform codewrx_private.require_game(player_list.game_id);

  if to_regclass('codewrx_private.scores') is not null then
    score_counts := 'select score.user_id, count(*) as scores, max(score.achieved_at) as last_at
                       from codewrx_private.scores as score
                      where score.game_id = $1 and score.user_id is not null and score.removed_at is null
                      group by score.user_id';
  end if;

  execute format($query$
    with score_counts as (%s),
    save_counts as (
      select saved.user_id, count(*) as saves, max(saved.updated_at) as last_at
        from codewrx_private.saves as saved
       where saved.game_id = $1
       group by saved.user_id
    ),
    purchase_counts as (
      select bought.user_id, count(*) as purchases, max(bought.created_at) as last_at
        from codewrx_private.orders as bought
       where bought.game_id = $1 and bought.user_id is not null and not bought.is_test
         and bought.status in ('paid', 'partially_refunded')
       group by bought.user_id
    ),
    game_data as (
      select stored.user_id, stored.updated_at as last_at
        from codewrx_private.player_game_data as stored
       where stored.game_id = $1
    ),
    invited as (
      select player.user_id, listed.first_sign_in_at as last_at
        from codewrx_private.invite_entries as listed
        join codewrx_private.players as player on player.discord_id = listed.discord_id
       where listed.game_id = $1
    ),
    members as (
      select player.discord_id, player.username, player.display_name, player.created_at,
             coalesce(save_counts.saves, 0) as saves,
             coalesce(score_counts.scores, 0) as scores,
             coalesce(purchase_counts.purchases, 0) as purchases,
             greatest(save_counts.last_at, score_counts.last_at, purchase_counts.last_at, game_data.last_at,
                      invited.last_at) as last_seen
        from codewrx_private.players as player
        left join save_counts on save_counts.user_id = player.user_id
        left join score_counts on score_counts.user_id = player.user_id
        left join purchase_counts on purchase_counts.user_id = player.user_id
        left join game_data on game_data.user_id = player.user_id
        left join invited on invited.user_id = player.user_id
       where (save_counts.user_id is not null or score_counts.user_id is not null
              or purchase_counts.user_id is not null or game_data.user_id is not null or invited.user_id is not null)
         and (player.discord_id like $2 or lower(player.username) like $2 or lower(player.display_name) like $2)
    ),
    page_rows as (
      select * from members
       order by last_seen desc nulls last, display_name, discord_id
       limit $3 offset $4
    )
    select jsonb_build_object(
      'players', coalesce(
        (select jsonb_agg(
                  jsonb_build_object(
                    'discordId', page_rows.discord_id,
                    'username', page_rows.username,
                    'displayName', page_rows.display_name,
                    'firstSeen', page_rows.created_at,
                    'lastSeen', page_rows.last_seen,
                    'saves', page_rows.saves,
                    'scores', page_rows.scores,
                    'purchases', page_rows.purchases)
                  order by page_rows.last_seen desc nulls last, page_rows.display_name, page_rows.discord_id)
           from page_rows),
        '[]'::jsonb),
      'total', (select count(*) from members))
  $query$, score_counts)
  into answer
  using player_list.game_id, search_pattern, page_size, (page_number - 1) * page_size;

  return answer;
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────────────────────────────────────────────
revoke all on codewrx_private.products, codewrx_private.product_contents, codewrx_private.orders,
  codewrx_private.order_lines, codewrx_private.checkouts, codewrx_private.subscriptions,
  codewrx_private.unmatched_orders, codewrx_private.payment_status
  from public, anon, authenticated;
grant all on codewrx_private.products, codewrx_private.product_contents, codewrx_private.orders,
  codewrx_private.order_lines, codewrx_private.checkouts, codewrx_private.subscriptions,
  codewrx_private.unmatched_orders, codewrx_private.payment_status
  to service_role;

-- Players read their own grants (the policy above) and write none.
revoke all on codewrx.entitlements from public, anon, authenticated;
grant select on codewrx.entitlements to authenticated;
grant all on codewrx.entitlements to service_role;

revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;

revoke execute on function codewrx.list_products(text) from public;
revoke execute on function codewrx.my_ownership(text) from public;
grant execute on function codewrx.list_products(text) to anon, authenticated, service_role;
grant execute on function codewrx.my_ownership(text) to anon, authenticated, service_role;
