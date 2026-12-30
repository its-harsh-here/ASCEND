-- ASCEND · Scheduled database housekeeping (#13)
--
-- Without this, three tables grow forever on the free tier:
--   private.sync_mutations   one idempotency row per pushed change   → kept 30 days (replays only matter briefly)
--   public.synced_records    tombstones (deleted_at set)             → kept 90 days (devices offline longer re-download)
--   private.rate_hits        rate-limit samples                      → kept 1 day (windows are ≤ 1 minute)
-- pg_cron runs the purge daily; the job is created here, so a fresh project gets it from migrations alone.

create extension if not exists pg_cron;

create or replace function private.sync_purge() returns void
language sql set search_path = '' as $$
  delete from private.sync_mutations where received_at < now() - interval '30 days';
  delete from public.synced_records where deleted_at < now() - interval '90 days';
  delete from private.rate_hits where hit_at < now() - interval '1 day';
$$;
revoke execute on function private.sync_purge() from public, anon, authenticated;

-- Daily at 03:23 UTC (08:53 IST), off the hour to avoid the platform's busiest minute.
-- cron.schedule with a name replaces an existing job of that name, so re-running is safe.
select cron.schedule('ascend-sync-purge', '23 3 * * *', $$select private.sync_purge()$$);
