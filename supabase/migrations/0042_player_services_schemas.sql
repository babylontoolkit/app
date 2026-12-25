-- 0042 — The two schemas of CODEWRX Player Services (one-platform-database D4).
--
-- Players, their sign-ins and their scores live in this database, apart from the developers' accounts in `public`.
-- The schemas start empty here, so the API can expose them before they are filled (`api.schemas` in
-- `supabase/config.jsonc`). `node scripts/player-services-store.mjs setup` fills them after `supabase db push`: it
-- runs the Game Backend kit's SQL and the Player Services overlay, which also set who may use the schemas.
-- There are no grants here, so nobody but the owner reaches them until then.
create schema if not exists codewrx;
create schema if not exists codewrx_private;
