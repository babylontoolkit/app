-- codewrx Game Backend kit — 060: bringing a game over from a Discord Game Server export (D18, D50).
--
-- `import_game_data(game_id, payload, board_kinds, dry_run)` reads one game of the game server's export file
-- (`{ format: 'discord-game-server-export', version: 1, game: ExportedGame }`, the function route `POST /admin/import`
-- picks the game out of the file) into this game: boards with their seasons and every score (removed ones stay
-- removed), hidden players, the players' Discord names and pictures, products, orders with their history, what each
-- player owns, subscriptions, and the Private Demo list as the Discord Invite Only list (with its locks).
--
-- - **Natural keys make it idempotent** (D50): boards by `board_id`, scores by `(board_id, season, discord_id,
--   achieved_at)`, orders by `(provider, order_id)`, what is owned by `source_ref`, subscriptions by
--   `(provider, subscription_id)`, invite entries by normalised username. A second import adds only what is new.
-- - **No payment is lost when the shop moves**: an Xsolla order keeps provider `xsolla` and its order id, and what it
--   granted keeps the shop's own `source_ref` (`order:xsolla:<order id>:1`, `subscription:xsolla:<id>`), so a late
--   Xsolla message for it (a repeat, a refund, a renewal) finds it here. Importing again after the payment address
--   moved picks up a refund (the order becomes `refunded`, its grant is taken back) and a renewal (a later
--   `updatedAt` moves the subscription on). A manual grant keeps `manual:<order id>`, so the panel lists it.
-- - **Players are their Discord accounts** (D7). A player who never signed in here has no account yet: their names
--   and pictures wait in `imported_players`, and what they own waits in `imported_grants`; the first sign-in (the
--   access-token hook writes `players`) hands everything to the new account and `players` takes over. A game server
--   player that is not a Discord account (`manual-…`, anonymous) cannot be brought over and is listed as skipped,
--   with its scores.
-- - **Board kinds** (D19): only game-sent scores (`client`) → Casual; no game-sent scores → Competitive; both → the
--   developer's answer in `board_kinds[boardId]`. A board with ranking splits (variants) becomes one board per
--   split, `<board id>-<values>`.
-- - `dry_run` answers the same report and writes nothing (the import runs, then rolls back). A file whose format,
--   `version` (not 1: `newer_file` when greater) or shape is wrong writes nothing (`invalid_file`).
-- - Not brought over (and the report says so): friends, current sign-ins, unfinished checkouts, admin accounts, bans.
--
-- Only the function calls it, as the service. 🔴 Safe to run again: `create … if not exists`, `create or replace`.

-- ── Tables ─────────────────────────────────────────────────────────────────────────────────────────────

-- A game server player brought over who has not signed in here yet. Their first sign-in removes the row.
create table if not exists codewrx_private.imported_players (
  discord_id text primary key check (discord_id ~ '^[0-9]{1,25}$'),
  display_name text not null,
  avatar_url text,
  imported_at timestamptz not null default now()
);

alter table codewrx_private.imported_players enable row level security;

-- What an imported order or subscription granted to a player with no account yet (`codewrx.entitlements.user_id`
-- is null until then). The first sign-in of that Discord account fills the account in and removes the row.
create table if not exists codewrx_private.imported_grants (
  game_id text not null,
  source_ref text not null,
  discord_id text not null,
  primary key (game_id, source_ref)
);

create index if not exists imported_grants_by_player on codewrx_private.imported_grants (discord_id);

alter table codewrx_private.imported_grants enable row level security;

-- ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────

-- An id as the kit's boards take it (`^[a-z0-9]+(-[a-z0-9]+)*$`, at most 64): lower case, every other character a
-- hyphen, no doubled or outer hyphens. Empty when nothing is left.
create or replace function codewrx_private.import_slug(value text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select trim(both '-' from left(
    trim(both '-' from regexp_replace(lower(coalesce(value, '')), '[^a-z0-9]+', '-', 'g')), 64));
$$;

-- The Discord id in a player id (`user:discord:<id>` on boards, `discord:<id>` in payments), or null.
create or replace function codewrx_private.import_discord_id(player_id text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select substring(coalesce(player_id, '') from '^(?:user:)?discord:([0-9]{1,25})$');
$$;

-- Adds one to `report[bucket][kind]`.
create or replace function codewrx_private.import_count(report jsonb, bucket text, kind text)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_set(report, array[bucket, kind],
                   to_jsonb(coalesce((report -> bucket ->> kind)::int, 0) + 1));
$$;

-- Lists one skipped record (at most 500 are listed; `skippedTotal` counts them all).
create or replace function codewrx_private.import_skip(report jsonb, kind text, id text, reason text)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select case
    when jsonb_array_length(report -> 'skipped') < 500 then
      jsonb_set(report, '{skipped}', (report -> 'skipped') || jsonb_build_array(
        jsonb_build_object('kind', kind, 'id', left(coalesce(id, ''), 200), 'reason', reason)))
    else report
  end || jsonb_build_object('skippedTotal', coalesce((report ->> 'skippedTotal')::int, 0) + 1);
$$;

-- A game server history (`[{ outcome, type, at }]`) in the shop's history shape, with the import added at the end.
create or replace function codewrx_private.import_history(history jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
           (select jsonb_agg(jsonb_build_object('type', coalesce(entry ->> 'type', 'unknown'),
                                                'outcome', entry ->> 'outcome',
                                                'at', entry ->> 'at',
                                                'source', 'game_server')
                             order by position)
              from jsonb_array_elements(case when jsonb_typeof(history) = 'array' then history else '[]'::jsonb end)
                   with ordinality as item(entry, position)
             where jsonb_typeof(entry) = 'object'),
           '[]'::jsonb)
         || jsonb_build_array(jsonb_build_object('type', 'import', 'at', now()));
$$;

-- The counts of one game as stored here, for the report's "in your backend".
create or replace function codewrx_private.import_backend_counts(game_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'boards', (select count(*) from codewrx_private.boards as board where board.game_id = import_backend_counts.game_id),
    'seasons', (select count(*) from codewrx_private.board_seasons as season
                 where season.game_id = import_backend_counts.game_id),
    'scores', (select count(*) from codewrx_private.scores as entry where entry.game_id = import_backend_counts.game_id),
    'players', (select count(distinct entry.discord_id) from codewrx_private.scores as entry
                 where entry.game_id = import_backend_counts.game_id),
    'hiddenPlayers', (select count(*) from codewrx_private.hidden_players as hidden
                       where hidden.game_id = import_backend_counts.game_id),
    'products', (select count(*) from codewrx_private.products as product
                  where product.game_id = import_backend_counts.game_id),
    'orders', (select count(*) from codewrx_private.orders as kept where kept.game_id = import_backend_counts.game_id),
    'ownedItems', (select count(*) from codewrx.entitlements as granted
                    where granted.game_id = import_backend_counts.game_id and granted.revoked_at is null
                      and (starts_with(granted.source_ref, 'order:') or starts_with(granted.source_ref, 'manual:'))),
    'subscriptions', (select count(*) from codewrx_private.subscriptions as kept
                       where kept.game_id = import_backend_counts.game_id),
    'inviteEntries', (select count(*) from codewrx_private.invite_entries as entry
                       where entry.game_id = import_backend_counts.game_id));
$$;

-- The counts of the file's game, for the report's "in the file".
create or replace function codewrx_private.import_file_counts(game jsonb)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'boards', jsonb_array_length(game -> 'leaderboards' -> 'boards'),
    'seasons', (select coalesce(sum(jsonb_array_length(board -> 'seasons')), 0)
                  from jsonb_array_elements(game -> 'leaderboards' -> 'boards') as board),
    'scores', (select coalesce(sum(jsonb_array_length(board -> 'entries')), 0)
                 from jsonb_array_elements(game -> 'leaderboards' -> 'boards') as board),
    'players', jsonb_array_length(game -> 'leaderboards' -> 'players'),
    'hiddenPlayers', (select count(*) from jsonb_array_elements(game -> 'leaderboards' -> 'players') as player
                       where (player ->> 'hidden')::boolean is true),
    'products', jsonb_array_length(game -> 'payments' -> 'products'),
    'orders', jsonb_array_length(game -> 'payments' -> 'orders'),
    'ownedItems', (select count(*) from jsonb_array_elements(game -> 'payments' -> 'orders') as kept
                    where kept ->> 'status' = 'paid' and kept ->> 'playerId' is not null
                      and kept ->> 'productId' is not null and coalesce((kept ->> 'quantity')::int, 0) >= 1
                      and kept ->> 'kind' is distinct from 'subscription'),
    'subscriptions', jsonb_array_length(game -> 'payments' -> 'subscriptions'),
    'inviteEntries', jsonb_array_length(game -> 'inviteList'));
$$;

-- ── The import ─────────────────────────────────────────────────────────────────────────────────────────

-- Writes one file game into `game_id` and answers the report (without the rollback of a dry run, which
-- `import_game_data` adds). Raises `board_kind_required` when a board needs the developer's answer and this is not a
-- dry run; any other failure is the file's.
create or replace function codewrx_private.import_game_rows(
  game_id text, game jsonb, board_kinds jsonb, dry_run boolean, report jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  bucket constant text := case when dry_run then 'willAdd' else 'added' end;
  board jsonb;
  definition jsonb;
  source_board_id text;
  trust_levels jsonb;
  board_kind text;
  variant_keys text[];
  variant_key text;
  target_board_id text;
  target_name text;
  entry jsonb;
  season jsonb;
  discord text;
  player jsonb;
  product jsonb;
  kept jsonb;
  existing_order codewrx_private.orders;
  existing_subscription codewrx_private.subscriptions;
  order_provider text;
  order_status text;
  order_source_ref text;
  order_quantity int;
  product_quantity int;
  owner_id uuid;
  invite jsonb;
  invite_username text;
  invite_discord text;
  score_removed_at timestamptz;
begin
  -- Boards, their seasons and their scores.
  for board in select value from jsonb_array_elements(game -> 'leaderboards' -> 'boards') loop
    definition := board -> 'definition';
    source_board_id := definition ->> 'boardId';
    trust_levels := coalesce(definition -> 'acceptedTrustLevels', '[]'::jsonb);

    if source_board_id is null or jsonb_typeof(trust_levels) <> 'array' then
      raise exception using message = 'invalid_file', errcode = 'P0001';
    end if;

    board_kind := case
      when trust_levels ? 'client' and jsonb_array_length(trust_levels) = 1 then 'casual'
      when not trust_levels ? 'client' then 'competitive'
      else board_kinds ->> source_board_id
    end;

    if board_kind is null then
      if not dry_run then
        raise exception using message = 'board_kind_required', errcode = 'P0001';
      end if;

      report := jsonb_set(report, '{questions}', (report -> 'questions') || jsonb_build_array(
        jsonb_build_object('boardId', source_board_id, 'name', coalesce(definition ->> 'displayName', source_board_id))));
      board_kind := 'casual';
    elsif board_kind not in ('casual', 'competitive') then
      raise exception using message = 'invalid_request', errcode = 'P0001';
    end if;

    -- One board per ranking split; a board without splits keeps its one ranking ("all").
    if jsonb_array_length(coalesce(definition -> 'dimensions', '[]'::jsonb)) = 0 then
      variant_keys := array[null::text];
    else
      select coalesce(array_agg(distinct item ->> 'variantKey'), array[null::text]) into variant_keys
        from jsonb_array_elements(board -> 'entries') as item;
    end if;

    foreach variant_key in array variant_keys loop
      if variant_key is null then
        target_board_id := codewrx_private.import_slug(source_board_id);
        target_name := coalesce(definition ->> 'displayName', source_board_id);
      else
        target_board_id := codewrx_private.import_slug(
          source_board_id || '-' || regexp_replace(variant_key, '(^|&)[^=&]*=', '-', 'g'));
        target_name := coalesce(definition ->> 'displayName', source_board_id) || ' ('
          || regexp_replace(trim(both ',' from regexp_replace(variant_key, '(^|&)[^=&]*=', ',', 'g')), ',', ', ', 'g')
          || ')';
      end if;

      if target_board_id = '' then
        report := codewrx_private.import_skip(report, 'board', source_board_id, 'board_id_not_allowed');
        continue;
      end if;

      if exists (select 1 from codewrx_private.boards as known
                  where known.game_id = import_game_rows.game_id and known.board_id = target_board_id) then
        report := codewrx_private.import_count(report, 'existing', 'boards');
      else
        insert into codewrx_private.boards (game_id, board_id, name, sort_order, score_format, keep, minimum_score,
                                            maximum_score, reset, kind, visibility, current_season)
        values (
          import_game_rows.game_id, target_board_id, left(target_name, 80),
          case definition ->> 'sortOrder' when 'lowerIsBetter' then 'low' else 'high' end,
          case definition ->> 'scoreFormat' when 'timeMilliseconds' then 'time' else 'number' end,
          case definition ->> 'keepPolicy' when 'latest' then 'latest' when 'sum' then 'total' else 'best' end,
          (definition ->> 'minimumScore')::numeric,
          (definition ->> 'maximumScore')::numeric,
          case when definition ->> 'resetSchedule' in ('never', 'manual', 'daily', 'weekly', 'monthly')
               then definition ->> 'resetSchedule' else 'never' end,
          board_kind,
          case definition ->> 'visibility' when 'hidden' then 'hidden' else 'shown' end,
          greatest(coalesce((board ->> 'currentSeasonId')::int, 1), 1));
        report := codewrx_private.import_count(report, bucket, 'boards');
      end if;

      for season in select value from jsonb_array_elements(coalesce(board -> 'seasons', '[]'::jsonb)) loop
        insert into codewrx_private.board_seasons (game_id, board_id, season, started_at, ended_at)
        values (import_game_rows.game_id, target_board_id, (season ->> 'seasonId')::int,
                (season ->> 'startedAt')::timestamptz, (season ->> 'endedAt')::timestamptz)
        on conflict do nothing;

        report := codewrx_private.import_count(report, case when found then bucket else 'existing' end, 'seasons');
      end loop;

      for entry in select value from jsonb_array_elements(coalesce(board -> 'entries', '[]'::jsonb))
                    where variant_key is null or value ->> 'variantKey' = variant_key loop
        discord := codewrx_private.import_discord_id(entry ->> 'playerId');

        if discord is null then
          report := codewrx_private.import_skip(
            report, 'score', target_board_id || ' · ' || coalesce(entry ->> 'displayName', entry ->> 'playerId'),
            'not_a_discord_player');
          continue;
        end if;

        if exists (select 1 from codewrx_private.scores as known
                    where known.game_id = import_game_rows.game_id and known.board_id = target_board_id
                      and known.season = (entry ->> 'seasonId')::int and known.discord_id = discord
                      and known.achieved_at = (entry ->> 'achievedAt')::timestamptz) then
          report := codewrx_private.import_count(report, 'existing', 'scores');
          continue;
        end if;

        -- A hidden player's scores stay live here: `hidden_players` leaves them out of every read instead.
        score_removed_at := case when entry ->> 'removedReason' is not null and entry ->> 'removedReason' <> 'playerHidden'
                           then coalesce((entry ->> 'removedAt')::timestamptz, now()) end;

        if score_removed_at is null and exists (
          select 1 from codewrx_private.scores as known
           where known.game_id = import_game_rows.game_id and known.board_id = target_board_id
             and known.season = (entry ->> 'seasonId')::int and known.discord_id = discord
             and known.removed_at is null) then
          report := codewrx_private.import_skip(
            report, 'score', target_board_id || ' · ' || coalesce(entry ->> 'displayName', discord),
            'player_already_has_a_score_here');
          continue;
        end if;

        insert into codewrx_private.scores (game_id, board_id, season, user_id, discord_id, display_name, score,
                                            metadata, confirmed, achieved_at, removed_at, removed_reason)
        values (
          import_game_rows.game_id, target_board_id, (entry ->> 'seasonId')::int,
          codewrx_private.user_id_for_discord(discord), discord,
          coalesce(nullif(left(entry ->> 'displayName', 80), ''), 'Player'),
          (entry ->> 'score')::numeric,
          case when jsonb_typeof(entry -> 'metadata') = 'object' then entry -> 'metadata' end,
          coalesce(entry ->> 'trustLevel', 'client') <> 'client',
          (entry ->> 'achievedAt')::timestamptz,
          score_removed_at,
          case when score_removed_at is not null then left(entry ->> 'removedReason', 200) end);
        report := codewrx_private.import_count(report, bucket, 'scores');
      end loop;
    end loop;
  end loop;

  -- Players: Discord names and pictures, and who is hidden.
  for player in select value from jsonb_array_elements(game -> 'leaderboards' -> 'players') loop
    discord := codewrx_private.import_discord_id(player ->> 'playerId');

    if discord is null then
      report := codewrx_private.import_skip(
        report, 'player', coalesce(player ->> 'displayName', player ->> 'playerId'), 'not_a_discord_player');
      continue;
    end if;

    if exists (select 1 from codewrx_private.players as known where known.discord_id = discord)
       or exists (select 1 from codewrx_private.imported_players as known where known.discord_id = discord) then
      report := codewrx_private.import_count(report, 'existing', 'players');
    else
      insert into codewrx_private.imported_players (discord_id, display_name, avatar_url)
      values (discord, coalesce(nullif(left(player ->> 'displayName', 80), ''), 'Player'),
              case when starts_with(coalesce(player ->> 'avatarUrl', ''), 'https://') then player ->> 'avatarUrl' end);
      report := codewrx_private.import_count(report, bucket, 'players');
    end if;

    if (player ->> 'hidden')::boolean is true then
      insert into codewrx_private.hidden_players (game_id, discord_id)
      values (import_game_rows.game_id, discord)
      on conflict do nothing;

      report := codewrx_private.import_count(report, case when found then bucket else 'existing' end, 'hiddenPlayers');
    end if;
  end loop;

  -- Products.
  for product in select value from jsonb_array_elements(game -> 'payments' -> 'products') loop
    if coalesce(product ->> 'productId', '') !~ '^[A-Za-z0-9_.-]{1,64}$' then
      report := codewrx_private.import_skip(report, 'product', product ->> 'productId', 'product_id_not_allowed');
      continue;
    end if;

    if exists (select 1 from codewrx_private.products as known
                where known.game_id = import_game_rows.game_id and known.product_id = product ->> 'productId') then
      report := codewrx_private.import_count(report, 'existing', 'products');
      continue;
    end if;

    insert into codewrx_private.products (game_id, product_id, kind, name, quantity, is_for_sale, xsolla_sku,
                                          xsolla_plan_id)
    values (
      import_game_rows.game_id, product ->> 'productId',
      case product ->> 'kind' when 'subscription' then 'subscription' else 'item' end,
      coalesce(nullif(product ->> 'displayName', ''), product ->> 'productId'),
      case when product ->> 'kind' = 'subscription' then 1
           else greatest(coalesce((product ->> 'quantity')::int, 1), 1) end,
      coalesce((product ->> 'listed')::boolean, true),
      nullif(product ->> 'sku', ''),
      nullif(product ->> 'planId', ''));
    report := codewrx_private.import_count(report, bucket, 'products');
  end loop;

  -- Orders, their lines and what they granted.
  for kept in select value from jsonb_array_elements(game -> 'payments' -> 'orders') loop
    order_provider := case kept ->> 'provider' when 'xsolla' then 'xsolla' when 'admin' then 'manual' end;

    if order_provider is null or coalesce(kept ->> 'orderId', '') = '' then
      report := codewrx_private.import_skip(report, 'order', kept ->> 'orderId', 'unknown_provider');
      continue;
    end if;

    order_status := case
      when kept ->> 'status' = 'paid' then 'paid'
      when kept ->> 'status' = 'revoked' and coalesce(kept ->> 'revokeReason', '') ilike '%refund%' then 'refunded'
      when kept ->> 'status' = 'revoked' then 'canceled'
    end;

    if order_status is null then
      raise exception using message = 'invalid_file', errcode = 'P0001';
    end if;

    order_source_ref := case order_provider when 'xsolla' then 'order:xsolla:' || (kept ->> 'orderId') || ':1'
                                            else 'manual:' || (kept ->> 'orderId') end;
    discord := codewrx_private.import_discord_id(kept ->> 'playerId');
    owner_id := case when discord is not null then coalesce(
      (select known.user_id from codewrx_private.players as known where known.discord_id = discord),
      codewrx_private.user_id_for_discord(discord)) end;

    select * into existing_order from codewrx_private.orders as known
     where known.provider = order_provider and known.order_id = kept ->> 'orderId';

    if found then
      if existing_order.game_id <> import_game_rows.game_id then
        report := codewrx_private.import_skip(report, 'order', kept ->> 'orderId', 'order_of_another_game');
      elsif existing_order.status = 'paid' and order_status <> 'paid' then
        -- Refunded or cancelled on the game server since the last import: take back what it granted.
        update codewrx_private.orders as known
           set status = order_status,
               history = known.history || jsonb_build_array(jsonb_build_object(
                 'type', 'import', 'at', now(), 'outcome', 'revoked', 'reason', kept ->> 'revokeReason')),
               updated_at = now()
         where known.provider = order_provider and known.order_id = kept ->> 'orderId';

        update codewrx.entitlements as granted
           set revoked_at = coalesce((kept ->> 'revokedAt')::timestamptz, now())
         where granted.game_id = import_game_rows.game_id and granted.revoked_at is null
           and (granted.source_ref = order_source_ref
                or starts_with(granted.source_ref, 'order:' || order_provider || ':' || (kept ->> 'orderId') || ':'));

        report := codewrx_private.import_count(report, 'updated', 'orders');

        if found then
          report := codewrx_private.import_count(report, 'updated', 'ownedItems');
        end if;
      else
        report := codewrx_private.import_count(report, 'existing', 'orders');

        -- What a paid order granted is already here too: the same unit the first import counted as added (one live
        -- entitlement of this order, Xsolla or a manual grant). A subscription's order grants nothing itself.
        if order_status = 'paid' and existing_order.status = 'paid' and discord is not null
           and kept ->> 'kind' is distinct from 'subscription'
           and exists (select 1 from codewrx.entitlements as granted
                        where granted.game_id = import_game_rows.game_id and granted.source_ref = order_source_ref
                          and granted.revoked_at is null) then
          report := codewrx_private.import_count(report, 'existing', 'ownedItems');
        end if;
      end if;

      continue;
    end if;

    insert into codewrx_private.orders (provider, order_id, game_id, user_id, discord_id, status, is_test, amount,
                                        currency, checkout_id, history, created_at, updated_at)
    values (
      order_provider, kept ->> 'orderId', import_game_rows.game_id, owner_id, discord, order_status, false,
      (kept ->> 'amount')::numeric, nullif(kept ->> 'currency', ''), nullif(kept ->> 'checkoutId', ''),
      codewrx_private.import_history(kept -> 'history')
        || case when kept ->> 'note' is not null or kept ->> 'actor' is not null
                then jsonb_build_array(jsonb_build_object('type', 'manual_grant', 'note', kept ->> 'note',
                                                          'actor', kept ->> 'actor', 'at', kept ->> 'createdAt'))
                else '[]'::jsonb end,
      coalesce((kept ->> 'createdAt')::timestamptz, now()),
      coalesce((kept ->> 'revokedAt')::timestamptz, (kept ->> 'createdAt')::timestamptz, now()));
    report := codewrx_private.import_count(report, bucket, 'orders');

    order_quantity := coalesce((kept ->> 'quantity')::int, 0);

    if kept ->> 'productId' is null or order_quantity < 1 then
      continue;
    end if;

    product_quantity := coalesce(
      (select known.quantity from codewrx_private.products as known
        where known.game_id = import_game_rows.game_id and known.product_id = kept ->> 'productId'), 1);

    insert into codewrx_private.order_lines (provider, order_id, line, product_id, quantity)
    values (order_provider, kept ->> 'orderId', 1, kept ->> 'productId',
            case when product_quantity > 0 and order_quantity % product_quantity = 0
                 then order_quantity / product_quantity else 1 end);

    if order_provider = 'xsolla' then
      update codewrx_private.products as known
         set ever_sold = true
       where known.game_id = import_game_rows.game_id and known.product_id = kept ->> 'productId';
    end if;

    -- A subscription's order grants nothing itself: the subscription does.
    if discord is null or kept ->> 'kind' = 'subscription' then
      continue;
    end if;

    insert into codewrx.entitlements (game_id, user_id, product_id, quantity, source_ref, is_test, revoked_at,
                                      granted_at)
    values (import_game_rows.game_id, owner_id, kept ->> 'productId', order_quantity, order_source_ref, false,
            case when order_status <> 'paid' then coalesce((kept ->> 'revokedAt')::timestamptz, now()) end,
            coalesce((kept ->> 'createdAt')::timestamptz, now()))
    on conflict do nothing;

    if found and order_status = 'paid' then
      report := codewrx_private.import_count(report, bucket, 'ownedItems');
    end if;

    if owner_id is null then
      insert into codewrx_private.imported_grants (game_id, source_ref, discord_id)
      values (import_game_rows.game_id, order_source_ref, discord)
      on conflict do nothing;
    end if;
  end loop;

  -- Subscriptions and what they grant.
  for kept in select value from jsonb_array_elements(game -> 'payments' -> 'subscriptions') loop
    order_provider := case kept ->> 'provider' when 'xsolla' then 'xsolla' when 'admin' then 'manual' end;
    discord := codewrx_private.import_discord_id(kept ->> 'playerId');

    if order_provider is null or coalesce(kept ->> 'subscriptionId', '') = '' or kept ->> 'productId' is null then
      report := codewrx_private.import_skip(report, 'subscription', kept ->> 'subscriptionId', 'unknown_provider');
      continue;
    end if;

    if discord is null then
      report := codewrx_private.import_skip(report, 'subscription', kept ->> 'subscriptionId', 'not_a_discord_player');
      continue;
    end if;

    if kept ->> 'status' not in ('active', 'canceled') then
      raise exception using message = 'invalid_file', errcode = 'P0001';
    end if;

    order_source_ref := 'subscription:' || order_provider || ':' || (kept ->> 'subscriptionId');
    owner_id := coalesce(
      (select known.user_id from codewrx_private.players as known where known.discord_id = discord),
      codewrx_private.user_id_for_discord(discord));

    select * into existing_subscription from codewrx_private.subscriptions as known
     where known.provider = order_provider and known.subscription_id = kept ->> 'subscriptionId';

    if found then
      if existing_subscription.game_id <> import_game_rows.game_id then
        report := codewrx_private.import_skip(
          report, 'subscription', kept ->> 'subscriptionId', 'subscription_of_another_game');
        continue;
      end if;

      -- Renewed or cancelled on the game server after the last import (and before Xsolla's messages came here).
      if coalesce((kept ->> 'updatedAt')::timestamptz, '-infinity') > existing_subscription.updated_at then
        update codewrx_private.subscriptions as known
           set status = kept ->> 'status',
               active_until = coalesce((kept ->> 'expiresAt')::timestamptz, known.active_until),
               history = known.history || jsonb_build_array(jsonb_build_object('type', 'import', 'at', now())),
               updated_at = (kept ->> 'updatedAt')::timestamptz
         where known.provider = order_provider and known.subscription_id = kept ->> 'subscriptionId';

        update codewrx.entitlements as granted
           set active_until = coalesce((kept ->> 'expiresAt')::timestamptz, granted.active_until)
         where granted.game_id = import_game_rows.game_id and granted.source_ref = order_source_ref;

        report := codewrx_private.import_count(report, 'updated', 'subscriptions');
      else
        report := codewrx_private.import_count(report, 'existing', 'subscriptions');
      end if;

      continue;
    end if;

    insert into codewrx_private.subscriptions (provider, subscription_id, game_id, user_id, discord_id, product_id,
                                               status, active_until, is_test, history, updated_at)
    values (order_provider, kept ->> 'subscriptionId', import_game_rows.game_id, owner_id, discord,
            kept ->> 'productId', kept ->> 'status', (kept ->> 'expiresAt')::timestamptz, false,
            codewrx_private.import_history(kept -> 'history'),
            coalesce((kept ->> 'updatedAt')::timestamptz, now()));
    report := codewrx_private.import_count(report, bucket, 'subscriptions');

    insert into codewrx.entitlements (game_id, user_id, product_id, quantity, source_ref, is_test, active_until)
    values (import_game_rows.game_id, owner_id, kept ->> 'productId', 1, order_source_ref, false,
            (kept ->> 'expiresAt')::timestamptz)
    on conflict do nothing;

    if owner_id is null then
      insert into codewrx_private.imported_grants (game_id, source_ref, discord_id)
      values (import_game_rows.game_id, order_source_ref, discord)
      on conflict do nothing;
    end if;

    if order_provider = 'xsolla' then
      update codewrx_private.products as known
         set ever_sold = true
       where known.game_id = import_game_rows.game_id and known.product_id = kept ->> 'productId';
    end if;
  end loop;

  -- The Private Demo list, as this game's Discord Invite Only list (an entry for every game comes here too).
  for invite in select value from jsonb_array_elements(game -> 'inviteList') loop
    invite_username := codewrx_private.normalize_discord_username(invite ->> 'username');

    if invite_username = '' then
      report := codewrx_private.import_skip(report, 'inviteEntry', invite ->> 'username', 'username_not_allowed');
      continue;
    end if;

    if exists (select 1 from codewrx_private.invite_entries as known
                where known.game_id = import_game_rows.game_id and known.username = invite_username) then
      report := codewrx_private.import_count(report, 'existing', 'inviteEntries');
      continue;
    end if;

    invite_discord := substring(coalesce(invite ->> 'discordId', '') from '^[0-9]{1,25}$');

    if invite_discord is not null and exists (
      select 1 from codewrx_private.invite_entries as known
       where known.game_id = import_game_rows.game_id and known.discord_id = invite_discord) then
      report := codewrx_private.import_skip(report, 'inviteLock', invite_username, 'account_already_on_the_list');
      invite_discord := null;
    end if;

    insert into codewrx_private.invite_entries (game_id, username, note, discord_id, added_at, first_sign_in_at)
    values (import_game_rows.game_id, invite_username, left(coalesce(invite ->> 'note', ''), 500), invite_discord,
            coalesce((invite ->> 'addedAt')::timestamptz, now()),
            case when invite_discord is not null
                 then coalesce((invite ->> 'lastSignInAt')::timestamptz, (invite ->> 'addedAt')::timestamptz, now())
            end);
    report := codewrx_private.import_count(report, bucket, 'inviteEntries');
  end loop;

  return report;
end;
$$;

-- Brings one game of an export file into `game_id` (D50) and answers the report:
-- `{ dryRun, willAdd | added, existing, updated, skipped: [{ kind, id, reason }], skippedTotal, questions:
--   [{ boardId, name }], inFile, inBackend, notBroughtOver }` (each count object keyed by boards, seasons, scores,
-- players, hiddenPlayers, products, orders, ownedItems, subscriptions, inviteEntries). `dry_run` writes nothing.
-- Refusals: `not_found` (no such game), `invalid_file`, `newer_file`, `board_kind_required`, `invalid_request` (a
-- board kind answer that is not `casual` or `competitive`).
create or replace function codewrx_private.import_game_data(
  game_id text, payload jsonb, board_kinds jsonb, dry_run boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  game jsonb := payload -> 'game';
  counts constant jsonb := '{}'::jsonb;
  report jsonb;
  file_version numeric;
begin
  perform codewrx_private.require_game(import_game_data.game_id);

  if jsonb_typeof(payload) is distinct from 'object' or payload ->> 'format' is distinct from 'discord-game-server-export' then
    raise exception using message = 'invalid_file', errcode = 'P0001';
  end if;

  file_version := case when jsonb_typeof(payload -> 'version') = 'number' then (payload ->> 'version')::numeric end;

  if file_version is not null and file_version > 1 then
    raise exception using message = 'newer_file', errcode = 'P0001';
  end if;

  if file_version is distinct from 1
     or jsonb_typeof(game) is distinct from 'object'
     or jsonb_typeof(game -> 'leaderboards' -> 'boards') is distinct from 'array'
     or jsonb_typeof(game -> 'leaderboards' -> 'players') is distinct from 'array'
     or jsonb_typeof(game -> 'payments' -> 'products') is distinct from 'array'
     or jsonb_typeof(game -> 'payments' -> 'orders') is distinct from 'array'
     or jsonb_typeof(game -> 'payments' -> 'subscriptions') is distinct from 'array'
     or jsonb_typeof(game -> 'inviteList') is distinct from 'array'
     or (board_kinds is not null and jsonb_typeof(board_kinds) <> 'object') then
    raise exception using message = 'invalid_file', errcode = 'P0001';
  end if;

  report := jsonb_build_object(
    'dryRun', coalesce(dry_run, false),
    case when dry_run then 'willAdd' else 'added' end, counts,
    'existing', counts,
    'updated', counts,
    'skipped', '[]'::jsonb,
    'skippedTotal', 0,
    'questions', '[]'::jsonb);

  begin
    report := codewrx_private.import_game_rows(
      import_game_data.game_id, game, coalesce(board_kinds, '{}'::jsonb), coalesce(dry_run, false), report);

    if dry_run then
      -- The report is kept; every row the import wrote goes.
      raise exception using message = 'codewrx_import_dry_run', errcode = 'P0001';
    end if;
  exception when others then
    if sqlerrm = 'codewrx_import_dry_run' then
      null;
    elsif sqlstate = 'P0001' and sqlerrm in ('board_kind_required', 'invalid_request', 'invalid_file') then
      raise;
    else
      -- A value of the wrong type or out of range, a missing field: the file is damaged.
      raise exception using message = 'invalid_file', errcode = 'P0001';
    end if;
  end;

  return report || jsonb_build_object(
    'inFile', codewrx_private.import_file_counts(game),
    'inBackend', codewrx_private.import_backend_counts(import_game_data.game_id),
    'notBroughtOver', jsonb_build_array('friends', 'sign_ins', 'unfinished_checkouts', 'admin_accounts', 'bans'));
end;
$$;

-- ── The first sign-in takes over ───────────────────────────────────────────────────────────────────────

-- When a Discord account first gets a player row (the access-token hook), what was brought over for that Discord id
-- becomes the account's: grants, orders, subscriptions and scores, and `players` replaces `imported_players`.
create or replace function codewrx_private.adopt_imported_player()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update codewrx.entitlements as granted
     set user_id = new.user_id
    from codewrx_private.imported_grants as waiting
   where waiting.discord_id = new.discord_id
     and granted.game_id = waiting.game_id and granted.source_ref = waiting.source_ref
     and granted.user_id is null;

  delete from codewrx_private.imported_grants as waiting where waiting.discord_id = new.discord_id;

  update codewrx_private.orders as kept
     set user_id = new.user_id
   where kept.discord_id = new.discord_id and kept.user_id is null;

  update codewrx_private.subscriptions as kept
     set user_id = new.user_id
   where kept.discord_id = new.discord_id and kept.user_id is null;

  update codewrx_private.scores as entry
     set user_id = new.user_id
   where entry.discord_id = new.discord_id and entry.user_id is null;

  delete from codewrx_private.imported_players as waiting where waiting.discord_id = new.discord_id;

  return new;
end;
$$;

drop trigger if exists players_adopt_imported on codewrx_private.players;
create trigger players_adopt_imported
  after insert or update of discord_id on codewrx_private.players
  for each row execute function codewrx_private.adopt_imported_player();

-- ── Grants ─────────────────────────────────────────────────────────────────────────────────────────────
revoke all on codewrx_private.imported_players, codewrx_private.imported_grants from public, anon, authenticated;
grant all on codewrx_private.imported_players, codewrx_private.imported_grants to service_role;
revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;
