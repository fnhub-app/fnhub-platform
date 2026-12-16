-- ============================================================================
-- FN Hub CONTROL PLANE -- monthly schedule for the Marketing directory agent.
-- Run in the fnhub-platform SQL Editor AFTER crm.sql, and after the
-- crm-directory-refresh function is deployed.
--
-- Before running, replace <CRON_SECRET> with the same value as the CRON_SECRET
-- Edge Function secret (the one recurring-invoices already uses).
--
-- Runs every 10 minutes on the 1st, 2nd and 3rd of each month. Each call checks
-- a small batch, and calls do nothing once every nation is checked for the month.
-- ============================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'crm-directory-monthly',
  '*/10 * 1-3 * *',
  $$
  select net.http_post(
    url     := 'https://dnaxulsdetlnpupegoiq.functions.supabase.co/crm-directory-refresh',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '<CRON_SECRET>'),
    body    := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- To stop it later:
--   select cron.unschedule('crm-directory-monthly');
