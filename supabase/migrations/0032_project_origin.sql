-- 0032 — how a project came to exist (SPEC §4.4a, §4.5.5; bridge-consent-import-gate T3, follow-up F4).
--
-- A new BabylonJS, Unity or Unreal project needs the Desktop Client Bridge (the creation gate), but an
-- import brings its own files and is not a new project, so it is not gated. The import used to be a flag
-- the client chose on the create and nothing recorded it. Recording it on the row lets `PATCH
-- /api/projects/:id` refuse to relabel a starter project to a gated platform while still letting an
-- import set the platform it detected once its files land.
--
-- One nullable text column, following `platform` (0031): a fact about the project, not a table.
--
-- NULL means the project was created from a starter — every row written before this migration, so no
-- backfill is needed and none is written. 'import' means an import. Only `POST /api/projects` writes it,
-- and only for a create that says `origin: 'import'` with the import template; there is no CHECK
-- constraint, so a new origin is a code change, not a migration.
alter table projects
  add column if not exists origin text;

comment on column projects.origin is
  'How the project came to exist: import, or NULL for a project created from a starter. Written only on create.';
