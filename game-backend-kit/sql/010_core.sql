-- codewrx Game Backend kit — 010: the core (D33, D35, D36, D57, D58, D62).
--
-- Two schemas and nothing else: `codewrx` holds only the functions players may call (PostgREST exposes it),
-- `codewrx_private` holds every table and the service-only functions (players and anonymous callers have no
-- way in). Every function is `security definer set search_path = ''` with fully qualified names, and checks
-- its own caller, so every rule holds in the database itself.
--
-- Errors are raised as `raise exception using message = '<code>', errcode = 'P0001'`: the message is a
-- snake_case code the Discord Game Client maps to a refusal reason (`backend_offline`, `sign_in_required`,
-- `not_found`, `invalid_request`, `limit_reached`).
--
-- 🔴 Safe to run again, and again: `create … if not exists`, `create or replace`, `on conflict do nothing`.
-- Setup applies every kit file on every run, so nothing here may drop, rename or rewrite a developer's own
-- object, or reset a row the kit already holds.

-- ── Schemas ────────────────────────────────────────────────────────────────────────────────────────────
create schema if not exists codewrx;
create schema if not exists codewrx_private;

revoke all on schema codewrx_private from public, anon, authenticated;
grant usage on schema codewrx to anon, authenticated, service_role;
grant usage on schema codewrx_private to service_role;

-- Functions are executable by PUBLIC by default in Postgres; the kit's private functions never are. Tables
-- and functions later kit files add get the same treatment.
alter default privileges in schema codewrx_private revoke execute on functions from public;
alter default privileges in schema codewrx_private grant all on tables to service_role;
alter default privileges in schema codewrx_private grant execute on functions to service_role;

-- ── Tables ─────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists codewrx_private.kit_info (
  id int primary key default 1 check (id = 1),
  version int not null,
  installed_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists codewrx_private.games (
  game_id text primary key check (game_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(game_id) <= 64),
  name text not null,
  play_mode text not null default 'anyone'
    check (play_mode in ('anyone', 'discord_player', 'discord_invite_only')),
  max_save_slots int not null default 10,
  max_save_bytes int not null default 262144,
  live_payments boolean not null default false,
  created_at timestamptz default now()
);

create table if not exists codewrx_private.players (
  user_id uuid primary key references auth.users on delete cascade,
  discord_id text not null unique,
  username text not null default '',
  display_name text not null,
  avatar_url text,
  created_at timestamptz default now()
);

create table if not exists codewrx_private.player_game_data (
  game_id text references codewrx_private.games on delete cascade,
  user_id uuid references auth.users on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz,
  primary key (game_id, user_id)
);

create table if not exists codewrx_private.pass (
  id int primary key default 1 check (id = 1),
  valid_until timestamptz not null default 'epoch',
  state text not null default 'none',
  notice_ends_at timestamptz,
  received_at timestamptz,
  last_attempt_at timestamptz,
  last_attempt_ok boolean,
  last_refusal text
);

insert into codewrx_private.pass (id) values (1) on conflict (id) do nothing;

create table if not exists codewrx_private.settings (
  name text primary key,
  value jsonb not null
);

alter table codewrx_private.kit_info enable row level security;
alter table codewrx_private.games enable row level security;
alter table codewrx_private.players enable row level security;
alter table codewrx_private.player_game_data enable row level security;
alter table codewrx_private.pass enable row level security;
alter table codewrx_private.settings enable row level security;

-- ── Guards every player call starts with ───────────────────────────────────────────────────────────────

-- Stops a player call while the backend holds no valid pass (D36, D58).
create or replace function codewrx_private.require_online()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from codewrx_private.pass where id = 1 and valid_until > now()) then
    raise exception using message = 'backend_offline', errcode = 'P0001';
  end if;
end;
$$;

-- The signed-in caller, or `sign_in_required`.
create or replace function codewrx_private.require_player()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
begin
  if caller_id is null then
    raise exception using message = 'sign_in_required', errcode = 'P0001';
  end if;

  return caller_id;
end;
$$;

-- Online, signed in, and the game exists. T12 replaces this body with the play-mode check.
create or replace function codewrx_private.require_play(game_id text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_id uuid;
begin
  perform codewrx_private.require_online();
  caller_id := codewrx_private.require_player();

  if not exists (select 1 from codewrx_private.games as game where game.game_id = require_play.game_id) then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return caller_id;
end;
$$;

-- ── Player identity (D35, D57) ─────────────────────────────────────────────────────────────────────────

-- Adds `codewrx_player = 'discord:<id>'` to every access token, from data the player cannot edit: the
-- Discord identity, or — for an account the Activity sign-in made — `raw_app_meta_data.discord_id`.
-- `user_metadata` is never read. Also keeps `codewrx_private.players` current. Never fails a sign-in.
create or replace function codewrx_private.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_user_id uuid := (event ->> 'user_id')::uuid;
  claims jsonb := coalesce(event -> 'claims', '{}'::jsonb);
  discord_id text;
  profile jsonb;
  username text;
  display_name text;
begin
  select identity.provider_id, identity.identity_data
    into discord_id, profile
    from auth.identities as identity
   where identity.user_id = target_user_id and identity.provider = 'discord'
   order by identity.created_at
   limit 1;

  if discord_id is not null then
    username := split_part(coalesce(profile ->> 'name', ''), '#', 1);
    display_name := coalesce(profile -> 'custom_claims' ->> 'global_name', profile ->> 'full_name', profile ->> 'name');
  else
    select account.raw_app_meta_data ->> 'discord_id', account.raw_app_meta_data
      into discord_id, profile
      from auth.users as account
     where account.id = target_user_id;

    username := coalesce(profile ->> 'username', '');
    display_name := coalesce(profile ->> 'display_name', profile ->> 'username');
  end if;

  if discord_id is null or discord_id !~ '^[0-9]{1,25}$' then
    return event;
  end if;

  username := left(lower(trim(username)), 32);
  claims := jsonb_set(claims, '{codewrx_player}', to_jsonb('discord:' || discord_id));

  begin
    insert into codewrx_private.players (user_id, discord_id, username, display_name, avatar_url)
    values (target_user_id, discord_id, username, coalesce(nullif(display_name, ''), 'Player'), profile ->> 'avatar_url')
    on conflict (user_id) do update
      set discord_id = excluded.discord_id,
          username = excluded.username,
          display_name = excluded.display_name,
          avatar_url = excluded.avatar_url;
  exception when unique_violation then
    -- Another account already holds this Discord id; the token still names the player.
    null;
  end;

  return jsonb_set(event, '{claims}', claims);
end;
$$;

-- The account of a Discord id: its Discord identity first, then an Activity-made account.
create or replace function codewrx_private.user_id_for_discord(discord_id text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select identity.user_id
       from auth.identities as identity
      where identity.provider = 'discord' and identity.provider_id = user_id_for_discord.discord_id
      order by identity.created_at
      limit 1),
    (select account.id
       from auth.users as account
      where account.raw_app_meta_data ->> 'discord_id' = user_id_for_discord.discord_id
      order by account.created_at
      limit 1)
  );
$$;

-- ── Discord settings (the `/admin/discord-secret` and `/activity/sign-in` routes) ──────────────────────

-- Keeps the Discord application id in `settings` and its client secret in Vault (`codewrx:discord_client_secret`).
create or replace function codewrx_private.save_discord_sign_in(client_id text, client_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_secret_id uuid;
begin
  if client_id is null or client_id !~ '^[0-9]{5,25}$'
     or client_secret is null or length(client_secret) not between 1 and 256 then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  insert into codewrx_private.settings (name, value)
  values ('discord_client_id', to_jsonb(client_id))
  on conflict (name) do update set value = excluded.value;

  select secret.id into existing_secret_id
    from vault.secrets as secret
   where secret.name = 'codewrx:discord_client_secret';

  if existing_secret_id is null then
    perform vault.create_secret(client_secret, 'codewrx:discord_client_secret');
  else
    perform vault.update_secret(existing_secret_id, client_secret);
  end if;
end;
$$;

-- What the Activity sign-in needs to talk to Discord: `{ clientId, clientSecret }`, either `null` when unset.
create or replace function codewrx_private.discord_sign_in_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'clientId', (select setting.value #>> '{}' from codewrx_private.settings as setting
                  where setting.name = 'discord_client_id' and jsonb_typeof(setting.value) = 'string'),
    'clientSecret', (select secret.decrypted_secret from vault.decrypted_secrets as secret
                      where secret.name = 'codewrx:discord_client_secret')
  );
$$;

-- ── The pass (D36) ─────────────────────────────────────────────────────────────────────────────────────

-- What `refreshPass` needs to decide whether to ask codewrx, timed by the database's own clock.
create or replace function codewrx_private.read_pass()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'state', pass.state,
    'lastAttemptOk', pass.last_attempt_ok,
    'secondsSinceReceived', extract(epoch from now() - pass.received_at)::bigint,
    'online', pass.valid_until > now()
  )
  from codewrx_private.pass as pass
  where pass.id = 1;
$$;

-- Stores a checked pass. Validity counts from receipt, so a wrong backend clock cannot shorten it.
create or replace function codewrx_private.store_pass(state text, valid_for_seconds int, notice_ends_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if state is null or state not in ('active', 'notice')
     or valid_for_seconds is null or valid_for_seconds not between 1 and 604800 then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  update codewrx_private.pass
     set valid_until = now() + make_interval(secs => valid_for_seconds),
         state = store_pass.state,
         notice_ends_at = store_pass.notice_ends_at,
         received_at = now(),
         last_attempt_at = now(),
         last_attempt_ok = true,
         last_refusal = null
   where id = 1;
end;
$$;

-- codewrx refused with a code (`unknown_backend`, `subscription_required`): the backend goes offline now.
create or replace function codewrx_private.store_pass_refusal(code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if code is null or code !~ '^[a-z_]{1,64}$' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  update codewrx_private.pass
     set valid_until = now(),
         state = 'refused',
         last_attempt_at = now(),
         last_attempt_ok = false,
         last_refusal = store_pass_refusal.code
   where id = 1;
end;
$$;

-- Records an attempt that changed nothing (codewrx unreachable, busy, or its answer failed the checks).
create or replace function codewrx_private.note_pass_attempt(ok boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update codewrx_private.pass
     set last_attempt_at = now(),
         last_attempt_ok = coalesce(note_pass_attempt.ok, false)
   where id = 1;
$$;

-- ── Developer reports and upkeep ───────────────────────────────────────────────────────────────────────

-- The panel's view of one game. Later kit files replace it with more counts.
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
    'lastPaymentMessage', null
  );
$$;

-- Deletes one game's player data from a fixed list of tables, skipping those a later kit file has not made
-- yet (D62). Never cascades from `games`: payment records stay, and so does the `games` row (the ID stays
-- taken). Answers `{ "<table>": <rows deleted> }` for every table that exists.
create or replace function codewrx_private.delete_game_data(game_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  table_name text;
  deleted_rows bigint;
  report jsonb := '{}'::jsonb;
  plain_tables constant text[] := array[
    'player_game_data', 'invite_entries', 'saves', 'scores', 'hidden_players', 'board_seasons', 'boards',
    'score_keys'
  ];
  late_tables constant text[] := array['checkouts', 'unmatched_orders', 'payment_status'];
begin
  foreach table_name in array plain_tables loop
    if to_regclass('codewrx_private.' || table_name) is not null then
      execute format('delete from codewrx_private.%I where game_id = $1', table_name) using delete_game_data.game_id;
      get diagnostics deleted_rows = row_count;
      report := report || jsonb_build_object(table_name, deleted_rows);
    end if;
  end loop;

  -- Only products never sold go, with their contents; a sold product is part of the payment records.
  if to_regclass('codewrx_private.product_contents') is not null and to_regclass('codewrx_private.products') is not null then
    execute 'delete from codewrx_private.product_contents as content
              where content.game_id = $1
                and content.product_id in (select product.product_id from codewrx_private.products as product
                                            where product.game_id = $1 and not product.ever_sold)'
      using delete_game_data.game_id;
    get diagnostics deleted_rows = row_count;
    report := report || jsonb_build_object('product_contents', deleted_rows);
  end if;

  if to_regclass('codewrx_private.products') is not null then
    execute 'delete from codewrx_private.products where game_id = $1 and not ever_sold' using delete_game_data.game_id;
    get diagnostics deleted_rows = row_count;
    report := report || jsonb_build_object('products', deleted_rows);
  end if;

  foreach table_name in array late_tables loop
    if to_regclass('codewrx_private.' || table_name) is not null then
      execute format('delete from codewrx_private.%I where game_id = $1', table_name) using delete_game_data.game_id;
      get diagnostics deleted_rows = row_count;
      report := report || jsonb_build_object(table_name, deleted_rows);
    end if;
  end loop;

  return report;
end;
$$;

-- ── Player calls (`codewrx`) ───────────────────────────────────────────────────────────────────────────

-- The kit version installed, for the Discord Game Client's `services()`.
create or replace function codewrx.kit_version()
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select info.version from codewrx_private.kit_info as info where info.id = 1;
$$;

-- Which parts of the backend a game can use right now. A part whose kit file is not installed is `false`.
create or replace function codewrx.game_services(game_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with game as (
    select exists (select 1 from codewrx_private.games as known where known.game_id = game_services.game_id) as is_set_up
  )
  select jsonb_build_object(
    'signIn', game.is_set_up,
    'access', true,
    'profiles', true,
    'saves', game.is_set_up and to_regclass('codewrx_private.saves') is not null,
    'leaderboards', game.is_set_up and to_regclass('codewrx_private.boards') is not null,
    'shop', game.is_set_up and to_regclass('codewrx_private.products') is not null,
    'online', exists (select 1 from codewrx_private.pass as pass where pass.id = 1 and pass.valid_until > now())
  )
  from game;
$$;

-- The caller's profile and their data for one game.
create or replace function codewrx.read_profile(game_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_play(game_id);
  profile jsonb;
begin
  select jsonb_build_object(
           'playerId', 'discord:' || player.discord_id,
           'discordId', player.discord_id,
           'username', player.username,
           'displayName', player.display_name,
           'avatarUrl', player.avatar_url,
           'gameData', coalesce(stored.data, '{}'::jsonb),
           'updatedAt', stored.updated_at)
    into profile
    from codewrx_private.players as player
    left join codewrx_private.player_game_data as stored
      on stored.user_id = player.user_id and stored.game_id = read_profile.game_id
   where player.user_id = caller_id;

  if profile is null then
    raise exception using message = 'sign_in_required', errcode = 'P0001';
  end if;

  return profile;
end;
$$;

-- Replaces the caller's data for one game (at most 16384 bytes of JSON).
create or replace function codewrx.write_game_data(game_id text, data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_play(game_id);
  maximum_bytes constant int := 16384;
  stored_at timestamptz := now();
begin
  if octet_length(coalesce(data, '{}'::jsonb)::text) > maximum_bytes then
    raise exception using message = 'limit_reached', errcode = 'P0001';
  end if;

  insert into codewrx_private.player_game_data (game_id, user_id, data, updated_at)
  values (write_game_data.game_id, caller_id, coalesce(data, '{}'::jsonb), stored_at)
  on conflict on constraint player_game_data_pkey do update
    set data = excluded.data, updated_at = excluded.updated_at;

  return jsonb_build_object('updatedAt', stored_at);
end;
$$;

-- Erases the caller from every game: saves, game data, scores and invite locks go, orders are anonymised,
-- the player row is deleted. Works while the backend is offline (D58); `/account/delete` then deletes the
-- account itself.
create or replace function codewrx.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_player();
  caller_discord_id text;
begin
  select player.discord_id into caller_discord_id
    from codewrx_private.players as player
   where player.user_id = caller_id;

  if to_regclass('codewrx_private.saves') is not null then
    execute 'delete from codewrx_private.saves where user_id = $1' using caller_id;
  end if;

  delete from codewrx_private.player_game_data where user_id = caller_id;

  if to_regclass('codewrx_private.scores') is not null then
    execute 'delete from codewrx_private.scores where user_id = $1 or discord_id = $2' using caller_id, caller_discord_id;
  end if;

  if to_regclass('codewrx_private.invite_entries') is not null and caller_discord_id is not null then
    execute 'update codewrx_private.invite_entries set discord_id = null, first_sign_in_at = null where discord_id = $1'
      using caller_discord_id;
  end if;

  if to_regclass('codewrx_private.orders') is not null then
    execute 'update codewrx_private.orders set user_id = null, discord_id = ''deleted''
              where user_id = $1 or discord_id = $2'
      using caller_id, caller_discord_id;
  end if;

  delete from codewrx_private.players where user_id = caller_id;
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────────────────────────────────────────────
revoke all on all tables in schema codewrx_private from public, anon, authenticated;
grant all on all tables in schema codewrx_private to service_role;

revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;

grant usage on schema codewrx_private to supabase_auth_admin;
grant execute on function codewrx_private.custom_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function codewrx_private.custom_access_token_hook(jsonb) from authenticated, anon, public;

revoke execute on function codewrx.kit_version() from public;
revoke execute on function codewrx.game_services(text) from public;
revoke execute on function codewrx.read_profile(text) from public;
revoke execute on function codewrx.write_game_data(text, jsonb) from public;
revoke execute on function codewrx.delete_my_account() from public;
grant execute on function codewrx.kit_version() to anon, authenticated, service_role;
grant execute on function codewrx.game_services(text) to anon, authenticated, service_role;
grant execute on function codewrx.read_profile(text) to anon, authenticated, service_role;
grant execute on function codewrx.write_game_data(text, jsonb) to anon, authenticated, service_role;
grant execute on function codewrx.delete_my_account() to anon, authenticated, service_role;
