-- CODEWRX Player Services store (codewrx-player-services D12, D13, D15, D17). Runs AFTER the kit's SQL files, on
-- the CODEWRX-owned store project only. Never listed in KIT_SQL_FILES: a developer's backend never gets it.

create table if not exists codewrx_private.platform_info (
  id int primary key default 1 check (id = 1),
  version int not null
);
insert into codewrx_private.platform_info (id, version) values (1, 1)
on conflict (id) do update set version = excluded.version;

-- Which players agreed to tell which game who they are (spec D6).
create table if not exists codewrx_private.platform_consents (
  game_id text not null references codewrx_private.games on delete cascade,
  discord_id text not null,
  agreed_at timestamptz not null default now(),
  primary key (game_id, discord_id)
);

-- One sign-in on its way: at Discord, at the question, holding a code, or done. Hashes only (D17).
create table if not exists codewrx_private.platform_sign_ins (
  sign_in_hash text primary key,
  game_id text not null references codewrx_private.games on delete cascade,
  return_to text not null,
  client_state text not null,
  challenge text not null,
  stage text not null default 'discord' check (stage in ('discord', 'question', 'code', 'done')),
  discord_id text,
  question_hash text unique,
  code_hash text unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- What a game's page holds, by the SHA-256 of the token (D15).
create table if not exists codewrx_private.platform_sessions (
  token_hash text primary key,
  game_id text not null references codewrx_private.games on delete cascade,
  discord_id text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists platform_sessions_by_player on codewrx_private.platform_sessions (game_id, discord_id);

alter table codewrx_private.platform_info enable row level security;
alter table codewrx_private.platform_consents enable row level security;
alter table codewrx_private.platform_sign_ins enable row level security;
alter table codewrx_private.platform_sessions enable row level security;

-- The store is CODEWRX's own: the plan rule is applied per owner in the app (D16), so the store is always online.
update codewrx_private.pass set valid_until = 'infinity', state = 'active', received_at = now() where id = 1;

-- The store's overlay version, for the operator script's `check`.
create or replace function codewrx_private.platform_store_version()
returns int language sql stable security definer set search_path = '' as $$
  select info.version from codewrx_private.platform_info as info where info.id = 1;
$$;

-- Makes the game on its first call, with its first board. Answers `{ "created": <boolean> }`.
create or replace function codewrx_private.platform_ensure_game(game_id text, name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  inserted_rows bigint;
begin
  insert into codewrx_private.games (game_id, name)
  values (platform_ensure_game.game_id, left(coalesce(nullif(trim(platform_ensure_game.name), ''), 'Untitled game'), 80))
  on conflict on constraint games_pkey do nothing;
  get diagnostics inserted_rows = row_count;

  if inserted_rows = 1 then
    perform codewrx_private.board_save(
      platform_ensure_game.game_id,
      jsonb_build_object('boardId', 'high-scores', 'name', 'High scores', 'kind', 'casual'));
  end if;

  return jsonb_build_object('created', inserted_rows = 1);
end;
$$;

-- Keeps what Discord said about a player, the way the kit's access-token hook writes it.
create or replace function codewrx_private.platform_record_player(
  user_id uuid, discord_id text, username text, display_name text, avatar_url text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into codewrx_private.players (user_id, discord_id, username, display_name, avatar_url)
  values (platform_record_player.user_id, platform_record_player.discord_id,
          left(lower(trim(coalesce(platform_record_player.username, ''))), 32),
          coalesce(nullif(platform_record_player.display_name, ''), 'Player'), platform_record_player.avatar_url)
  on conflict on constraint players_pkey do update
    set username = excluded.username, display_name = excluded.display_name, avatar_url = excluded.avatar_url;
end;
$$;

-- Makes the rest of this transaction run as one player, so the kit's own player functions apply to them (D13).
create or replace function codewrx_private.platform_act_as(discord_id text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  player_user_id uuid;
begin
  select player.user_id into player_user_id
    from codewrx_private.players as player where player.discord_id = platform_act_as.discord_id;

  if player_user_id is null then
    raise exception using message = 'sign_in_required', errcode = 'P0001';
  end if;

  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', player_user_id, 'role', 'authenticated', 'codewrx_player', 'discord:' || platform_act_as.discord_id)::text, true);

  return player_user_id;
end;
$$;

create or replace function codewrx_private.platform_post_score(
  game_id text, discord_id text, board_id text, score numeric, metadata jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform codewrx_private.platform_act_as(platform_post_score.discord_id);
  return codewrx.post_score(platform_post_score.game_id, platform_post_score.board_id,
                            platform_post_score.score, platform_post_score.metadata);
end;
$$;

create or replace function codewrx_private.platform_scores_around(game_id text, discord_id text, board_id text, "window" int)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform codewrx_private.platform_act_as(platform_scores_around.discord_id);
  return codewrx.scores_around_me(platform_scores_around.game_id, platform_scores_around.board_id, platform_scores_around."window");
end;
$$;

create or replace function codewrx_private.platform_my_score(game_id text, discord_id text, board_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform codewrx_private.platform_act_as(platform_my_score.discord_id);
  return codewrx.my_score(platform_my_score.game_id, platform_my_score.board_id);
end;
$$;

-- Saves a simple board: Casual, never reset (the store runs no schedule), at most 5 that are not archived (spec D8).
create or replace function codewrx_private.platform_save_board(game_id text, board jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  most_simple_boards constant int := 5;
  is_new_board boolean;
begin
  if coalesce(board ->> 'kind', 'casual') <> 'casual' then
    raise exception using message = 'competitive_board', errcode = 'P0001';
  end if;

  is_new_board := not exists (
    select 1 from codewrx_private.boards as existing
     where existing.game_id = platform_save_board.game_id and existing.board_id = board ->> 'boardId');

  if is_new_board and (select count(*) from codewrx_private.boards as existing
                        where existing.game_id = platform_save_board.game_id
                          and existing.visibility <> 'archived') >= most_simple_boards then
    raise exception using message = 'limit_reached', errcode = 'P0001';
  end if;

  return codewrx_private.board_save(
    platform_save_board.game_id, board || jsonb_build_object('kind', 'casual', 'reset', 'never'));
end;
$$;

-- Shows, hides or archives a simple board. Bringing an archived board back counts against the 5.
create or replace function codewrx_private.platform_set_board_visibility(game_id text, board_id text, visibility text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  most_simple_boards constant int := 5;
  is_archived boolean;
begin
  select existing.visibility = 'archived' into is_archived
    from codewrx_private.boards as existing
   where existing.game_id = platform_set_board_visibility.game_id
     and existing.board_id = platform_set_board_visibility.board_id;

  if coalesce(is_archived, false) and platform_set_board_visibility.visibility <> 'archived'
     and (select count(*) from codewrx_private.boards as existing
           where existing.game_id = platform_set_board_visibility.game_id
             and existing.visibility <> 'archived') >= most_simple_boards then
    raise exception using message = 'limit_reached', errcode = 'P0001';
  end if;

  return codewrx_private.board_set_visibility(
    platform_set_board_visibility.game_id, platform_set_board_visibility.board_id,
    platform_set_board_visibility.visibility);
end;
$$;

-- Removes one live score of one game. The kit's score_remove takes no game, and the store keeps every game's
-- scores under one id sequence, so the score is found through its own game first.
create or replace function codewrx_private.platform_remove_score(game_id text, score_id bigint, reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform codewrx_private.score_remove(entry.id, platform_remove_score.reason)
     from codewrx_private.scores as entry
    where entry.id = platform_remove_score.score_id and entry.game_id = platform_remove_score.game_id
      and entry.removed_at is null;

  if not found then
    raise exception using message = 'score_missing', errcode = 'P0001';
  end if;

  return jsonb_build_object('removed', true);
end;
$$;

create or replace function codewrx_private.platform_begin_sign_in(
  sign_in_hash text, game_id text, return_to text, client_state text, challenge text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from codewrx_private.platform_sign_ins as old where old.expires_at < now() - interval '1 day';

  insert into codewrx_private.platform_sign_ins (sign_in_hash, game_id, return_to, client_state, challenge, expires_at)
  values (platform_begin_sign_in.sign_in_hash, platform_begin_sign_in.game_id, platform_begin_sign_in.return_to,
          platform_begin_sign_in.client_state, platform_begin_sign_in.challenge, now() + interval '10 minutes');
end;
$$;

create or replace function codewrx_private.platform_sign_in_at_discord(sign_in_hash text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  pending codewrx_private.platform_sign_ins;
begin
  select * into pending from codewrx_private.platform_sign_ins as waiting
   where waiting.sign_in_hash = platform_sign_in_at_discord.sign_in_hash
     and waiting.stage = 'discord' and waiting.expires_at > now();

  if not found then
    raise exception using message = 'sign_in_expired', errcode = 'P0001';
  end if;

  return jsonb_build_object('gameId', pending.game_id, 'returnTo', pending.return_to, 'clientState', pending.client_state);
end;
$$;

create or replace function codewrx_private.platform_identify_sign_in(sign_in_hash text, discord_id text, question_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pending codewrx_private.platform_sign_ins;
begin
  update codewrx_private.platform_sign_ins as waiting
     set stage = 'question', discord_id = platform_identify_sign_in.discord_id,
         question_hash = platform_identify_sign_in.question_hash
   where waiting.sign_in_hash = platform_identify_sign_in.sign_in_hash
     and waiting.stage = 'discord' and waiting.expires_at > now()
  returning * into pending;

  if not found then
    raise exception using message = 'sign_in_expired', errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'gameId', pending.game_id, 'returnTo', pending.return_to, 'clientState', pending.client_state,
    'hasAgreed', exists (select 1 from codewrx_private.platform_consents as consent
                          where consent.game_id = pending.game_id and consent.discord_id = pending.discord_id));
end;
$$;

create or replace function codewrx_private.platform_question(question_hash text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  select jsonb_build_object('gameId', waiting.game_id, 'returnTo', waiting.return_to,
                            'displayName', player.display_name, 'avatarUrl', player.avatar_url)
    into answer
    from codewrx_private.platform_sign_ins as waiting
    join codewrx_private.players as player on player.discord_id = waiting.discord_id
   where waiting.question_hash = platform_question.question_hash
     and waiting.stage = 'question' and waiting.expires_at > now();

  if answer is null then
    raise exception using message = 'sign_in_expired', errcode = 'P0001';
  end if;

  return answer;
end;
$$;

create or replace function codewrx_private.platform_finish_sign_in(question_hash text, agreed boolean, code_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pending codewrx_private.platform_sign_ins;
begin
  select * into pending from codewrx_private.platform_sign_ins as waiting
   where waiting.question_hash = platform_finish_sign_in.question_hash
     and waiting.stage = 'question' and waiting.expires_at > now()
   for update;

  if not found then
    raise exception using message = 'sign_in_expired', errcode = 'P0001';
  end if;

  if agreed then
    insert into codewrx_private.platform_consents (game_id, discord_id) values (pending.game_id, pending.discord_id)
    on conflict on constraint platform_consents_pkey do nothing;

    update codewrx_private.platform_sign_ins as waiting
       set stage = 'code', code_hash = platform_finish_sign_in.code_hash, expires_at = now() + interval '2 minutes'
     where waiting.sign_in_hash = pending.sign_in_hash;
  else
    update codewrx_private.platform_sign_ins as waiting set stage = 'done' where waiting.sign_in_hash = pending.sign_in_hash;
  end if;

  return jsonb_build_object('returnTo', pending.return_to, 'clientState', pending.client_state, 'agreed', agreed);
end;
$$;

-- Redeems a code once. A code that exists is spent even when the game or the proof key does not match; it then
-- answers null (a raise would undo the spending).
create or replace function codewrx_private.platform_redeem_code(code_hash text, game_id text, challenge text, token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pending codewrx_private.platform_sign_ins;
  session_expires_at timestamptz := now() + interval '30 days';
  player codewrx_private.players;
begin
  update codewrx_private.platform_sign_ins as waiting set stage = 'done'
   where waiting.code_hash = platform_redeem_code.code_hash and waiting.stage = 'code' and waiting.expires_at > now()
  returning * into pending;

  if not found or pending.game_id <> platform_redeem_code.game_id or pending.challenge <> platform_redeem_code.challenge then
    return null;
  end if;

  select * into player from codewrx_private.players as known where known.discord_id = pending.discord_id;

  if not found then
    return null;
  end if;

  insert into codewrx_private.platform_sessions (token_hash, game_id, discord_id, expires_at)
  values (platform_redeem_code.token_hash, pending.game_id, pending.discord_id, session_expires_at);

  return jsonb_build_object(
    'expiresAt', session_expires_at,
    'player', jsonb_build_object('discordId', player.discord_id, 'username', player.username,
                                 'displayName', player.display_name, 'avatarUrl', player.avatar_url));
end;
$$;

create or replace function codewrx_private.platform_session_player(token_hash text, game_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  update codewrx_private.platform_sessions as held
     set last_used_at = now(), expires_at = now() + interval '30 days'
   where held.token_hash = platform_session_player.token_hash and held.game_id = platform_session_player.game_id
     and held.expires_at > now() and held.last_used_at < now() - interval '1 day';

  select jsonb_build_object('discordId', player.discord_id, 'username', player.username,
                            'displayName', player.display_name, 'avatarUrl', player.avatar_url)
    into answer
    from codewrx_private.platform_sessions as held
    join codewrx_private.players as player on player.discord_id = held.discord_id
   where held.token_hash = platform_session_player.token_hash and held.game_id = platform_session_player.game_id
     and held.expires_at > now();

  if answer is null then
    raise exception using message = 'sign_in_required', errcode = 'P0001';
  end if;

  return answer;
end;
$$;

create or replace function codewrx_private.platform_end_session(token_hash text)
returns void language sql security definer set search_path = '' as $$
  delete from codewrx_private.platform_sessions as held where held.token_hash = platform_end_session.token_hash;
$$;

-- Removes one player's sign-in record and simple scores for one game. A developer's "hidden" mark for that player
-- stays, so removing the account and signing in again does not undo it.
create or replace function codewrx_private.platform_delete_player_from_game(game_id text, discord_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform codewrx_private.delete_player_data(
    platform_delete_player_from_game.game_id, platform_delete_player_from_game.discord_id);

  delete from codewrx_private.platform_consents as consent
   where consent.game_id = platform_delete_player_from_game.game_id
     and consent.discord_id = platform_delete_player_from_game.discord_id;

  delete from codewrx_private.platform_sessions as held
   where held.game_id = platform_delete_player_from_game.game_id
     and held.discord_id = platform_delete_player_from_game.discord_id;

  delete from codewrx_private.platform_sign_ins as waiting
   where waiting.game_id = platform_delete_player_from_game.game_id
     and waiting.discord_id = platform_delete_player_from_game.discord_id;

  delete from codewrx_private.score_post_rate as rate
   using codewrx_private.players as player
   where rate.game_id = platform_delete_player_from_game.game_id
     and rate.user_id = player.user_id
     and player.discord_id = platform_delete_player_from_game.discord_id;
end;
$$;

-- Removes a game with its boards, scores, agreements, sign-ins and sessions (they cascade from the game). The
-- store never writes the shop tables, whose references to a game do not cascade.
create or replace function codewrx_private.platform_delete_game(game_id text)
returns void language sql security definer set search_path = '' as $$
  delete from codewrx_private.games as game where game.game_id = platform_delete_game.game_id;
$$;

-- Removes everything about one player but the account, and answers the account id for the caller to delete.
create or replace function codewrx_private.platform_delete_player(discord_id text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  player_user_id uuid;
begin
  select player.user_id into player_user_id
    from codewrx_private.players as player where player.discord_id = platform_delete_player.discord_id;

  delete from codewrx_private.platform_consents as consent where consent.discord_id = platform_delete_player.discord_id;
  delete from codewrx_private.platform_sessions as held where held.discord_id = platform_delete_player.discord_id;
  delete from codewrx_private.platform_sign_ins as waiting where waiting.discord_id = platform_delete_player.discord_id;
  delete from codewrx_private.scores as kept where kept.discord_id = platform_delete_player.discord_id;
  delete from codewrx_private.hidden_players as hidden where hidden.discord_id = platform_delete_player.discord_id;

  return player_user_id;
end;
$$;

revoke all on all tables in schema codewrx_private from public, anon, authenticated;
grant all on all tables in schema codewrx_private to service_role;
revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;
