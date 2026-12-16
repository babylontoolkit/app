-- codewrx Game Backend kit — 090: the job that keeps the pass fresh (D36). Always the LAST kit file.
--
-- Every 10 minutes `codewrx-pass` asks the `codewrx` function to refresh the pass. The function decides
-- whether codewrx needs to be asked at all (about once a day for an active backend), so the job itself is
-- cheap.
--
-- 🔴 No secret is written into the job. The function URL and the admin key are read from Vault
-- (`codewrx:function_url`, `codewrx:admin_key`) each time the job runs, so `cron.job.command` holds only
-- the names.
--
-- Supabase only (pg_cron, pg_net, Vault). Safe to run again: the old job is removed first, then made anew.
select cron.unschedule('codewrx-pass')
 where exists (select 1 from cron.job where jobname = 'codewrx-pass');

select cron.schedule(
  'codewrx-pass',
  '*/10 * * * *',
  $$select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'codewrx:function_url')
             || '/pass/refresh',
      headers := jsonb_build_object(
        'x-codewrx-admin-key',
        (select decrypted_secret from vault.decrypted_secrets where name = 'codewrx:admin_key'),
        'content-type',
        'application/json'
      ),
      body := '{}'::jsonb
    )$$
);
