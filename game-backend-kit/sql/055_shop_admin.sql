-- codewrx Game Backend kit — 055: the shop's admin side — products as the panel edits them, orders as it reads them,
-- grants by hand, unmatched orders resolved by hand, and the switch to real payments (D16, D17, D49, D58).
--
-- Only the function's admin routes call these (`POST /admin/*`, checked with the admin key), always as the
-- service. The function keeps the game's products in step with Xsolla (D49): it checks a change here first
-- (`check_only`), writes Xsolla, then writes here; when this write fails it undoes the Xsolla change, and when the
-- undo fails too it marks the product `out_of_step` with the reason (`admin_mark_out_of_step`) for the panel's
-- **Fix**. A product that was really sold (`ever_sold`) is a payment record: it is never deleted, only taken off sale.
--
-- Grants by hand carry `source_ref = 'manual:<uuid>'` and grant what the product holds (its contents, or itself),
-- like a paid order. Changes need the backend online (the function checks `require_online` first); reads do not (D58).
--
-- 🔴 Safe to run again, and again: only `create or replace`. Nothing here resets a product, an order or a grant.

-- ── Products ───────────────────────────────────────────────────────────────────────────────────────────

-- One product as the panel shows it: `{ productId, kind, name, description, pictureUrl, quantity, period, prices,
-- contents: [{ productId, quantity }], isForSale, xsollaSku, xsollaPlanId, syncState, syncReason, everSold,
-- updatedAt }`, or `null` when the game has no such product.
create or replace function codewrx_private.admin_product(game_id text, product_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'productId', product.product_id,
    'kind', product.kind,
    'name', product.name,
    'description', product.description,
    'pictureUrl', product.picture_url,
    'quantity', product.quantity,
    'period', product.period,
    'prices', product.prices,
    'contents', coalesce(
      (select jsonb_agg(jsonb_build_object('productId', content.content_product_id, 'quantity', content.quantity)
                        order by content.content_product_id)
         from codewrx_private.product_contents as content
        where content.game_id = product.game_id and content.product_id = product.product_id),
      '[]'::jsonb),
    'isForSale', product.is_for_sale,
    'xsollaSku', product.xsolla_sku,
    'xsollaPlanId', product.xsolla_plan_id,
    'syncState', product.sync_state,
    'syncReason', product.sync_reason,
    'everSold', product.ever_sold,
    'updatedAt', product.updated_at)
    from codewrx_private.products as product
   where product.game_id = admin_product.game_id and product.product_id = admin_product.product_id;
$$;

-- Every product of a game, as `admin_product` shows one, by product id.
create or replace function codewrx_private.admin_products(game_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform codewrx_private.require_game(admin_products.game_id);

  return coalesce(
    (select jsonb_agg(codewrx_private.admin_product(product.game_id, product.product_id) order by product.product_id)
       from codewrx_private.products as product
      where product.game_id = admin_products.game_id),
    '[]'::jsonb);
end;
$$;

-- Creates or changes one product and its contents, and marks it `in_step` (Xsolla has just been written). `product`
-- is `{ productId, kind, name, description, pictureUrl, quantity, period, prices: [{ currency, amount }], contents:
-- [{ productId, quantity }], isForSale, xsollaSku, xsollaPlanId }`. With `check_only` it only checks, writing
-- nothing, so the function can refuse before it touches Xsolla. Answers the saved product (`admin_product`), or
-- `{ checked: true }`. Refusals: `not_found` (no game), `invalid_request`, `content_unknown` (a content is not one of
-- the game's items or currencies; a pack holds one currency), `kind_cannot_change`.
create or replace function codewrx_private.admin_save_product(game_id text, product jsonb, check_only boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  longest_name constant int := 100;
  longest_description constant int := 1000;
  most_rows constant int := 20;
  given jsonb := coalesce(admin_save_product.product, '{}'::jsonb);
  new_product_id text := given ->> 'productId';
  new_kind text := given ->> 'kind';
  new_name text := trim(coalesce(given ->> 'name', ''));
  new_period text := nullif(given ->> 'period', '');
  new_prices jsonb := coalesce(given -> 'prices', '[]'::jsonb);
  new_contents jsonb := coalesce(given -> 'contents', '[]'::jsonb);
  holds_contents boolean := new_kind in ('bundle', 'currency_pack');
  existing_kind text;
begin
  perform codewrx_private.require_game(admin_save_product.game_id);

  if jsonb_typeof(given) <> 'object'
     or new_product_id is null or new_product_id !~ '^[A-Za-z0-9_.-]{1,64}$'
     or new_kind is null or new_kind not in ('item', 'bundle', 'currency', 'currency_pack', 'subscription')
     or length(new_name) not between 1 and longest_name
     or length(coalesce(given ->> 'description', '')) > longest_description
     or jsonb_typeof(given -> 'quantity') <> 'number' or (given ->> 'quantity')::numeric < 1
     or (given ->> 'quantity')::numeric <> trunc((given ->> 'quantity')::numeric)
     or (new_kind = 'subscription') <> (new_period is not null)
     or (new_period is not null and new_period not in ('1 month', '3 months', '1 year'))
     or jsonb_typeof(new_prices) <> 'array' or jsonb_array_length(new_prices) not between 1 and most_rows
     or jsonb_typeof(new_contents) <> 'array' or jsonb_array_length(new_contents) > most_rows
     or holds_contents <> (jsonb_array_length(new_contents) > 0)
     or jsonb_typeof(coalesce(given -> 'isForSale', 'true'::jsonb)) <> 'boolean' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  if exists (select 1 from jsonb_array_elements(new_prices) as price
              where jsonb_typeof(price) <> 'object'
                 or coalesce(price ->> 'currency', '') !~ '^[A-Z]{3}$'
                 or jsonb_typeof(price -> 'amount') <> 'number' or (price ->> 'amount')::numeric < 0)
     or (select count(distinct price ->> 'currency') from jsonb_array_elements(new_prices) as price)
        <> jsonb_array_length(new_prices) then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  if exists (select 1 from jsonb_array_elements(new_contents) as content
              where jsonb_typeof(content) <> 'object'
                 or coalesce(content ->> 'productId', '') = new_product_id
                 or jsonb_typeof(content -> 'quantity') <> 'number' or (content ->> 'quantity')::numeric < 1
                 or (content ->> 'quantity')::numeric <> trunc((content ->> 'quantity')::numeric)) then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  -- A bundle holds items and currencies; a currency pack holds exactly one currency.
  if exists (select 1 from jsonb_array_elements(new_contents) as content
              where not exists (select 1 from codewrx_private.products as held
                                 where held.game_id = admin_save_product.game_id
                                   and held.product_id = content ->> 'productId'
                                   and held.kind = any (case when new_kind = 'currency_pack'
                                                             then array['currency'] else array['item', 'currency'] end)))
     or (new_kind = 'currency_pack' and jsonb_array_length(new_contents) <> 1) then
    raise exception using message = 'content_unknown', errcode = 'P0001';
  end if;

  select existing.kind into existing_kind
    from codewrx_private.products as existing
   where existing.game_id = admin_save_product.game_id and existing.product_id = new_product_id;

  if existing_kind is not null and existing_kind <> new_kind then
    raise exception using message = 'kind_cannot_change', errcode = 'P0001';
  end if;

  if admin_save_product.check_only then
    return jsonb_build_object('checked', true);
  end if;

  insert into codewrx_private.products as kept (game_id, product_id, kind, name, description, picture_url, quantity,
                                                period, prices, is_for_sale, xsolla_sku, xsolla_plan_id, sync_state,
                                                sync_reason, updated_at)
  values (admin_save_product.game_id, new_product_id, new_kind, new_name, coalesce(given ->> 'description', ''),
          nullif(given ->> 'pictureUrl', ''), (given ->> 'quantity')::int, new_period,
          (select jsonb_agg(jsonb_build_object('currency', price ->> 'currency', 'amount', (price ->> 'amount')::numeric))
             from jsonb_array_elements(new_prices) as price),
          coalesce((given ->> 'isForSale')::boolean, true), nullif(given ->> 'xsollaSku', ''),
          nullif(given ->> 'xsollaPlanId', ''), 'in_step', null, now())
  on conflict on constraint products_pkey do update
    set name = excluded.name,
        description = excluded.description,
        picture_url = excluded.picture_url,
        quantity = excluded.quantity,
        period = excluded.period,
        prices = excluded.prices,
        is_for_sale = excluded.is_for_sale,
        xsolla_sku = coalesce(excluded.xsolla_sku, kept.xsolla_sku),
        xsolla_plan_id = coalesce(excluded.xsolla_plan_id, kept.xsolla_plan_id),
        sync_state = 'in_step',
        sync_reason = null,
        updated_at = now();

  delete from codewrx_private.product_contents as content
   where content.game_id = admin_save_product.game_id and content.product_id = new_product_id;

  insert into codewrx_private.product_contents (game_id, product_id, content_product_id, quantity)
  select admin_save_product.game_id, new_product_id, content ->> 'productId', (content ->> 'quantity')::int
    from jsonb_array_elements(new_contents) as content;

  return codewrx_private.admin_product(admin_save_product.game_id, new_product_id);
end;
$$;

-- Deletes a product that was never sold and that no bundle or pack holds. With `check_only` it only checks.
-- Answers `{ deleted: <product id> }` or `{ checked: true }`. Refusals: `not_found`, `product_sold`, `product_in_use`.
create or replace function codewrx_private.admin_delete_product(game_id text, product_id text, check_only boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  product codewrx_private.products;
begin
  select * into product
    from codewrx_private.products as kept
   where kept.game_id = admin_delete_product.game_id and kept.product_id = admin_delete_product.product_id
     for update;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  if product.ever_sold then
    raise exception using message = 'product_sold', errcode = 'P0001';
  end if;

  if exists (select 1 from codewrx_private.product_contents as content
              where content.game_id = admin_delete_product.game_id
                and content.content_product_id = admin_delete_product.product_id) then
    raise exception using message = 'product_in_use', errcode = 'P0001';
  end if;

  if admin_delete_product.check_only then
    return jsonb_build_object('checked', true);
  end if;

  delete from codewrx_private.products as kept
   where kept.game_id = admin_delete_product.game_id and kept.product_id = admin_delete_product.product_id;

  return jsonb_build_object('deleted', admin_delete_product.product_id);
end;
$$;

-- Marks a product `out_of_step` with the reason, after a change reached Xsolla but neither this database nor the
-- undo did. A product this database does not have yet (a failed create) is added from `product`, so the panel lists
-- it with **Fix**; one it has keeps its values and only takes the mark.
create or replace function codewrx_private.admin_mark_out_of_step(game_id text, product jsonb, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  longest_reason constant int := 500;
  given jsonb := coalesce(admin_mark_out_of_step.product, '{}'::jsonb);
begin
  insert into codewrx_private.products as kept (game_id, product_id, kind, name, description, picture_url, quantity,
                                                period, prices, is_for_sale, xsolla_sku, xsolla_plan_id, sync_state,
                                                sync_reason)
  values (admin_mark_out_of_step.game_id, given ->> 'productId', given ->> 'kind', coalesce(given ->> 'name', ''),
          coalesce(given ->> 'description', ''), nullif(given ->> 'pictureUrl', ''),
          greatest(coalesce((given ->> 'quantity')::int, 1), 1), nullif(given ->> 'period', ''),
          coalesce(given -> 'prices', '[]'::jsonb), coalesce((given ->> 'isForSale')::boolean, true),
          nullif(given ->> 'xsollaSku', ''), nullif(given ->> 'xsollaPlanId', ''), 'out_of_step',
          left(admin_mark_out_of_step.reason, longest_reason))
  on conflict on constraint products_pkey do update
    set sync_state = 'out_of_step',
        sync_reason = excluded.sync_reason,
        updated_at = now();

  insert into codewrx_private.product_contents (game_id, product_id, content_product_id, quantity)
  select admin_mark_out_of_step.game_id, given ->> 'productId', content ->> 'productId',
         greatest(coalesce((content ->> 'quantity')::int, 1), 1)
    from jsonb_array_elements(case when jsonb_typeof(given -> 'contents') = 'array'
                                   then given -> 'contents' else '[]'::jsonb end) as content
   where exists (select 1 from codewrx_private.products as held
                  where held.game_id = admin_mark_out_of_step.game_id and held.product_id = content ->> 'productId')
  on conflict on constraint product_contents_pkey do nothing;
end;
$$;

-- Marks a product `in_step` again, once **Fix** has written it to Xsolla. Refusal: `not_found`.
create or replace function codewrx_private.admin_set_in_step(game_id text, product_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  update codewrx_private.products as kept
     set sync_state = 'in_step', sync_reason = null, updated_at = now()
   where kept.game_id = admin_set_in_step.game_id and kept.product_id = admin_set_in_step.product_id;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return codewrx_private.admin_product(admin_set_in_step.game_id, admin_set_in_step.product_id);
end;
$$;

-- ── Orders ─────────────────────────────────────────────────────────────────────────────────────────────

-- One page of a game's orders (newest first), its subscriptions that still count, and its real totals. Answers
-- `{ orders: [{ provider, orderId, status, isTest, amount, currency, discordId, createdAt, transactionId, lines:
-- [{ productId, quantity }] }], subscriptions: [{ subscriptionId, productId, discordId, status, activeUntil,
-- isTest }], totals: [{ currency, amount, orders }], total }`. Totals add up paid and partly refunded orders that
-- are not tests; `total` counts every order. Reads only: works with the backend offline (D58).
create or replace function codewrx_private.admin_orders(game_id text, page int, page_size int)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  default_page_size constant int := 50;
  largest_page_size constant int := 100;
  most_subscriptions constant int := 500;
  rows_per_page int := least(greatest(coalesce(admin_orders.page_size, default_page_size), 1), largest_page_size);
  page_number int := greatest(coalesce(admin_orders.page, 1), 1);
begin
  perform codewrx_private.require_game(admin_orders.game_id);

  return jsonb_build_object(
    'orders', coalesce(
      (select jsonb_agg(jsonb_build_object(
                'provider', listed.provider,
                'orderId', listed.order_id,
                'status', listed.status,
                'isTest', listed.is_test,
                'amount', listed.amount,
                'currency', listed.currency,
                'discordId', listed.discord_id,
                'createdAt', listed.created_at,
                'transactionId', listed.transaction_id,
                'lines', coalesce(
                  (select jsonb_agg(jsonb_build_object('productId', line.product_id, 'quantity', line.quantity)
                                    order by line.line)
                     from codewrx_private.order_lines as line
                    where line.provider = listed.provider and line.order_id = listed.order_id),
                  '[]'::jsonb))
              order by listed.created_at desc, listed.order_id)
         from (select * from codewrx_private.orders as kept
                where kept.game_id = admin_orders.game_id
                order by kept.created_at desc, kept.order_id
                limit rows_per_page offset (page_number - 1) * rows_per_page) as listed),
      '[]'::jsonb),
    'subscriptions', coalesce(
      (select jsonb_agg(jsonb_build_object(
                'subscriptionId', kept.subscription_id,
                'productId', kept.product_id,
                'discordId', kept.discord_id,
                'status', kept.status,
                'activeUntil', kept.active_until,
                'isTest', kept.is_test)
              order by kept.active_until nulls first, kept.subscription_id)
         from (select * from codewrx_private.subscriptions as subscription
                where subscription.game_id = admin_orders.game_id and subscription.status <> 'ended'
                  and (subscription.active_until is null or subscription.active_until > now())
                order by subscription.updated_at desc
                limit most_subscriptions) as kept),
      '[]'::jsonb),
    'totals', coalesce(
      (select jsonb_agg(jsonb_build_object('currency', summed.currency, 'amount', summed.amount, 'orders', summed.orders)
                        order by summed.currency)
         from (select coalesce(kept.currency, '') as currency, sum(coalesce(kept.amount, 0)) as amount,
                      count(*) as orders
                 from codewrx_private.orders as kept
                where kept.game_id = admin_orders.game_id and not kept.is_test
                  and kept.status in ('paid', 'partially_refunded')
                group by coalesce(kept.currency, '')) as summed),
      '[]'::jsonb),
    'total', (select count(*) from codewrx_private.orders as kept where kept.game_id = admin_orders.game_id));
end;
$$;

-- ── Grants by hand ─────────────────────────────────────────────────────────────────────────────────────

-- Grants a product to a player by hand: what it holds (or itself, `quantity` times), or one subscription that never
-- ends until taken back. `discord_id` names a player who has signed in once. Answers `{ sourceRef: 'manual:<uuid>' }`.
-- Refusals: `not_found` (no game), `player_unknown`, `product_unknown`, `invalid_request` (quantity outside 1–1000000).
create or replace function codewrx_private.grant_manually(game_id text, discord_id text, product_id text, quantity int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  largest_quantity constant int := 1000000;
  new_source_ref text := 'manual:' || gen_random_uuid()::text;
  player_id uuid;
  granted_kind text;
begin
  perform codewrx_private.require_game(grant_manually.game_id);

  if grant_manually.quantity is null or grant_manually.quantity not between 1 and largest_quantity then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  player_id := coalesce(
    (select player.user_id from codewrx_private.players as player where player.discord_id = grant_manually.discord_id),
    codewrx_private.user_id_for_discord(grant_manually.discord_id));

  if player_id is null then
    raise exception using message = 'player_unknown', errcode = 'P0001';
  end if;

  select product.kind into granted_kind
    from codewrx_private.products as product
   where product.game_id = grant_manually.game_id and product.product_id = grant_manually.product_id;

  if granted_kind is null then
    raise exception using message = 'product_unknown', errcode = 'P0001';
  end if;

  if granted_kind = 'subscription' then
    insert into codewrx.entitlements (game_id, user_id, product_id, quantity, source_ref, is_test)
    values (grant_manually.game_id, player_id, grant_manually.product_id, 1, new_source_ref, false);
  else
    perform codewrx_private.grant_order_line(grant_manually.game_id, player_id, grant_manually.product_id,
                                             grant_manually.quantity, new_source_ref, false);
  end if;

  return jsonb_build_object('sourceRef', new_source_ref);
end;
$$;

-- Takes back every grant of one source (`manual:<uuid>`, or any other source the panel lists). Answers
-- `{ revoked: <rows> }`. Refusal: `not_found` when nothing of that source still counts.
create or replace function codewrx_private.revoke_manually(game_id text, source_ref text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  revoked_rows int;
begin
  update codewrx.entitlements as granted
     set revoked_at = now()
   where granted.game_id = revoke_manually.game_id and granted.source_ref = revoke_manually.source_ref
     and granted.revoked_at is null;

  get diagnostics revoked_rows = row_count;

  if revoked_rows = 0 then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return jsonb_build_object('revoked', revoked_rows);
end;
$$;

-- Grants an unmatched paid order by hand to the chosen player and product, and marks it resolved by that grant.
-- Answers `{ sourceRef }`. Refusals: `not_found` (no such unmatched order in the game), `already_resolved`, and
-- those of `grant_manually`.
create or replace function codewrx_private.resolve_unmatched(
  game_id text, unmatched_id bigint, discord_id text, product_id text, quantity int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  unmatched codewrx_private.unmatched_orders;
  granted jsonb;
begin
  perform codewrx_private.lock_payments();

  select * into unmatched
    from codewrx_private.unmatched_orders as kept
   where kept.id = resolve_unmatched.unmatched_id and kept.game_id = resolve_unmatched.game_id;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  if unmatched.resolved_at is not null then
    raise exception using message = 'already_resolved', errcode = 'P0001';
  end if;

  granted := codewrx_private.grant_manually(resolve_unmatched.game_id, resolve_unmatched.discord_id,
                                            resolve_unmatched.product_id, resolve_unmatched.quantity);

  update codewrx_private.unmatched_orders as kept
     set resolved_at = now(), resolved_by = granted ->> 'sourceRef'
   where kept.id = unmatched.id;

  return granted;
end;
$$;

-- ── Real payments ──────────────────────────────────────────────────────────────────────────────────────

-- What the switch to real payments checks in the database: `{ productForSale, messageReceived, checkProduct }` —
-- whether a product is for sale and in step with Xsolla, whether the payment address has received a verified
-- message, and the product the function asks Xsolla for a test token with (`{ kind, xsollaSku, xsollaPlanId }`, an
-- item before a subscription), or `null`.
create or replace function codewrx_private.live_payment_checks(game_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform codewrx_private.require_game(live_payment_checks.game_id);

  return jsonb_build_object(
    'productForSale', exists (select 1 from codewrx_private.products as product
                               where product.game_id = live_payment_checks.game_id and product.is_for_sale
                                 and product.sync_state = 'in_step'),
    'messageReceived', exists (select 1 from codewrx_private.payment_status as status
                                where status.game_id = live_payment_checks.game_id
                                  and status.last_message_at is not null),
    'checkProduct', (select jsonb_build_object('kind', product.kind,
                                               'xsollaSku', coalesce(product.xsolla_sku, product.product_id),
                                               'xsollaPlanId', coalesce(product.xsolla_plan_id, product.product_id))
                       from codewrx_private.products as product
                      where product.game_id = live_payment_checks.game_id and product.is_for_sale
                        and product.sync_state = 'in_step'
                      order by (product.kind = 'subscription'), product.product_id
                      limit 1));
end;
$$;

-- Turns a game's real payments on or off. Answers `{ livePayments }`. Refusal: `not_found`.
create or replace function codewrx_private.set_live_payments(game_id text, turned_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  update codewrx_private.games as game
     set live_payments = coalesce(set_live_payments.turned_on, false)
   where game.game_id = set_live_payments.game_id;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return jsonb_build_object('livePayments', coalesce(set_live_payments.turned_on, false));
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;
