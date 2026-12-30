-- Phase 5c: profile stats are the server's verified totals; journal numbers can't inflate them.
begin;
select plan(5);
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f1', 'vp@example.test'), ('00000000-0000-0000-0000-0000000000f2', 'vv@example.test');
update public.profiles set username = 'vp_owner', profile_visibility = 'public', stat_visibility = array['level', 'quests', 'achievements']
 where id = '00000000-0000-0000-0000-0000000000f1';
update public.profiles set username = 'vp_viewer' where id = '00000000-0000-0000-0000-0000000000f2';
-- A journal claiming a fortune: 1,000,000 XP of xpEvents, 50 "done" quests, a 10,000-minute focus session.
insert into public.synced_records (user_id, tbl, id, data, server_seq) values
  ('00000000-0000-0000-0000-0000000000f1', 'xpEvents', 'x', '{"id":"x","amount":1000000}', 0),
  ('00000000-0000-0000-0000-0000000000f1', 'focusSessions', 'big', '{"id":"big","mode":"focus","actualMinutes":10000}', 0),
  ('00000000-0000-0000-0000-0000000000f1', 'achievements', 'first-quest', '{"id":"first-quest"}', 0);
insert into public.synced_records (user_id, tbl, id, data, server_seq)
select '00000000-0000-0000-0000-0000000000f1', 'quests', 'q' || i, jsonb_build_object('id', 'q' || i, 'status', 'done'), 0 from generate_series(1, 50) i;

select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);
select is(public.get_profile('vp_owner') -> 'stats', '{"xp":0,"quests":0,"focus":0,"achievements":1}'::jsonb, 'journal XP, quest counts and focus are not trusted');

select set_config('role', 'postgres', true);
insert into public.leaderboard_scores (period_kind, period_start, user_id, xp, quests, focus_minutes)
values ('all', '1970-01-01', '00000000-0000-0000-0000-0000000000f1', 350, 4, 90);
select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f2","role":"authenticated"}', true);
select is(public.get_profile('vp_owner') -> 'stats', '{"xp":350,"quests":4,"achievements":1}'::jsonb, 'visitors see the verified totals they were allowed');
select is((public.get_profile('vp_owner') ->> 'stats_verified')::boolean, true, 'labelled verified');
select is(public.get_profile('vp_owner') -> 'self_reported', '["achievements"]'::jsonb, 'the achievement count is marked self-reported');
select set_config('role', 'postgres', true);
update public.profiles set stat_visibility = array['quests'] where id = '00000000-0000-0000-0000-0000000000f1';
select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f2","role":"authenticated"}', true);
select ok(public.get_profile('vp_owner') -> 'self_reported' is null, 'no self-reported marker when no self-reported stat is shown');

select * from finish();
rollback;
