-- WebContainer sessions (webcontainers-all-templates T3, decision D5).
--
-- StackBlitz licenses WebContainers commercially per session, so a WebContainer build has to be able
-- to say how many it ran. One row is one project opened in one WebContainer boot: opening a second
-- project in the same tab is a second row, because a boot serves one project at a time.
--
-- **Append-only, like `sandbox_lifecycle_marks` (0014).** The per-day and per-month totals are DERIVED
-- (`admin/webcontainer-report.ts`), never kept as a counter that could lose an update. There is no
-- update or delete path.
create table if not exists public.webcontainer_sessions (
  id uuid primary key default gen_random_uuid(),

  -- Nullable and NOT cascading, for 0014's reason: a session that ran is still a licensed session
  -- after the account or the project that ran it is gone.
  user_id uuid references auth.users(id) on delete set null,
  project_id text,

  booted_at timestamptz not null default now()
);

-- The report reads a recent window, newest first.
create index if not exists webcontainer_sessions_booted_at_idx
  on public.webcontainer_sessions(booted_at desc);

alter table public.webcontainer_sessions enable row level security;

-- RLS enabled with NO POLICY: service-role only, like 0014. The count is operator bookkeeping shown
-- on the admin dashboard; a user never reads it, and a user who could write it could forge the
-- licence report.
