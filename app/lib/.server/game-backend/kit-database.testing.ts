/**
 * The Game Backend kit in an embedded Postgres (PGlite), for tests that need its real SQL. Only specs import this.
 */
import { PGlite } from '@electric-sql/pglite';
import { KIT_SQL_FILES } from './kit-manifest';

/** The parts of Supabase the kit leans on. */
export const SUPABASE_PRELUDE = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create role supabase_auth_admin;
  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    raw_app_meta_data jsonb not null default '{}'::jsonb,
    raw_user_meta_data jsonb not null default '{}'::jsonb,
    email_confirmed_at timestamptz,
    created_at timestamptz not null default clock_timestamp()
  );
  create table auth.identities (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users on delete cascade,
    provider text not null,
    provider_id text not null,
    identity_data jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default clock_timestamp()
  );
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
  create schema vault;
  create table vault.secrets (
    id uuid primary key default gen_random_uuid(), name text unique, description text, secret text not null);
  create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
  create publication supabase_realtime;
`;

/**
 * A new Supabase project's database with the kit installed, without the files only Supabase itself can run.
 * @returns The database. Each call opens a fresh one; close it when done.
 */
export async function openKitDatabase(): Promise<PGlite> {
  const database = new PGlite();

  await database.exec(SUPABASE_PRELUDE);

  for (const file of KIT_SQL_FILES.filter((kitFile) => !kitFile.supabaseOnly)) {
    await database.exec(file.sql);
  }

  return database;
}
