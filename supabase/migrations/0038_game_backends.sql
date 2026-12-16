-- 0038 — Game Backends: which codewrx account owns a backend, and the notice period of an ended plan
-- (supabase-game-backend D36, D37; SPEC §14 "An active codewrx subscription").
--
-- A backend is one of the developer's own Supabase projects, set up from the App Builder. It asks
-- `POST /api/game-backend/pass` for a signed pass and keeps running only while it holds a valid one.
--
-- `game_backends` records, per Supabase project ref, the codewrx account that owns it and the SHA-256 (hex) of
-- its backend key. 🔴 The key itself is never stored here: it lives only in the developer's Supabase (function
-- secret and Vault), and a stolen copy of this table cannot ask for a pass. No player, score, save, product,
-- order, game name or project content is stored either — codewrx keeps none of the developer's game data.
--
-- `game_backend_notices` holds the 14-day notice of an ended plan: when it started, when the backends go
-- offline, when renewing cleared it, and when each of the three emails went out. A user has at most one open
-- notice (`cleared_at is null`, `game_backend_notices_one_open`), so the pass endpoint and the billing sweep
-- that both open one always meet the same row. An `*_email_at` column is the guard against a second email, and
-- the dates never move once written.
--
-- There is no policy, so only the server (service role) reads or writes these tables. There is no foreign key
-- to `auth.users`, like the payment records (0037).
create table if not exists public.game_backends (
  project_ref text primary key check (project_ref ~ '^[a-z0-9]{20}$'),
  user_id     uuid not null,
  key_hash    text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists game_backends_user on public.game_backends (user_id);

create table if not exists public.game_backend_notices (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null,
  started_at        timestamptz not null,
  offline_at        timestamptz not null,
  cleared_at        timestamptz,
  started_email_at  timestamptz,
  reminder_email_at timestamptz,
  offline_email_at  timestamptz,
  check (offline_at > started_at)
);

create unique index if not exists game_backend_notices_one_open
  on public.game_backend_notices (user_id) where cleared_at is null;

alter table public.game_backends enable row level security;
alter table public.game_backend_notices enable row level security;

revoke all on public.game_backends, public.game_backend_notices from public, anon, authenticated;
grant select, insert, update, delete on public.game_backends, public.game_backend_notices to service_role;

comment on table public.game_backends is
  'A Game Backend (a developer''s Supabase project): its owner and the SHA-256 hex of its backend key, never the key.';
comment on column public.game_backends.key_hash is
  'SHA-256 (hex) of the backend key. The key itself lives only in the developer''s Supabase.';
comment on table public.game_backend_notices is
  'The 14-day notice of an ended plan (D37). One open notice per user; the *_email_at columns stop a second email.';
comment on column public.game_backend_notices.offline_at is
  'started_at + 14 days. Backends get no pass after it. Never moved, even when an email could not be sent.';
