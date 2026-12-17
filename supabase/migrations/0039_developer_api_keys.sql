-- 0039 — Developer API keys (codewrx-api-key D4), and the public address of each Game Backend (D10).
--
-- A developer API key (`CODEWRX_API_KEY`) is what a developer's own tools present to codewrx: the Discord Game
-- Server and the Unity Pro Tools. A subscriber makes one in Settings, sees it once, and can revoke it at any
-- time. `POST /api/codewrx/key-check` answers it only while the owner's monthly plan is active, or during the
-- 14-day notice of an ended plan (`game_backend_notices`, 0038).
--
-- `developer_api_keys` holds, per key, its owner, the name the developer gave it, the SHA-256 (hex) of the key
-- and its last four characters, and when and where it was last used. 🔴 The key itself is never stored: it is
-- shown to its owner once, when it is made, and a stolen copy of this table cannot be used to pass a check.
-- A revoked key keeps its row (`revoked_at` set) so its hash can never be answered again.
--
-- `game_backends` gains the Supabase URL and the publishable key of each backend, so a game server holding its
-- owner's API key learns which backends it serves (D9). Both are public values: the game's page already ships
-- them in `game-backend.json`. The backend key stays hash-only (`key_hash`). Both columns may be empty until the
-- owner sets the backend up again or opens its Backend panel once.
--
-- There is no policy, so only the server (service role) reads or writes these tables. There is no foreign key
-- to `auth.users`, like the payment records (0037) and the backends (0038).
create table if not exists public.developer_api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  name         text not null check (char_length(name) between 1 and 60),
  key_hash     text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  last_four    text not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  last_used_by text check (last_used_by in ('game_server', 'unity_pro_tools')),
  revoked_at   timestamptz
);

create index if not exists developer_api_keys_user on public.developer_api_keys (user_id);

alter table public.developer_api_keys enable row level security;

revoke all on public.developer_api_keys from public, anon, authenticated;
grant select, insert, update, delete on public.developer_api_keys to service_role;

comment on table public.developer_api_keys is
  'Developer API keys (CODEWRX_API_KEY): the owner, a name, the SHA-256 hex and the last four characters, never the key.';
comment on column public.developer_api_keys.key_hash is
  'SHA-256 (hex) of the key. The key itself is shown to its owner once and never stored.';
comment on column public.developer_api_keys.revoked_at is
  'When the owner revoked the key. A revoked key is never answered again; its row stays so the hash stays taken.';

alter table public.game_backends
  add column if not exists supabase_url text
    check (
      supabase_url ~ '^https://[a-z0-9]{20}\.supabase\.co$'
      or supabase_url ~ '^http://(localhost|127\.0\.0\.1):[0-9]+$'
    ),
  add column if not exists publishable_key text;

comment on column public.game_backends.supabase_url is
  'The backend''s Supabase URL. Public: the game''s page ships it. Empty until setup or a Backend panel read records it.';
comment on column public.game_backends.publishable_key is
  'The backend''s publishable key. Public: the game''s page ships it. The backend key stays hash-only (key_hash).';
