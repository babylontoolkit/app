-- codewrx Game Backend kit — 040: leaderboards and checked scores (D19, D47, D58, D62).
--
-- Each game has its own boards in `codewrx_private.boards`. A board ranks one live score per player and season:
-- `keep = best` replaces it only with a better score, `latest` always replaces it, `total` adds to it. Ranks are
-- `1 + the number of live scores that are better` (greater for `high`, smaller for `low`), so ties share a rank.
-- Hidden players and removed scores are left out of every read and every rank.
--
-- Two kinds of board (D19): a Casual board takes scores from the game itself through `codewrx.post_score`; a
-- Competitive board refuses that (`competitive_board`) and takes only confirmed scores, which the game server
-- relays through the function route `POST /scores/relay` (checked with the game's score key) into
-- `codewrx_private.record_confirmed_score`. A confirmed score carries a `dedupe_id`, unique per board, so the same
-- result counts once: every confirmed result keeps a row, and a result that did not become the live score is kept
-- as a retired row (`removed_reason` `replaced` or `not_better`) so its `dedupe_id` stays known.
--
-- Seasons: a `daily`, `weekly` or `monthly` board starts its next season lazily, when a read or a post finds the
-- current season's period over (`date_trunc(<unit>, started_at) + 1 <unit>`); a `manual` board only from the
-- panel. Old seasons stay readable by number.
--
-- Visibility: `shown` boards are listed, read and posted to; `hidden` boards (being prepared) take scores but are
-- neither listed nor readable by players; `archived` boards (finished) stay readable but take no more scores.
--
-- Reads need no sign-in but do need the backend online; posting needs `require_play`. Errors: `backend_offline`,
-- `sign_in_required`, `not_on_invite_list`, `not_found`, `invalid_request`, `competitive_board`,
-- `score_out_of_range`, `limit_reached` (metadata over 2048 bytes), `rate_limited` (over 30 posts a minute).
--
-- 🔴 Safe to run again, and again: `create … if not exists`, `create or replace`. Nothing here resets a score.

-- ── Tables ─────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists codewrx_private.boards (
  game_id text not null references codewrx_private.games on delete cascade,
  board_id text not null check (board_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(board_id) <= 64),
  name text not null,
  sort_order text not null default 'high' check (sort_order in ('high', 'low')),
  score_format text not null default 'number' check (score_format in ('number', 'time')),
  keep text not null default 'best' check (keep in ('best', 'latest', 'total')),
  minimum_score numeric,
  maximum_score numeric,
  reset text not null default 'never' check (reset in ('never', 'daily', 'weekly', 'monthly', 'manual')),
  kind text not null default 'casual' check (kind in ('casual', 'competitive')),
  visibility text not null default 'shown' check (visibility in ('shown', 'hidden', 'archived')),
  current_season int not null default 1,
  created_at timestamptz not null default now(),
  primary key (game_id, board_id)
);

create table if not exists codewrx_private.board_seasons (
  game_id text not null,
  board_id text not null,
  season int not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  primary key (game_id, board_id, season),
  foreign key (game_id, board_id) references codewrx_private.boards on delete cascade
);

create table if not exists codewrx_private.scores (
  id bigint generated always as identity primary key,
  game_id text not null,
  board_id text not null,
  season int not null,
  user_id uuid references auth.users on delete cascade,
  discord_id text not null,
  display_name text not null,
  score numeric not null,
  metadata jsonb,
  confirmed boolean not null,
  dedupe_id text,
  achieved_at timestamptz not null,
  removed_at timestamptz,
  removed_reason text,
  unique (game_id, board_id, dedupe_id),
  foreign key (game_id, board_id) references codewrx_private.boards on delete cascade
);

-- One live score per player and season of a board; retired and removed rows are kept beside it.
create unique index if not exists scores_one_live_row
  on codewrx_private.scores (game_id, board_id, season, discord_id) where removed_at is null;

create index if not exists scores_ranking
  on codewrx_private.scores (game_id, board_id, season, score) where removed_at is null;

create table if not exists codewrx_private.hidden_players (
  game_id text not null references codewrx_private.games on delete cascade,
  discord_id text not null,
  hidden_at timestamptz not null default now(),
  primary key (game_id, discord_id)
);

create table if not exists codewrx_private.score_keys (
  game_id text primary key references codewrx_private.games on delete cascade,
  key_hash text not null,
  created_at timestamptz not null default now()
);

-- How many scores a player posted in the current minute of one game (`post_score`'s rate limit). One row per
-- player and game; it goes with the account.
create table if not exists codewrx_private.score_post_rate (
  game_id text not null references codewrx_private.games on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  window_started_at timestamptz not null default now(),
  posts int not null default 0,
  primary key (game_id, user_id)
);

alter table codewrx_private.boards enable row level security;
alter table codewrx_private.board_seasons enable row level security;
alter table codewrx_private.scores enable row level security;
alter table codewrx_private.hidden_players enable row level security;
alter table codewrx_private.score_keys enable row level security;
alter table codewrx_private.score_post_rate enable row level security;

-- ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────

-- When a board's current season ends: the start of its period plus one period, or `null` for a board whose
-- seasons only change from the panel (`never`, `manual`).
create or replace function codewrx_private.season_period_end(board codewrx_private.boards)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  period_unit text := case board.reset when 'daily' then 'day' when 'weekly' then 'week' when 'monthly' then 'month' end;
  season_started_at timestamptz;
begin
  if period_unit is null then
    return null;
  end if;

  select season.started_at into season_started_at
    from codewrx_private.board_seasons as season
   where season.game_id = board.game_id and season.board_id = board.board_id and season.season = board.current_season;

  return date_trunc(period_unit, coalesce(season_started_at, board.created_at)) + ('1 ' || period_unit)::interval;
end;
$$;

-- Ends a board's current season and starts the next one. Answers the board with its new season.
create or replace function codewrx_private.start_next_season(board codewrx_private.boards, ended_at timestamptz, next_started_at timestamptz)
returns codewrx_private.boards
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_board codewrx_private.boards;
begin
  update codewrx_private.board_seasons as season
     set ended_at = start_next_season.ended_at
   where season.game_id = board.game_id and season.board_id = board.board_id and season.season = board.current_season;

  insert into codewrx_private.board_seasons (game_id, board_id, season, started_at)
  values (board.game_id, board.board_id, board.current_season + 1, next_started_at)
  on conflict do nothing;

  update codewrx_private.boards as stored
     set current_season = stored.current_season + 1
   where stored.game_id = board.game_id and stored.board_id = board.board_id
  returning * into next_board;

  return next_board;
end;
$$;

-- One board, with its season brought up to date: a `daily`/`weekly`/`monthly` board whose season is over starts
-- the next one here. In a read-only transaction nothing is written and the board answers as already in its new,
-- still empty, season. Raises `not_found` when the game has no such board.
create or replace function codewrx_private.open_board(game_id text, board_id text)
returns codewrx_private.boards
language plpgsql
security definer
set search_path = ''
as $$
declare
  board codewrx_private.boards;
  period_end timestamptz;
begin
  select * into board
    from codewrx_private.boards as stored
   where stored.game_id = open_board.game_id and stored.board_id = open_board.board_id;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  period_end := codewrx_private.season_period_end(board);
  if period_end is null or now() < period_end then
    return board;
  end if;

  if current_setting('transaction_read_only') = 'on' then
    board.current_season := board.current_season + 1;
    return board;
  end if;

  -- Another call may have started the season meanwhile: lock the board and look again.
  select * into board
    from codewrx_private.boards as stored
   where stored.game_id = open_board.game_id and stored.board_id = open_board.board_id
     for update;

  period_end := codewrx_private.season_period_end(board);
  if now() < period_end then
    return board;
  end if;

  return codewrx_private.start_next_season(
    board, period_end, date_trunc(case board.reset when 'daily' then 'day' when 'weekly' then 'week' else 'month' end, now()));
end;
$$;

-- A board players may read: shown or archived (`not_found` for a hidden one).
create or replace function codewrx_private.readable_board(game_id text, board_id text)
returns codewrx_private.boards
language plpgsql
security definer
set search_path = ''
as $$
declare
  board codewrx_private.boards := codewrx_private.open_board(game_id, board_id);
begin
  if board.visibility = 'hidden' then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return board;
end;
$$;

-- A board that takes scores: shown or hidden (`not_found` for an archived one).
create or replace function codewrx_private.postable_board(game_id text, board_id text)
returns codewrx_private.boards
language plpgsql
security definer
set search_path = ''
as $$
declare
  board codewrx_private.boards := codewrx_private.open_board(game_id, board_id);
begin
  if board.visibility = 'archived' then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return board;
end;
$$;

-- Refuses a score the board cannot take: not a finite number (`invalid_request`), outside the board's range
-- (`score_out_of_range`), or metadata over 2048 bytes (`limit_reached`).
create or replace function codewrx_private.check_score(board codewrx_private.boards, score numeric, metadata jsonb)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  maximum_metadata_bytes constant int := 2048;
begin
  if score is null or score::text in ('NaN', 'Infinity', '-Infinity') then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  if score < board.minimum_score or score > board.maximum_score then
    raise exception using message = 'score_out_of_range', errcode = 'P0001';
  end if;

  if metadata is not null and octet_length(metadata::text) > maximum_metadata_bytes then
    raise exception using message = 'limit_reached', errcode = 'P0001';
  end if;
end;
$$;

-- Whether `candidate` beats `stored` on a board sorted `sort_order` (`high`: greater wins, `low`: smaller wins).
create or replace function codewrx_private.is_better_score(sort_order text, candidate numeric, stored numeric)
returns boolean
language sql
immutable
security definer
set search_path = ''
as $$
  select case when sort_order = 'low' then candidate < stored else candidate > stored end;
$$;

-- The live scores of one season, best first, without hidden players: `entry_rank` is shared by ties,
-- `entry_position` is the row's place in the list (ties in the order they were achieved).
create or replace function codewrx_private.ranked_scores(game_id text, board_id text, season int, sort_order text)
returns table (
  entry_id bigint,
  entry_rank bigint,
  entry_position bigint,
  entry_discord_id text,
  entry_display_name text,
  entry_avatar_url text,
  entry_score numeric,
  entry_achieved_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with live as (
    select entry.id, entry.discord_id, entry.score, entry.achieved_at,
           coalesce(player.display_name, entry.display_name) as display_name,
           player.avatar_url,
           case when ranked_scores.sort_order = 'low' then entry.score else -entry.score end as sort_key
      from codewrx_private.scores as entry
      left join codewrx_private.players as player on player.discord_id = entry.discord_id
     where entry.game_id = ranked_scores.game_id
       and entry.board_id = ranked_scores.board_id
       and entry.season = ranked_scores.season
       and entry.removed_at is null
       and not exists (select 1 from codewrx_private.hidden_players as hidden
                        where hidden.game_id = entry.game_id and hidden.discord_id = entry.discord_id)
  )
  select live.id,
         rank() over (order by live.sort_key),
         row_number() over (order by live.sort_key, live.achieved_at, live.id),
         live.discord_id, live.display_name, live.avatar_url, live.score, live.achieved_at
    from live;
$$;

-- One score as the Discord Game Client reads it (`ScoreEntry`): `{ rank, playerId, displayName, avatarUrl, score,
-- achievedAt }`.
create or replace function codewrx_private.score_entry_answer(
  entry_rank bigint, discord_id text, display_name text, avatar_url text, score numeric, achieved_at timestamptz)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'rank', entry_rank,
    'playerId', 'discord:' || discord_id,
    'displayName', display_name,
    'avatarUrl', avatar_url,
    'score', score,
    'achievedAt', achieved_at
  );
$$;

-- A player's live entry on a board's current season as a `ScoreEntry`, or `null` (no score, or hidden).
create or replace function codewrx_private.live_entry(board codewrx_private.boards, discord_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select codewrx_private.score_entry_answer(
           ranked.entry_rank, ranked.entry_discord_id, ranked.entry_display_name, ranked.entry_avatar_url,
           ranked.entry_score, ranked.entry_achieved_at)
    from codewrx_private.ranked_scores(board.game_id, board.board_id, board.current_season, board.sort_order) as ranked
   where ranked.entry_discord_id = live_entry.discord_id;
$$;

-- Applies one result to a player's live score on a board's current season, by the board's `keep` rule, and
-- answers the live row. A result with a `dedupe_id` keeps its own row (the old live row is retired as
-- `replaced`, or the result is kept retired as `not_better`), so the same `dedupe_id` is known the next time;
-- such a repeat answers `null` and changes nothing. A result without one (a Casual post) updates the live row.
create or replace function codewrx_private.keep_score(
  board codewrx_private.boards,
  discord_id text,
  user_id uuid,
  display_name text,
  score numeric,
  metadata jsonb,
  confirmed boolean,
  dedupe_id text,
  achieved_at timestamptz)
returns codewrx_private.scores
language plpgsql
security definer
set search_path = ''
as $$
declare
  live codewrx_private.scores;
  kept codewrx_private.scores;
  kept_score numeric;
  is_replaced boolean;
begin
  -- One result per player and board at a time, so the keep rule and the dedupe check cannot race.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(board.game_id || ':' || board.board_id || ':' || keep_score.discord_id, 0));

  if keep_score.dedupe_id is not null and exists (
       select 1 from codewrx_private.scores as entry
        where entry.game_id = board.game_id and entry.board_id = board.board_id
          and entry.dedupe_id = keep_score.dedupe_id) then
    return null;
  end if;

  select * into live
    from codewrx_private.scores as entry
   where entry.game_id = board.game_id and entry.board_id = board.board_id and entry.season = board.current_season
     and entry.discord_id = keep_score.discord_id and entry.removed_at is null;

  if not found then
    insert into codewrx_private.scores
      (game_id, board_id, season, user_id, discord_id, display_name, score, metadata, confirmed, dedupe_id, achieved_at)
    values
      (board.game_id, board.board_id, board.current_season, keep_score.user_id, keep_score.discord_id,
       keep_score.display_name, keep_score.score, keep_score.metadata, keep_score.confirmed, keep_score.dedupe_id,
       keep_score.achieved_at)
    returning * into kept;

    return kept;
  end if;

  kept_score := case board.keep when 'total' then live.score + keep_score.score else keep_score.score end;
  is_replaced := board.keep <> 'best' or codewrx_private.is_better_score(board.sort_order, keep_score.score, live.score);

  if keep_score.dedupe_id is null then
    if not is_replaced then
      return live;
    end if;

    update codewrx_private.scores as entry
       set score = kept_score,
           metadata = keep_score.metadata,
           achieved_at = keep_score.achieved_at,
           display_name = keep_score.display_name,
           user_id = coalesce(keep_score.user_id, entry.user_id),
           confirmed = case board.keep when 'total' then entry.confirmed and keep_score.confirmed else keep_score.confirmed end
     where entry.id = live.id
    returning * into kept;

    return kept;
  end if;

  if not is_replaced then
    insert into codewrx_private.scores
      (game_id, board_id, season, user_id, discord_id, display_name, score, metadata, confirmed, dedupe_id,
       achieved_at, removed_at, removed_reason)
    values
      (board.game_id, board.board_id, board.current_season, keep_score.user_id, keep_score.discord_id,
       keep_score.display_name, keep_score.score, keep_score.metadata, keep_score.confirmed, keep_score.dedupe_id,
       keep_score.achieved_at, now(), 'not_better');

    return live;
  end if;

  update codewrx_private.scores as entry
     set removed_at = now(), removed_reason = 'replaced'
   where entry.id = live.id;

  insert into codewrx_private.scores
    (game_id, board_id, season, user_id, discord_id, display_name, score, metadata, confirmed, dedupe_id, achieved_at)
  values
    (board.game_id, board.board_id, board.current_season, coalesce(keep_score.user_id, live.user_id),
     keep_score.discord_id, keep_score.display_name, kept_score, keep_score.metadata,
     case board.keep when 'total' then live.confirmed and keep_score.confirmed else keep_score.confirmed end,
     keep_score.dedupe_id, keep_score.achieved_at)
  returning * into kept;

  return kept;
end;
$$;

-- A Discord id as the kit stores it (digits only), or `invalid_request`.
create or replace function codewrx_private.require_discord_id(discord_id text)
returns text
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if discord_id is null or discord_id !~ '^[0-9]{1,25}$' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  return discord_id;
end;
$$;

-- A board as players see it (`BoardView` plus its rules): `{ boardId, name, sortOrder, scoreFormat, kind,
-- season, keep, reset, minimumScore, maximumScore }`.
create or replace function codewrx_private.board_view_answer(board codewrx_private.boards)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'boardId', board.board_id,
    'name', board.name,
    'sortOrder', board.sort_order,
    'scoreFormat', board.score_format,
    'kind', board.kind,
    'season', board.current_season,
    'keep', board.keep,
    'reset', board.reset,
    'minimumScore', board.minimum_score,
    'maximumScore', board.maximum_score
  );
$$;

-- A board as the panel sees it: the players' view plus `visibility` and `createdAt`.
create or replace function codewrx_private.board_panel_answer(board codewrx_private.boards)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select codewrx_private.board_view_answer(board)
         || jsonb_build_object('visibility', board.visibility, 'createdAt', board.created_at);
$$;

-- ── Player calls (`codewrx`) ───────────────────────────────────────────────────────────────────────────

-- The game's shown boards, by name, as `BoardView`s. No sign-in needed.
create or replace function codewrx.list_boards(game_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  board_ids text[];
  shown_board_id text;
  boards jsonb := '[]'::jsonb;
begin
  perform codewrx_private.require_online();
  perform codewrx_private.require_game(list_boards.game_id);

  select coalesce(array_agg(board.board_id order by board.name, board.board_id), '{}') into board_ids
    from codewrx_private.boards as board
   where board.game_id = list_boards.game_id and board.visibility = 'shown';

  foreach shown_board_id in array board_ids loop
    boards := boards || jsonb_build_array(
      codewrx_private.board_view_answer(codewrx_private.open_board(list_boards.game_id, shown_board_id)));
  end loop;

  return boards;
end;
$$;

-- The best scores of a board's season (default: the current one), as `ScoreEntry`s. `limit` is 1–100 (default
-- 10). No sign-in needed.
create or replace function codewrx.top_scores(game_id text, board_id text, "limit" int, season int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  default_limit constant int := 10;
  most_entries constant int := 100;
  board codewrx_private.boards;
  entry_count int := least(greatest(coalesce(top_scores."limit", default_limit), 1), most_entries);
begin
  perform codewrx_private.require_online();
  board := codewrx_private.readable_board(top_scores.game_id, top_scores.board_id);

  return coalesce(
    (select jsonb_agg(
              codewrx_private.score_entry_answer(
                ranked.entry_rank, ranked.entry_discord_id, ranked.entry_display_name, ranked.entry_avatar_url,
                ranked.entry_score, ranked.entry_achieved_at)
              order by ranked.entry_position)
       from codewrx_private.ranked_scores(
              board.game_id, board.board_id, coalesce(top_scores.season, board.current_season), board.sort_order) as ranked
      where ranked.entry_position <= entry_count),
    '[]'::jsonb);
end;
$$;

-- The scores around the caller's own on a board's current season: up to `window` (1–25, default 5) above and
-- below. Empty when the caller has no score there.
create or replace function codewrx.scores_around_me(game_id text, board_id text, "window" int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  default_window constant int := 5;
  widest_window constant int := 25;
  caller_id uuid;
  caller_discord_id text;
  board codewrx_private.boards;
  entry_window int := least(greatest(coalesce(scores_around_me."window", default_window), 1), widest_window);
  caller_position bigint;
begin
  perform codewrx_private.require_online();
  caller_id := codewrx_private.require_player();
  board := codewrx_private.readable_board(scores_around_me.game_id, scores_around_me.board_id);

  select player.discord_id into caller_discord_id
    from codewrx_private.players as player where player.user_id = caller_id;

  select ranked.entry_position into caller_position
    from codewrx_private.ranked_scores(board.game_id, board.board_id, board.current_season, board.sort_order) as ranked
   where ranked.entry_discord_id = caller_discord_id;

  if caller_position is null then
    return '[]'::jsonb;
  end if;

  return (
    select jsonb_agg(
             codewrx_private.score_entry_answer(
               ranked.entry_rank, ranked.entry_discord_id, ranked.entry_display_name, ranked.entry_avatar_url,
               ranked.entry_score, ranked.entry_achieved_at)
             order by ranked.entry_position)
      from codewrx_private.ranked_scores(board.game_id, board.board_id, board.current_season, board.sort_order) as ranked
     where ranked.entry_position between caller_position - entry_window and caller_position + entry_window);
end;
$$;

-- The caller's own score on a board's current season (`ScoreEntry`), or `null`.
create or replace function codewrx.my_score(game_id text, board_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid;
  board codewrx_private.boards;
begin
  perform codewrx_private.require_online();
  caller_id := codewrx_private.require_player();
  board := codewrx_private.readable_board(my_score.game_id, my_score.board_id);

  return codewrx_private.live_entry(
    board, (select player.discord_id from codewrx_private.players as player where player.user_id = caller_id));
end;
$$;

-- Posts the caller's score to a Casual board and answers `{ rank }` (`null` while the player is hidden). A
-- Competitive board refuses with `competitive_board`: its scores come only from the game server's relay.
create or replace function codewrx.post_score(game_id text, board_id text, score numeric, metadata jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  most_posts_per_minute constant int := 30;
  caller_id uuid := codewrx_private.require_play(game_id);
  board codewrx_private.boards := codewrx_private.postable_board(game_id, board_id);
  caller codewrx_private.players;
  recent_posts int;
begin
  if board.kind = 'competitive' then
    raise exception using message = 'competitive_board', errcode = 'P0001';
  end if;

  perform codewrx_private.check_score(board, post_score.score, post_score.metadata);

  select * into caller from codewrx_private.players as player where player.user_id = caller_id;
  if not found then
    raise exception using message = 'sign_in_required', errcode = 'P0001';
  end if;

  -- A fixed one-minute window per player and game; a refused post rolls back and does not count.
  insert into codewrx_private.score_post_rate as rate (game_id, user_id, window_started_at, posts)
  values (post_score.game_id, caller_id, now(), 1)
  on conflict on constraint score_post_rate_pkey do update
    set window_started_at = case when rate.window_started_at <= now() - interval '1 minute'
                                 then now() else rate.window_started_at end,
        posts = case when rate.window_started_at <= now() - interval '1 minute' then 1 else rate.posts + 1 end
  returning posts into recent_posts;

  if recent_posts > most_posts_per_minute then
    raise exception using message = 'rate_limited', errcode = 'P0001';
  end if;

  perform codewrx_private.keep_score(
    board, caller.discord_id, caller_id, caller.display_name, post_score.score, post_score.metadata, false, null, now());

  return jsonb_build_object('rank', codewrx_private.live_entry(board, caller.discord_id) -> 'rank');
end;
$$;

-- ── The score relay (service; `POST /scores/relay`) ────────────────────────────────────────────────────

-- Whether `key_hash` (hex SHA-256 of the key the caller sent) is the game's score key. `false` for a game
-- without one.
create or replace function codewrx_private.score_key_matches(game_id text, key_hash text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from codewrx_private.score_keys as stored
     where stored.game_id = score_key_matches.game_id and stored.key_hash = lower(score_key_matches.key_hash)
  );
$$;

-- Records a score the game server confirmed, on a Casual or Competitive board. Answers `{ counted, rank }`;
-- a `dedupe_id` the board already has answers `{ counted: false }` and changes nothing. The player may never have
-- signed in (the score is kept by Discord id).
create or replace function codewrx_private.record_confirmed_score(
  game_id text,
  board_id text,
  discord_id text,
  score numeric,
  metadata jsonb,
  dedupe_id text,
  achieved_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  longest_dedupe_id constant int := 256;
  player_discord_id text;
  board codewrx_private.boards;
  player codewrx_private.players;
  kept codewrx_private.scores;
begin
  perform codewrx_private.require_online();
  player_discord_id := codewrx_private.require_discord_id(record_confirmed_score.discord_id);

  if dedupe_id is null or length(dedupe_id) = 0 or length(dedupe_id) > longest_dedupe_id then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  board := codewrx_private.postable_board(record_confirmed_score.game_id, record_confirmed_score.board_id);
  perform codewrx_private.check_score(board, record_confirmed_score.score, record_confirmed_score.metadata);

  select * into player from codewrx_private.players as known where known.discord_id = player_discord_id;

  kept := codewrx_private.keep_score(
    board,
    player_discord_id,
    coalesce(player.user_id, codewrx_private.user_id_for_discord(player_discord_id)),
    coalesce(
      player.display_name,
      (select entry.display_name from codewrx_private.scores as entry
        where entry.game_id = board.game_id and entry.discord_id = player_discord_id
        order by entry.id desc limit 1),
      player_discord_id),
    record_confirmed_score.score,
    record_confirmed_score.metadata,
    true,
    record_confirmed_score.dedupe_id,
    coalesce(record_confirmed_score.achieved_at, now()));

  if kept.id is null then
    return jsonb_build_object('counted', false, 'rank', null);
  end if;

  return jsonb_build_object('counted', true, 'rank', codewrx_private.live_entry(board, player_discord_id) -> 'rank');
end;
$$;

-- ── Panel service functions ────────────────────────────────────────────────────────────────────────────

-- A board setting from the panel's form: the text at `key` when it is one of `allowed`, the stored value when the
-- form leaves it out, or `invalid_request`.
create or replace function codewrx_private.board_choice(board jsonb, key text, allowed text[], stored text)
returns text
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if not board ? key then
    return stored;
  end if;

  if jsonb_typeof(board -> key) <> 'string' or not (board ->> key) = any (allowed) then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  return board ->> key;
end;
$$;

-- A score limit from the panel's form: the number at `key`, `null` for no limit, the stored value when the form
-- leaves it out, or `invalid_request`.
create or replace function codewrx_private.board_limit(board jsonb, key text, stored numeric)
returns numeric
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if not board ? key then
    return stored;
  end if;

  if jsonb_typeof(board -> key) = 'null' then
    return null;
  end if;

  if jsonb_typeof(board -> key) <> 'number' then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  return (board ->> key)::numeric;
end;
$$;

-- Creates a board, or edits one (its `boardId` never changes). `board` is the panel's form: `{ boardId, name,
-- sortOrder, scoreFormat, keep, minimumScore, maximumScore, reset, kind }`; a new board takes the defaults
-- (`high`, `number`, `best`, no limits, `never`, `casual`) for what it leaves out, an edit keeps the stored values.
-- Answers the board as the panel sees it.
create or replace function codewrx_private.board_save(game_id text, board jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  longest_name constant int := 100;
  saved_board_id text := board ->> 'boardId';
  stored codewrx_private.boards;
  saved codewrx_private.boards;
  board_name text;
begin
  perform codewrx_private.require_game(board_save.game_id);

  if board is null or jsonb_typeof(board) <> 'object' or jsonb_typeof(board -> 'boardId') <> 'string'
     or saved_board_id !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(saved_board_id) > 64 then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  select * into stored
    from codewrx_private.boards as existing
   where existing.game_id = board_save.game_id and existing.board_id = saved_board_id
     for update;

  board_name := case when jsonb_typeof(board -> 'name') = 'string' then trim(board ->> 'name') else stored.name end;
  if board_name is null or length(board_name) = 0 or length(board_name) > longest_name then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  saved.game_id := board_save.game_id;
  saved.board_id := saved_board_id;
  saved.name := board_name;
  saved.sort_order := codewrx_private.board_choice(board, 'sortOrder', array['high', 'low'], coalesce(stored.sort_order, 'high'));
  saved.score_format := codewrx_private.board_choice(board, 'scoreFormat', array['number', 'time'], coalesce(stored.score_format, 'number'));
  saved.keep := codewrx_private.board_choice(board, 'keep', array['best', 'latest', 'total'], coalesce(stored.keep, 'best'));
  saved.reset := codewrx_private.board_choice(
    board, 'reset', array['never', 'daily', 'weekly', 'monthly', 'manual'], coalesce(stored.reset, 'never'));
  saved.kind := codewrx_private.board_choice(board, 'kind', array['casual', 'competitive'], coalesce(stored.kind, 'casual'));
  saved.minimum_score := codewrx_private.board_limit(board, 'minimumScore', stored.minimum_score);
  saved.maximum_score := codewrx_private.board_limit(board, 'maximumScore', stored.maximum_score);

  if saved.minimum_score > saved.maximum_score then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  if stored.board_id is null then
    insert into codewrx_private.boards
      (game_id, board_id, name, sort_order, score_format, keep, minimum_score, maximum_score, reset, kind)
    values
      (saved.game_id, saved.board_id, saved.name, saved.sort_order, saved.score_format, saved.keep,
       saved.minimum_score, saved.maximum_score, saved.reset, saved.kind)
    returning * into saved;

    insert into codewrx_private.board_seasons (game_id, board_id, season, started_at)
    values (saved.game_id, saved.board_id, saved.current_season, saved.created_at)
    on conflict do nothing;

    return codewrx_private.board_panel_answer(saved);
  end if;

  update codewrx_private.boards as existing
     set name = saved.name,
         sort_order = saved.sort_order,
         score_format = saved.score_format,
         keep = saved.keep,
         minimum_score = saved.minimum_score,
         maximum_score = saved.maximum_score,
         reset = saved.reset,
         kind = saved.kind
   where existing.game_id = saved.game_id and existing.board_id = saved.board_id
  returning * into saved;

  return codewrx_private.board_panel_answer(saved);
end;
$$;

-- Every board of a game, by name, as the panel sees it with its count of live scores this season, and when
-- the game's score key was made (`null` when it has none): `{ boards: [...], scoreKeyCreatedAt }`.
create or replace function codewrx_private.board_list(game_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  board_ids text[];
  listed_board_id text;
  board codewrx_private.boards;
  boards jsonb := '[]'::jsonb;
begin
  perform codewrx_private.require_game(board_list.game_id);

  select coalesce(array_agg(stored.board_id order by stored.name, stored.board_id), '{}') into board_ids
    from codewrx_private.boards as stored
   where stored.game_id = board_list.game_id;

  foreach listed_board_id in array board_ids loop
    board := codewrx_private.open_board(board_list.game_id, listed_board_id);
    boards := boards || jsonb_build_array(
      codewrx_private.board_panel_answer(board) || jsonb_build_object(
        'entries', (select count(*) from codewrx_private.scores as entry
                     where entry.game_id = board.game_id and entry.board_id = board.board_id
                       and entry.season = board.current_season and entry.removed_at is null)));
  end loop;

  return jsonb_build_object(
    'boards', boards,
    'scoreKeyCreatedAt', (select stored.created_at from codewrx_private.score_keys as stored
                           where stored.game_id = board_list.game_id));
end;
$$;

-- Shows, hides or archives a board. Answers the board as the panel sees it.
create or replace function codewrx_private.board_set_visibility(game_id text, board_id text, visibility text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved codewrx_private.boards;
begin
  if visibility is null or visibility not in ('shown', 'hidden', 'archived') then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  update codewrx_private.boards as stored
     set visibility = board_set_visibility.visibility
   where stored.game_id = board_set_visibility.game_id and stored.board_id = board_set_visibility.board_id
  returning * into saved;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  return codewrx_private.board_panel_answer(saved);
end;
$$;

-- Ends a board's current season now and starts the next one (any board; the only way for `manual` and `never`
-- boards). Answers `{ season }`, the new season.
create or replace function codewrx_private.board_new_season(game_id text, board_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  board codewrx_private.boards;
begin
  select * into board
    from codewrx_private.boards as stored
   where stored.game_id = board_new_season.game_id and stored.board_id = board_new_season.board_id
     for update;

  if not found then
    raise exception using message = 'not_found', errcode = 'P0001';
  end if;

  board := codewrx_private.start_next_season(board, now(), now());

  return jsonb_build_object('season', board.current_season);
end;
$$;

-- One page (50, from page 1) of a board's live scores in a season (default: the current one), best first, then
-- the hidden players' (rank `null`): `{ season, entries: [{ id, rank, playerId, discordId, displayName, score,
-- metadata, confirmed, achievedAt, hidden }], total }`.
create or replace function codewrx_private.board_entries(game_id text, board_id text, season int, page int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  page_size constant int := 50;
  page_number int := greatest(coalesce(board_entries.page, 1), 1);
  board codewrx_private.boards := codewrx_private.open_board(board_entries.game_id, board_entries.board_id);
  listed_season int := coalesce(board_entries.season, board.current_season);
begin
  return (
    with live as (
      select entry.*,
             coalesce(player.display_name, entry.display_name) as shown_name,
             exists (select 1 from codewrx_private.hidden_players as hidden
                      where hidden.game_id = entry.game_id and hidden.discord_id = entry.discord_id) as is_hidden,
             case when board.sort_order = 'low' then entry.score else -entry.score end as sort_key
        from codewrx_private.scores as entry
        left join codewrx_private.players as player on player.discord_id = entry.discord_id
       where entry.game_id = board.game_id and entry.board_id = board.board_id
         and entry.season = listed_season and entry.removed_at is null
    ),
    ranked as (
      select live.*,
             case when live.is_hidden then null else rank() over (partition by live.is_hidden order by live.sort_key) end
               as entry_rank,
             row_number() over (order by live.is_hidden, live.sort_key, live.achieved_at, live.id) as entry_position
        from live
    )
    select jsonb_build_object(
      'season', listed_season,
      'entries', coalesce(
        (select jsonb_agg(
                  jsonb_build_object(
                    'id', ranked.id,
                    'rank', ranked.entry_rank,
                    'playerId', 'discord:' || ranked.discord_id,
                    'discordId', ranked.discord_id,
                    'displayName', ranked.shown_name,
                    'score', ranked.score,
                    'metadata', ranked.metadata,
                    'confirmed', ranked.confirmed,
                    'achievedAt', ranked.achieved_at,
                    'hidden', ranked.is_hidden)
                  order by ranked.entry_position)
           from ranked
          where ranked.entry_position > (page_number - 1) * page_size
            and ranked.entry_position <= page_number * page_size),
        '[]'::jsonb),
      'total', (select count(*) from live))
  );
end;
$$;

-- Removes one live score (a cheat, a mistake), keeping the row with when and why. Answers `{ removed }`.
create or replace function codewrx_private.score_remove(id bigint, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  longest_reason constant int := 200;
  default_reason constant text := 'removed_by_developer';
  removal_reason text := coalesce(nullif(trim(score_remove.reason), ''), default_reason);
begin
  if length(removal_reason) > longest_reason then
    raise exception using message = 'invalid_request', errcode = 'P0001';
  end if;

  update codewrx_private.scores as entry
     set removed_at = now(), removed_reason = removal_reason
   where entry.id = score_remove.id and entry.removed_at is null;

  return jsonb_build_object('removed', found);
end;
$$;

-- Leaves a player out of every board of a game (their scores are kept, and come back when unhidden).
-- Answers `{ hidden: true }`.
create or replace function codewrx_private.player_hide(game_id text, discord_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform codewrx_private.require_discord_id(player_hide.discord_id);
  perform codewrx_private.require_game(player_hide.game_id);

  insert into codewrx_private.hidden_players (game_id, discord_id)
  values (player_hide.game_id, player_hide.discord_id)
  on conflict do nothing;

  return jsonb_build_object('hidden', true);
end;
$$;

-- Brings a hidden player back onto the game's boards. Answers `{ hidden: false }`.
create or replace function codewrx_private.player_unhide(game_id text, discord_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform codewrx_private.require_discord_id(player_unhide.discord_id);
  perform codewrx_private.require_game(player_unhide.game_id);

  delete from codewrx_private.hidden_players as hidden
   where hidden.game_id = player_unhide.game_id and hidden.discord_id = player_unhide.discord_id;

  return jsonb_build_object('hidden', false);
end;
$$;

-- Makes the game's score key, replacing the old one (which stops working). Answers `{ scoreKey }` — the only
-- time the key is ever shown: 32 random bytes as base64url. Only `encode(sha256(key), 'hex')` is stored.
-- The bytes are the SHA-256 of three `gen_random_uuid()`s (366 random bits from the server's strong random
-- source), so no extension is needed.
create or replace function codewrx_private.score_key_create(game_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  key_bytes bytea := sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()));
  score_key text := rtrim(translate(encode(key_bytes, 'base64'), '+/', '-_'), '=');
begin
  perform codewrx_private.require_game(score_key_create.game_id);

  insert into codewrx_private.score_keys (game_id, key_hash, created_at)
  values (score_key_create.game_id, encode(sha256(convert_to(score_key, 'UTF8')), 'hex'), now())
  on conflict on constraint score_keys_pkey do update
    set key_hash = excluded.key_hash, created_at = excluded.created_at;

  return jsonb_build_object('scoreKey', score_key);
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────────────────────────────────────────────
revoke all on codewrx_private.boards, codewrx_private.board_seasons, codewrx_private.scores,
  codewrx_private.hidden_players, codewrx_private.score_keys, codewrx_private.score_post_rate
  from public, anon, authenticated;
grant all on codewrx_private.boards, codewrx_private.board_seasons, codewrx_private.scores,
  codewrx_private.hidden_players, codewrx_private.score_keys, codewrx_private.score_post_rate
  to service_role;

revoke execute on all functions in schema codewrx_private from public, anon, authenticated;
grant execute on all functions in schema codewrx_private to service_role;

revoke execute on function codewrx.list_boards(text) from public;
revoke execute on function codewrx.top_scores(text, text, int, int) from public;
revoke execute on function codewrx.scores_around_me(text, text, int) from public;
revoke execute on function codewrx.my_score(text, text) from public;
revoke execute on function codewrx.post_score(text, text, numeric, jsonb) from public;
grant execute on function codewrx.list_boards(text) to anon, authenticated, service_role;
grant execute on function codewrx.top_scores(text, text, int, int) to anon, authenticated, service_role;
grant execute on function codewrx.scores_around_me(text, text, int) to anon, authenticated, service_role;
grant execute on function codewrx.my_score(text, text) to anon, authenticated, service_role;
grant execute on function codewrx.post_score(text, text, numeric, jsonb) to anon, authenticated, service_role;
