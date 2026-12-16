-- codewrx Game Backend kit — 000: the Supabase extensions the kit leans on (D33, D36).
--
-- `pg_cron` runs the `codewrx-pass` job (090_schedule.sql), `pg_net` lets that job call the `codewrx`
-- function, and `supabase_vault` keeps the kit's secrets (`codewrx:…`). All three ship with every
-- Supabase project; this file only switches them on.
--
-- Supabase only: a plain Postgres (the tests' PGlite) has none of them, so the manifest marks this file
-- `supabaseOnly` and the test database skips it. Safe to run again: every statement is `if not exists`.
create extension if not exists pg_cron;
create extension if not exists pg_net;
create extension if not exists supabase_vault;
