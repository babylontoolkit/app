-- 0036 — game server tokens (SPEC §4.19, §5, plan secure-game-server-usage).
--
-- A paying subscriber makes a token in Settings → Game Servers and gives it to the game server they run. That
-- server presents it to POST /api/game-servers/lease and receives a signed permit while the plan is active.
--
-- Only the SHA-256 hash of a token is stored, with its last four characters so the owner can tell two tokens
-- apart. The plain token is shown once, when it is created, and is never stored.
--
-- A revoked token keeps its row (revoked_at), so a server that still uses it gets a clear refusal.
--
-- RLS is ENABLED with NO POLICY, deliberately: service-role only, the git_tokens rule (migration 0006). The
-- routes check the owner, and nobody has a reason to read a token hash through the anon key.
--
-- Money: NONE. Nothing here touches credit_ledger.
create table if not exists public.game_server_tokens (
  id                  text primary key,
  user_id             uuid not null references auth.users(id) on delete cascade,
  name                text not null,
  token_hash          text not null unique,
  last_four           text not null check (char_length(last_four) = 4),
  created_at          timestamptz not null default now(),
  last_used_at        timestamptz,
  last_server_version text,
  revoked_at          timestamptz
);
create index if not exists game_server_tokens_user_idx on public.game_server_tokens (user_id);
alter table public.game_server_tokens enable row level security;
-- NO POLICY, deliberately.
