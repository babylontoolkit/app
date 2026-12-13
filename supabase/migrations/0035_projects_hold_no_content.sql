-- 0035 — the server keeps no project content (SPEC §4.5.4d, local-project-creator T11).
--
-- A project lives on its owner's computer: its files, name, first request, repository link and conversations
-- are in its own folder. What stays here says that a project or a chat EXISTS: ids, owner, template, platform,
-- origin, the step numbers of the first build, and what billing needs (`managed_session_id`,
-- `managed_settled_at`). A published game has had its own record since 0034.
--
-- ⚠️ This deletes data for good. Export first what is wanted.
--
-- Everything is dropped by name and without CASCADE, so something nobody knew about stops the migration
-- instead of disappearing with it.

-- ------------------------------------------------------------------------------------------------ checks
-- The share columns are about to go, so every game that is online must have its own record by now. Without
-- one its link would die. This runs first: when it fails, nothing has been changed.
do $$
declare
  missing_share_ids text;
begin
  select string_agg(project.share_id, ', ' order by project.share_id)
    into missing_share_ids
    from public.projects project
   where project.share_id is not null
     and project.shared_at is not null
     and not exists (
       select 1 from public.published_games game where game.share_id = project.share_id
     );

  if missing_share_ids is not null then
    raise exception 'These shared games have no record in published_games: %', missing_share_ids
      using hint = 'Online: insert the record the way 0034 does. Taken offline on purpose since 0034: set projects.shared_at to null.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------- what must be kept first
-- A remix did not pay for a starter, and `remixed_from` is how `isTemplateProject` knows it. `origin` says the
-- same thing and stays, so the answer is the same after the column is gone.
update public.projects
   set origin = 'import'
 where remixed_from is not null
   and origin is distinct from 'import';

-- The first build keeps its steps and results, never the user's words. An empty object still means "created,
-- not built yet", so the value is never turned into null here.
update public.projects
   set creation_handoff = creation_handoff - 'userPrompt' - 'brief'
 where jsonb_typeof(creation_handoff) = 'object'
   and creation_handoff ?| array['userPrompt', 'brief'];

-- ------------------------------------------------------------------------------------------------ projects
-- This rule let anyone read a shared project's whole row. Games are read through `published_games` now.
drop policy if exists "projects: public read when shared" on public.projects;

drop index if exists public.projects_share_id_idx;
drop index if exists public.projects_gallery_idx;
drop index if exists public.projects_linked_idx;

alter table public.projects
  drop constraint if exists projects_share_id_key,
  drop constraint if exists projects_gallery_status_check,
  drop constraint if exists projects_link_complete_check,
  drop constraint if exists projects_provider_check,
  drop constraint if exists projects_remixed_from_fkey;

alter table public.projects
  -- in the project's folder
  drop column if exists name,
  drop column if exists provider,
  drop column if exists linked_repo,
  drop column if exists linked_branch,
  drop column if exists last_synced_commit_sha,
  drop column if exists github_installation_ref,
  drop column if exists auto_push,
  -- in `published_games`
  drop column if exists share_id,
  drop column if exists share_slug,
  drop column if exists share_title,
  drop column if exists share_description,
  drop column if exists shared_at,
  drop column if exists solo_launch,
  drop column if exists gallery_status,
  -- nothing reads these: a remix downloads a public repository
  drop column if exists remixed_from,
  drop column if exists remix_seed_at;

-- A report is about a game. Nothing writes this link since 0034.
alter table public.play_reports drop constraint if exists play_reports_project_id_fkey;
alter table public.play_reports drop column if exists project_id;

-- --------------------------------------------------------------------------------------------------- chats
-- The row is what an AI session is billed by. Its title and length are in the chat's file. The trigger that
-- protects the session on a move (`chats_forget_session_on_rehome`) and both indexes stay.
alter table public.chats
  drop column if exists title,
  drop column if exists message_count;

-- ------------------------------------------------------------------------------------------------- uploads
-- Uploads are written straight into the project's folder.
drop policy if exists "user_assets: owner full access" on public.user_assets;
drop table if exists public.user_assets;

-- -------------------------------------------------------------------------------------------- desktop jobs
-- A job's output is kept only until the chat has it. The server empties new ones itself.
update public.bridge_jobs
   set result_text = null,
       error = null
 where reported_at is not null
   and (result_text is not null or error is not null);
