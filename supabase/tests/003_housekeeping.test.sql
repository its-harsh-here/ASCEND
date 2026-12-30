-- #13: the daily purge is scheduled, deletes only what's past retention, and isn't callable by clients.
begin;
select plan(9);

select is((select schedule from cron.job where jobname = 'ascend-sync-purge'), '23 3 * * *', 'purge job is scheduled daily');
select is((select command from cron.job where jobname = 'ascend-sync-purge'), 'select private.sync_purge()', 'job runs the purge');
select ok(not has_function_privilege('authenticated', 'private.sync_purge()', 'execute'), 'clients cannot run the purge');

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000c3', 'h@example.test');
insert into private.sync_mutations (user_id, mutation_id, result, received_at) values
  ('00000000-0000-0000-0000-0000000000c3', gen_random_uuid(), '{}', now() - interval '31 days'),
  ('00000000-0000-0000-0000-0000000000c3', gen_random_uuid(), '{}', now() - interval '29 days');
insert into public.synced_records (user_id, tbl, id, data, server_seq, deleted_at) values
  ('00000000-0000-0000-0000-0000000000c3', 'quests', 'old-tombstone', '{"id":"old-tombstone"}', 0, now() - interval '91 days'),
  ('00000000-0000-0000-0000-0000000000c3', 'quests', 'new-tombstone', '{"id":"new-tombstone"}', 0, now() - interval '89 days'),
  ('00000000-0000-0000-0000-0000000000c3', 'quests', 'live', '{"id":"live"}', 0, null);
insert into private.rate_hits (user_id, bucket, hit_at) values
  ('00000000-0000-0000-0000-0000000000c3', 'sync_push', now() - interval '2 days'),
  ('00000000-0000-0000-0000-0000000000c3', 'sync_push', now() - interval '1 minute');

select private.sync_purge();

select is((select count(*)::int from private.sync_mutations where user_id = '00000000-0000-0000-0000-0000000000c3'), 1, 'idempotency rows older than 30 days removed');
select ok(not exists (select 1 from public.synced_records where id = 'old-tombstone'), 'tombstones older than 90 days removed');
select ok(exists (select 1 from public.synced_records where id = 'new-tombstone'), 'recent tombstones kept');
select ok(exists (select 1 from public.synced_records where id = 'live'), 'live records never touched');
select is((select count(*)::int from private.rate_hits where user_id = '00000000-0000-0000-0000-0000000000c3'), 1, 'rate-limit samples older than a day removed');
select lives_ok($$ select cron.schedule('ascend-sync-purge', '23 3 * * *', $c$select private.sync_purge()$c$) $$, 're-scheduling by name is safe (migrations can re-run)');

select * from finish();
rollback;
