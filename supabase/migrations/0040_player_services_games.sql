-- 0040 — The games CODEWRX Player Services know (codewrx-player-services D14).
--
-- CODEWRX Player Services let a game sign players in with Discord and keep simple scores without the developer
-- setting up a Game Backend. A game is known platform-wide by its game key: `cwx-` and 20 lowercase letters or
-- digits, made by the server the first time the project's owner reads its status or opens it. A remix or a second
-- project gets a key of its own.
--
-- `player_services_games` holds, per project, the game key, the owner, the name players see on the question page
-- (empty until the developer names the game), the owner's display name as last seen, the return addresses the
-- developer added (origins, at most 50; the server checks the count), which sign-in the game uses (`codewrx`, or
-- `developer` for a project that already had a Game Backend, D20), the project's Game Backend ref as last seen,
-- when the game was made in the Player Services store, and when a player first finished a sign-in (the notice
-- sweep of an ended plan visits only owners of games that were used, D16).
--
-- 🔴 Nothing here is about a player: players, their agreements, their tokens and their scores live only in the
-- schemas `codewrx` and `codewrx_private` of this database (0042). Nothing here is a secret either.
--
-- There is no policy, so only the server (service role) reads or writes this table. There is no foreign key to
-- `auth.users` or to `projects`, like the backends (0038) and the developer API keys (0039): deleting a project
-- removes its row in code (`purgeProject`).
create table if not exists public.player_services_games (
  game_key text primary key check (game_key ~ '^cwx-[a-z0-9]{20}$'),
  project_id text not null unique,
  owner_id uuid not null,
  title text not null default '',
  developer_name text not null default '',
  return_addresses text[] not null default '{}',
  sign_in_provider text not null default 'codewrx' check (sign_in_provider in ('codewrx', 'developer')),
  backend_ref text,
  store_ready_at timestamptz,
  first_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists player_services_games_by_owner on public.player_services_games (owner_id);

alter table public.player_services_games enable row level security;

revoke all on public.player_services_games from public, anon, authenticated;
grant all on public.player_services_games to service_role;

comment on table public.player_services_games is
  'One row per project: its CODEWRX Player Services game key, return addresses and sign-in provider. No player data.';
