-- codewrx Game Backend kit — 020: who can play (D11–D13, D33, D57, D58).
--
-- Each game has one play mode (`codewrx_private.games.play_mode`):
--   `anyone`              — everyone plays; sign-in only for what needs an account (the default).
--   `discord_player`      — every signed-in Discord account plays.
--   `discord_invite_only` — only Discord accounts on this game's own list play.
--
-- `codewrx.can_play(game_id)` answers `{ allowed, mode, reason, tried_username }` and never raises for a
-- refusal; `codewrx_private.require_play(game_id)` (replaced here) raises the same reason, so every player call
-- that goes through it holds the mode in the database. A list that cannot be checked refuses (D13).
--
-- 🔴 Safe to run again, and again: `create … if not exists`, `create or replace`. Nothing here resets a list
-- entry, a lock or a game's mode.

-- ── The Discord Invite Only list ───────────────────────────────────────────────────────────────────────

-- One list per game. The first sign-in of the listed username locks the entry to that Discord account
-- (`discord_id`); from then on the account matches whatever its username is, and nobody else matches it.
create table if not exists codewrx_private.invite_entries (
  game_id text not null references codewrx_private.games on delete cascade,
  username text not null check (length(username) between 1 and 32),
  note text not null default '',
  discord_id text,
  added_at timestamptz default now(),
  first_sign_in_at timestamptz,
  primary key (game_id, username),
  unique (game_id, discord_id)
);

alter table codewrx_private.invite_entries enable row level security;

-- A Discord username as the list keeps it, the way the game server's `normalizeDiscordUsername` does:
-- whitespace removed, a leading `@` and an old `#1234` discriminator dropped, lower case, at most 32 characters.
create or replace function codewrx_private.normalize_discord_username(value text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select left(
    lower(
      regexp_replace(
        regexp_replace(regexp_replace(coalesce(value, ''), '\s+', '', 'g'), '^@', ''),
        '#[0-9]{4}$', '')),
    32);
$$;

-- ── Who can play ───────────────────────────────────────────────────────────────────────────────────────

-- The play answer the Discord Game Client reads (snake_case keys, every key always present).
create or replace function codewrx_private.play_answer(
  allowed boolean,
  mode text,
  reason text default null,
  tried_username text default null
)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'allowed', play_answer.allowed,
    'mode', play_answer.mode,
    'reason', play_answer.reason,
    'tried_username', play_answer.tried_username
  );
$$;

-- Whether the signed-in Discord player is on one game's Discord Invite Only list. A matching entry not yet
-- locked is locked to them now — unless the transaction is read-only (PostgREST runs `stable` calls that way),
-- where the entry is let through and the next writing call locks it.
create or replace function codewrx_private.invite_list_answer(game_id text, discord_id text, username text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invite_only constant text := 'discord_invite_only';
  entry codewrx_private.invite_entries%rowtype;
begin
  if exists (select 1 from codewrx_private.invite_entries as locked
              where locked.game_id = invite_list_answer.game_id and locked.discord_id = invite_list_answer.discord_id) then
    return codewrx_private.play_answer(true, invite_only);
  end if;

  select * into entry
    from codewrx_private.invite_entries as listed
   where listed.game_id = invite_list_answer.game_id
     and listed.username = invite_list_answer.username
     and invite_list_answer.username <> '';

  -- Not listed, or listed but locked to another account (someone took a renamed player's old name).
  if not found or entry.discord_id is not null then
    return codewrx_private.play_answer(false, invite_only, 'not_on_invite_list', nullif(invite_list_answer.username, ''));
  end if;

  if current_setting('transaction_read_only') = 'on' then
    return codewrx_private.play_answer(true, invite_only);
  end if;

  -- `discord_id is null` again: of two first sign-ins racing for one entry, only one locks it.
  update codewrx_private.invite_entries as listed
     set discord_id = invite_list_answer.discord_id,
         first_sign_in_at = now()
   where listed.game_id = invite_list_answer.game_id
     and listed.username = entry.username
     and listed.discord_id is null;

  if not found then
    return codewrx_private.play_answer(false, invite_only, 'not_on_invite_list', invite_list_answer.username);
  end if;

  return codewrx_private.play_answer(true, invite_only);
end;
$$;

-- May the caller play this game? `{ allowed, mode, reason, tried_username }`; never raises for a refusal.
-- Reasons: `backend_offline`, `not_found`, `sign_in_required` (only in the two sign-in modes; an account with
-- no Discord player record counts as not signed in with Discord), `not_on_invite_list` (with the username tried).
create or replace function codewrx.can_play(game_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  mode text;
  caller_id uuid := auth.uid();
  caller codewrx_private.players%rowtype;
begin
  select game.play_mode into mode from codewrx_private.games as game where game.game_id = can_play.game_id;

  -- Offline first: a list that cannot be vouched for refuses (D13); `mode` lets an Anyone game play offline.
  if not exists (select 1 from codewrx_private.pass where id = 1 and valid_until > now()) then
    return codewrx_private.play_answer(false, mode, 'backend_offline');
  end if;

  if mode is null then
    return codewrx_private.play_answer(false, null, 'not_found');
  end if;

  if mode = 'anyone' then
    return codewrx_private.play_answer(true, mode);
  end if;

  select * into caller from codewrx_private.players as player where player.user_id = caller_id;

  if caller_id is null or not found then
    return codewrx_private.play_answer(false, mode, 'sign_in_required');
  end if;

  if mode = 'discord_player' then
    return codewrx_private.play_answer(true, mode);
  end if;

  return codewrx_private.invite_list_answer(can_play.game_id, caller.discord_id, caller.username);
end;
$$;

-- Online, allowed by the game's play mode, and signed in: the caller's account id, or the refusal raised as
-- its code. In an Anyone game the player calls still need a sign-in, so `require_player` runs last.
create or replace function codewrx_private.require_play(game_id text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  answer jsonb;
begin
  perform codewrx_private.require_online();
  answer := codewrx.can_play(require_play.game_id);

  if not (answer ->> 'allowed')::boolean then
    raise exception using message = answer ->> 'reason', errcode = 'P0001';
  end if;

  return codewrx_private.require_player();
end;
$$;

-- ── Panel service functions ────────────────────────────────────────────────────────────────────────────

-- Raises `not_found` unless the game exists.
create or replace function codewrx_private.require_game(game_id text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from codewrx_private.games as game where game.game_id = require_game.game_id) then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;
end;
$$;

-- A list username from the panel, normalised; `invalid_request` when nothing is left of it.
create or replace function codewrx_private.require_invite_username(username text)
returns text
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  normalized text := codewrx_private.normalize_discord_username(username);
begin
  if normalized = '' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  return normalized;
end;
$$;

-- Sets a game's play mode; takes effect at the next player call. Answers `{ mode, listSize }` so the panel can
-- warn that an empty Discord Invite Only list lets nobody in. The list is kept whatever the mode.
create or replace function codewrx_private.set_play_mode(game_id text, mode text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if mode is null or mode not in ('anyone', 'discord_player', 'discord_invite_only') then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  perform codewrx_private.require_game(set_play_mode.game_id);

  update codewrx_private.games as game set play_mode = set_play_mode.mode where game.game_id = set_play_mode.game_id;

  return jsonb_build_object(
    'mode', set_play_mode.mode,
    'listSize', (select count(*) from codewrx_private.invite_entries as listed
                  where listed.game_id = set_play_mode.game_id)
  );
end;
$$;

-- One game's list, by username: `[{ username, note, discordId, addedAt, firstSignInAt }]`.
create or replace function codewrx_private.invite_list(game_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform codewrx_private.require_game(invite_list.game_id);

  return coalesce(
    (select jsonb_agg(
              jsonb_build_object(
                'username', listed.username,
                'note', listed.note,
                'discordId', listed.discord_id,
                'addedAt', listed.added_at,
                'firstSignInAt', listed.first_sign_in_at)
              order by listed.username)
       from codewrx_private.invite_entries as listed
      where listed.game_id = invite_list.game_id),
    '[]'::jsonb);
end;
$$;

-- Adds a username to one game's list, or changes the note of one already there (its lock is kept).
-- Answers the entry as `invite_list` shows it.
create or replace function codewrx_private.invite_add(game_id text, username text, note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  maximum_note_length constant int := 500;
  normalized text := codewrx_private.require_invite_username(username);
  stored codewrx_private.invite_entries%rowtype;
begin
  if length(coalesce(note, '')) > maximum_note_length then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  perform codewrx_private.require_game(invite_add.game_id);

  insert into codewrx_private.invite_entries (game_id, username, note)
  values (invite_add.game_id, normalized, coalesce(invite_add.note, ''))
  on conflict on constraint invite_entries_pkey do update set note = excluded.note
  returning * into stored;

  return jsonb_build_object(
    'username', stored.username,
    'note', stored.note,
    'discordId', stored.discord_id,
    'addedAt', stored.added_at,
    'firstSignInAt', stored.first_sign_in_at
  );
end;
$$;

-- Takes a username off one game's list; its player is refused at their next call. Answers `{ removed }`.
create or replace function codewrx_private.invite_remove(game_id text, username text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized text := codewrx_private.require_invite_username(username);
begin
  perform codewrx_private.require_game(invite_remove.game_id);

  delete from codewrx_private.invite_entries as listed
   where listed.game_id = invite_remove.game_id and listed.username = normalized;

  return jsonb_build_object('removed', found);
end;
$$;

-- Frees an entry from the account it locked to, so the next sign-in with the username locks it again.
-- Answers `{ freed }`.
create or replace function codewrx_private.invite_free(game_id text, username text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized text := codewrx_private.require_invite_username(username);
begin
  perform codewrx_private.require_game(invite_free.game_id);

  update codewrx_private.invite_entries as listed
     set discord_id = null, first_sign_in_at = null
   where listed.game_id = invite_free.game_id
     and listed.username = normalized
     and listed.discord_id is not null;

  return jsonb_build_object('freed', found);
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────────────────────────────────────────────
revoke all on codewrx_private.invite_entries from public, anon, authenticated;
grant all on codewrx_private.invite_entries to service_role;

revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;

revoke execute on function codewrx.can_play(text) from public;
grant execute on function codewrx.can_play(text) to anon, authenticated, service_role;
