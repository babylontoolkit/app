-- 0041 — One gate for CODEWRX game services (game-services-gate D1, D4, D5).
--
-- A project's committed `src/config/game-backend.json` carries `"enabled"`, the one switch for every CODEWRX game
-- service. The server cannot read the project's files, so the App Builder tells it the gate when the project opens:
-- the owner route's `game-services` action sets `game_services_enabled`, and its `ensure` action sets it back to
-- true. `GET /api/game-backend/projects` leaves out a game whose gate is off. Existing rows read as on.
--
-- Browser sign-in is always CODEWRX now (D5): the developer's own Discord application is no longer a sign-in choice,
-- so `sign_in_provider` and its check constraint go. Discord Activity sign-in, which runs through the developer's
-- Game Backend, never read this column.
alter table public.player_services_games
  add column if not exists game_services_enabled boolean not null default true;

alter table public.player_services_games
  drop constraint if exists player_services_games_sign_in_provider_check;

alter table public.player_services_games
  drop column if exists sign_in_provider;

comment on column public.player_services_games.game_services_enabled is
  'False when the project''s game-backend.json says "enabled": false; such a game is left out of the Game Backends list.';

comment on table public.player_services_games is
  'One row per project: its CODEWRX Player Services game key, return addresses and game-services gate. No player data.';
