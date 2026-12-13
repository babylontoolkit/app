-- 0034 — a published game has its own record (SPEC §4.8, local-project-creator T8).
--
-- The share fields lived on the `projects` row, so a game depended on the project it was built from:
-- deleting the project took the game down. A project now lives on the user's computer and the game is the
-- one thing we host, so the game gets a record of its own, beside its build files at `builds/<share_id>/`.
--
-- Everything kept about a game is here: the card, the gallery state and the optional public repository
-- address. No source, no file names and no project id.
--
-- The old share columns on `projects` stay for now; a later migration of the same plan drops them.
create table if not exists public.published_games (
  -- The public key every link resolves by. Minted by the server, never reused (`generateShareId`).
  share_id        text primary key,

  -- Deleting the account deletes its games. `deleteAccount` removes the build files first; the cascade is
  -- the backstop for the row.
  user_id         uuid not null references auth.users(id) on delete cascade,

  title           text not null,
  description     text,

  -- Decoration in the public host name (0018): not unique, and free to change on every publish.
  slug            text,
  solo_launch     boolean not null default false,

  -- A public GitHub or GitLab page, checked by the server before it is saved. NULL = cannot be remixed.
  repository_url  text,

  gallery_status  text not null default 'none'
    check (gallery_status in ('none', 'pending', 'approved', 'rejected')),

  -- Bytes of the stored build. 0 on a game published before this table existed: it was never measured.
  build_bytes     bigint not null default 0 check (build_bytes >= 0),
  published_at    timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  -- Set when staff took the game down. The row stays, so the same game cannot be published again.
  removed_at      timestamptz
);

create index if not exists published_games_user_idx on public.published_games(user_id, published_at desc);

-- The gallery grid and the review queue, newest first. Partial, like the index it replaces (0004).
create index if not exists published_games_gallery_idx
  on public.published_games(gallery_status, published_at desc)
  where gallery_status in ('approved', 'pending') and removed_at is null;

alter table public.published_games enable row level security;

-- The owner may READ their games. There is deliberately no write policy: a game is written only by the
-- server (service role), or an owner could approve their own gallery entry, undo a staff removal, or save
-- a repository address nobody checked. There is no public read policy either: the public sees a game
-- through the play page and the gallery, which choose the fields.
create policy "published_games: owner reads own" on public.published_games
  for select using (auth.uid() = user_id);

-- Every game that is online now keeps its link, card, gallery state and solo flag. A project whose game was
-- unpublished (`shared_at` is null) has no files and no working link, so it gets no record.
insert into public.published_games
  (share_id, user_id, title, description, slug, solo_launch, gallery_status, published_at, updated_at)
select
  share_id,
  user_id,
  coalesce(nullif(btrim(share_title), ''), name),
  share_description,
  share_slug,
  solo_launch,
  gallery_status,
  shared_at,
  shared_at
from public.projects
where share_id is not null and shared_at is not null
on conflict (share_id) do nothing;

-- A report is about the GAME. It used to require the project and was deleted with it, so deleting a project
-- would now erase the reports of a game that is still online. `project_id` stays (nullable) until the
-- migration that empties the project record.
alter table public.play_reports alter column project_id drop not null;
alter table public.play_reports drop constraint if exists play_reports_project_id_fkey;
alter table public.play_reports
  add constraint play_reports_project_id_fkey
  foreign key (project_id) references public.projects(id) on delete set null;

-- NOT VALID: an old report may name a game that was unpublished since. New reports are checked.
alter table public.play_reports
  add constraint play_reports_share_id_fkey
  foreign key (share_id) references public.published_games(share_id) on delete cascade
  not valid;

create index if not exists play_reports_share_idx on public.play_reports(share_id);
