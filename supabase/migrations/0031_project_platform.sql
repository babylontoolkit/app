-- 0031 — the game platform a project is built on (SPEC §4.4, follow-up F1 "game platform pill").
--
-- A project is created from one of four starters — BabylonJS (the default), three.js, Unreal Engine or
-- Unity. They share one React app shell and differ only in the viewer, so the platform is a plain fact
-- about the project that every later step reads: which starter it was cloned from, which agent notes
-- and read-only zones apply, and how `check_game` probes it.
--
-- One nullable text column, following `creation_handoff` (0016): a fact about the project, not a table.
--
-- 🔴 NULL READS AS 'babylonjs'. Every project created before this migration was a BabylonJS project, so
-- no backfill is needed and none is written — the server maps NULL to 'babylonjs' when it reads a row.
-- Values are validated by `POST /api/projects` against the platform list; there is no CHECK constraint,
-- so adding a fifth platform is a code change, not a migration.
alter table projects
  add column if not exists platform text;

comment on column projects.platform is
  'Game platform the project is built on: babylonjs | threejs | unreal | unity. NULL reads as babylonjs.';
