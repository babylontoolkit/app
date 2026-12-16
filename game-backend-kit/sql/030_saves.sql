-- codewrx Game Backend kit — 030: cloud saves and the panel's Players section (D45, D58, D62).
--
-- Each player has their own named slots per game in `codewrx_private.saves`; nobody else can read them. Every
-- slot carries a `revision`: a write names the revision it read (`expected_revision`, `null` for a new slot),
-- and a stale write is refused with `save_conflict` and the stored copy, so two devices never silently
-- overwrite each other. Each game's `max_save_slots` and `max_save_bytes` (in `codewrx_private.games`) limit it.
--
-- Player calls start with `codewrx_private.require_play(game_id)`: online, allowed by the game's play mode,
-- signed in. Errors: `backend_offline`, `sign_in_required`, `not_on_invite_list`, `not_found`,
-- `invalid_request`, `limit_reached`, `save_conflict` (its `detail` is `{ "stored": <slot or null> }` as JSON).
--
-- 🔴 Safe to run again, and again: `create … if not exists`, `create or replace`. Nothing here resets a save.

-- ── Table ──────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists codewrx_private.saves (
  game_id text not null references codewrx_private.games on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  slot text not null check (slot ~ '^[A-Za-z0-9_-]{1,64}$'),
  data jsonb not null,
  size_bytes int not null,
  revision bigint not null default 1,
  updated_at timestamptz default now(),
  primary key (game_id, user_id, slot)
);

alter table codewrx_private.saves enable row level security;

-- ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────

-- A slot name as the table allows it (letters, digits, `_` and `-`, 1–64 characters), or `invalid_request`.
create or replace function codewrx_private.require_slot_name(slot text)
returns text
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if slot is null or slot !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  return slot;
end;
$$;

-- One slot as the Discord Game Client reads it (`SaveSlot`): `{ slot, data, revision, updatedAt }`.
create or replace function codewrx_private.save_slot_answer(stored codewrx_private.saves)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'slot', stored.slot,
    'data', stored.data,
    'revision', stored.revision,
    'updatedAt', stored.updated_at
  );
$$;

-- Refuses a stale write: `save_conflict`, with the stored slot (or `null` when it is gone) in the detail.
create or replace function codewrx_private.raise_save_conflict(stored codewrx_private.saves)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stored_answer jsonb := case when stored.slot is null then null else codewrx_private.save_slot_answer(stored) end;
begin
  raise exception using
    message = 'save_conflict',
    errcode = 'P0001',
    detail = jsonb_build_object('stored', stored_answer)::text;
end;
$$;

-- ── Player calls (`codewrx`) ───────────────────────────────────────────────────────────────────────────

-- Writes one of the caller's slots and answers it with its new revision. `expected_revision` is the revision
-- the caller last read, or `null` for a slot it believes is new; anything else refuses with `save_conflict`
-- and the stored copy, so a write never overwrites a newer save it has not seen.
create or replace function codewrx.save_write(game_id text, slot text, data jsonb, expected_revision bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_play(game_id);
  slot_name text := codewrx_private.require_slot_name(slot);
  data_size int;
  maximum_slots int;
  maximum_bytes int;
  stored codewrx_private.saves%rowtype;
  written codewrx_private.saves%rowtype;
begin
  if data is null then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  select game.max_save_slots, game.max_save_bytes
    into maximum_slots, maximum_bytes
    from codewrx_private.games as game
   where game.game_id = save_write.game_id;

  data_size := octet_length(save_write.data::text);
  if data_size > maximum_bytes then
    raise exception using message = 'limit_reached', errcode = 'P0001';
  end if;

  -- One writer per player and game at a time, so the slot count and the revision check cannot race.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(save_write.game_id || ':' || caller_id::text, 0));

  select * into stored
    from codewrx_private.saves as saved
   where saved.game_id = save_write.game_id and saved.user_id = caller_id and saved.slot = slot_name;

  if not found then
    -- A revision for a slot that is not there: it was deleted on another device.
    if expected_revision is not null then
      perform codewrx_private.raise_save_conflict(null);
    end if;

    if (select count(*) from codewrx_private.saves as saved
         where saved.game_id = save_write.game_id and saved.user_id = caller_id) >= maximum_slots then
      raise exception using message = 'limit_reached', errcode = 'P0001';
    end if;

    insert into codewrx_private.saves (game_id, user_id, slot, data, size_bytes)
    values (save_write.game_id, caller_id, slot_name, save_write.data, data_size)
    returning * into written;

    return codewrx_private.save_slot_answer(written);
  end if;

  if expected_revision is null or expected_revision <> stored.revision then
    perform codewrx_private.raise_save_conflict(stored);
  end if;

  update codewrx_private.saves as saved
     set data = save_write.data,
         size_bytes = data_size,
         revision = saved.revision + 1,
         updated_at = now()
   where saved.game_id = save_write.game_id and saved.user_id = caller_id and saved.slot = slot_name
  returning * into written;

  return codewrx_private.save_slot_answer(written);
end;
$$;

-- One of the caller's slots (`SaveSlot`), or `not_found`. Another player's slot of the same name is never read.
create or replace function codewrx.save_read(game_id text, slot text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_play(game_id);
  slot_name text := codewrx_private.require_slot_name(slot);
  stored codewrx_private.saves%rowtype;
begin
  select * into stored
    from codewrx_private.saves as saved
   where saved.game_id = save_read.game_id and saved.user_id = caller_id and saved.slot = slot_name;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return codewrx_private.save_slot_answer(stored);
end;
$$;

-- The caller's slots in one game, by name, without their data: `[{ slot, revision, updatedAt, sizeBytes }]`.
create or replace function codewrx.save_list(game_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_play(game_id);
begin
  return coalesce(
    (select jsonb_agg(
              jsonb_build_object(
                'slot', saved.slot,
                'revision', saved.revision,
                'updatedAt', saved.updated_at,
                'sizeBytes', saved.size_bytes)
              order by saved.slot)
       from codewrx_private.saves as saved
      where saved.game_id = save_list.game_id and saved.user_id = caller_id),
    '[]'::jsonb);
end;
$$;

-- Deletes one of the caller's slots. Answers `{ removed }`; removing a slot that is not there is not an error.
create or replace function codewrx.save_delete(game_id text, slot text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := codewrx_private.require_play(game_id);
  slot_name text := codewrx_private.require_slot_name(slot);
begin
  delete from codewrx_private.saves as saved
   where saved.game_id = save_delete.game_id and saved.user_id = caller_id and saved.slot = slot_name;

  return jsonb_build_object('removed', found);
end;
$$;

-- ── Panel service functions ────────────────────────────────────────────────────────────────────────────

-- Sets one game's save limits: 1–100 slots per player, 1 KB–1 MB per slot. Existing saves are kept; a slot
-- over a lowered size limit is refused at its next write. Answers `{ maxSaveSlots, maxSaveBytes }`.
create or replace function codewrx_private.set_save_limits(game_id text, max_slots int, max_bytes int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  fewest_slots constant int := 1;
  most_slots constant int := 100;
  fewest_bytes constant int := 1024;
  most_bytes constant int := 1048576;
begin
  if max_slots is null or max_slots not between fewest_slots and most_slots
     or max_bytes is null or max_bytes not between fewest_bytes and most_bytes then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  perform codewrx_private.require_game(set_save_limits.game_id);

  update codewrx_private.games as game
     set max_save_slots = set_save_limits.max_slots, max_save_bytes = set_save_limits.max_bytes
   where game.game_id = set_save_limits.game_id;

  return jsonb_build_object('maxSaveSlots', set_save_limits.max_slots, 'maxSaveBytes', set_save_limits.max_bytes);
end;
$$;

-- One page (50, from page 1) of one game's players: everyone with game data, a save, a score or a locked
-- Discord Invite Only entry in it, most recently active first. `search` matches the Discord id, username or
-- display name. Answers `{ players: [{ discordId, username, displayName, firstSeen, lastSeen, saves, scores,
-- purchases }], total }`; `firstSeen` is the account's first sign-in to the Supabase project, `purchases` is
-- `null` until the shop's kit file replaces this function.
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

  -- Scores arrive with a later kit file; until then every player has none.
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
             greatest(save_counts.last_at, score_counts.last_at, game_data.last_at, invited.last_at) as last_seen
        from codewrx_private.players as player
        left join save_counts on save_counts.user_id = player.user_id
        left join score_counts on score_counts.user_id = player.user_id
        left join game_data on game_data.user_id = player.user_id
        left join invited on invited.user_id = player.user_id
       where (save_counts.user_id is not null or score_counts.user_id is not null
              or game_data.user_id is not null or invited.user_id is not null)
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
                    'purchases', null)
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

-- Removes one player's data from one game: their saves, game data and scores. Their account, their entry on
-- the Discord Invite Only list and their payment records stay. Answers `{ "<table>": <rows deleted> }`.
create or replace function codewrx_private.delete_player_data(game_id text, discord_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_user_id uuid;
  deleted_rows bigint;
  report jsonb := '{}'::jsonb;
begin
  if discord_id is null or discord_id !~ '^[0-9]{1,25}$' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  perform codewrx_private.require_game(delete_player_data.game_id);

  target_user_id := coalesce(
    (select player.user_id from codewrx_private.players as player where player.discord_id = delete_player_data.discord_id),
    codewrx_private.user_id_for_discord(delete_player_data.discord_id)
  );

  delete from codewrx_private.saves as saved
   where saved.game_id = delete_player_data.game_id and saved.user_id = target_user_id;
  get diagnostics deleted_rows = row_count;
  report := report || jsonb_build_object('saves', deleted_rows);

  delete from codewrx_private.player_game_data as stored
   where stored.game_id = delete_player_data.game_id and stored.user_id = target_user_id;
  get diagnostics deleted_rows = row_count;
  report := report || jsonb_build_object('player_game_data', deleted_rows);

  -- Imported scores may have no account yet, so scores also go by Discord id.
  if to_regclass('codewrx_private.scores') is not null then
    execute 'delete from codewrx_private.scores where game_id = $1 and (user_id = $2 or discord_id = $3)'
      using delete_player_data.game_id, target_user_id, delete_player_data.discord_id;
    get diagnostics deleted_rows = row_count;
    report := report || jsonb_build_object('scores', deleted_rows);
  end if;

  return report;
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────────────────────────────────────────────
revoke all on codewrx_private.saves from public, anon, authenticated;
grant all on codewrx_private.saves to service_role;

revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;

revoke execute on function codewrx.save_write(text, text, jsonb, bigint) from public;
revoke execute on function codewrx.save_read(text, text) from public;
revoke execute on function codewrx.save_list(text) from public;
revoke execute on function codewrx.save_delete(text, text) from public;
grant execute on function codewrx.save_write(text, text, jsonb, bigint) to anon, authenticated, service_role;
grant execute on function codewrx.save_read(text, text) to anon, authenticated, service_role;
grant execute on function codewrx.save_list(text) to anon, authenticated, service_role;
grant execute on function codewrx.save_delete(text, text) to anon, authenticated, service_role;
