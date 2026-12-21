-- 070_codewrx_sign_in.sql — CODEWRX sign-in statements (codewrx-player-services D21). A statement signs a player
-- in once: its nonce is kept for a day, far longer than the two minutes a statement is valid.
create table if not exists codewrx_private.sign_in_statements (
  nonce text primary key,
  used_at timestamptz not null default now()
);
alter table codewrx_private.sign_in_statements enable row level security;

-- Marks a statement as used. Answers true the first time, false for a statement seen before.
create or replace function codewrx_private.use_sign_in_statement(nonce text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  inserted_rows bigint;
begin
  delete from codewrx_private.sign_in_statements as old where old.used_at < now() - interval '1 day';

  insert into codewrx_private.sign_in_statements (nonce) values (use_sign_in_statement.nonce)
  on conflict on constraint sign_in_statements_pkey do nothing;
  get diagnostics inserted_rows = row_count;

  return inserted_rows = 1;
end;
$$;

revoke all on codewrx_private.sign_in_statements from public, anon, authenticated;
grant all on codewrx_private.sign_in_statements to service_role;
revoke execute on function codewrx_private.use_sign_in_statement(text) from public, anon, authenticated;
grant execute on function codewrx_private.use_sign_in_statement(text) to service_role;
