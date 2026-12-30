-- Phase 4 profiles: visibility matrix, stat filtering, validation, cooldowns, and no email anywhere.
begin;
select plan(30);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d1', 'owner@example.test', '{"full_name":"Owner"}'),
  ('00000000-0000-0000-0000-0000000000d2', 'viewer@example.test', '{"full_name":"Viewer"}');
update public.profiles set username = 'owner_one' where id = '00000000-0000-0000-0000-0000000000d1';
update public.profiles set username = 'viewer_two' where id = '00000000-0000-0000-0000-0000000000d2';
-- The owner's synced journal: 2 done quests (1 deleted), 25 focus minutes, 1 achievement, 70 xp (1 revoked event).
insert into public.synced_records (user_id, tbl, id, data, server_seq, deleted_at) values
  ('00000000-0000-0000-0000-0000000000d1', 'quests', 'q1', '{"id":"q1","status":"done"}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'quests', 'q2', '{"id":"q2","status":"done"}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'quests', 'q3', '{"id":"q3","status":"done"}', 0, now()),
  ('00000000-0000-0000-0000-0000000000d1', 'quests', 'q4', '{"id":"q4","status":"todo"}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'focusSessions', 'f1', '{"id":"f1","mode":"focus","actualMinutes":25}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'focusSessions', 'f2', '{"id":"f2","mode":"break","actualMinutes":5}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'achievements', 'first-quest', '{"id":"first-quest"}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'xpEvents', 'x1', '{"id":"x1","amount":50}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'xpEvents', 'x2', '{"id":"x2","amount":20}', 0, null),
  ('00000000-0000-0000-0000-0000000000d1', 'xpEvents', 'x3', '{"id":"x3","amount":999,"revoked":true}', 0, null);

-- Verified totals (Phase 5c: profile stats come from these, not from the journal rows above).
insert into public.leaderboard_scores (period_kind, period_start, user_id, xp, quests, focus_minutes)
values ('all', '1970-01-01', '00000000-0000-0000-0000-0000000000d1', 70, 2, 25)
on conflict (period_kind, period_start, user_id) do update set xp = 70, quests = 2, focus_minutes = 25;

create function pg_temp.act_as(uid uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true), set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
$$;
-- every key anywhere in a JSON value
create function pg_temp.all_keys(j jsonb) returns setof text language sql as $$
  with recursive t(v) as (select j union all select e.value from t, jsonb_each(case when jsonb_typeof(t.v) = 'object' then t.v else '{}' end) e)
  select k from t, jsonb_object_keys(case when jsonb_typeof(t.v) = 'object' then t.v else '{}' end) k
$$;

select ok(not has_function_privilege('anon', 'public.get_profile(text)', 'execute'), 'anon cannot read profiles');
select ok(not has_table_privilege('authenticated', 'public.profiles', 'update'), 'still no direct writes');

-- ── defaults: private ──
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1');
select is((public.get_profile('owner_one') ->> 'is_own')::boolean, true, 'owner sees their own private profile');
select is(public.get_profile('owner_one') -> 'stats', '{"xp":70,"quests":2,"focus":25,"achievements":1}'::jsonb, 'owner sees all stats: verified totals, plus the synced achievement count');
select is(public.get_profile('owner_one') -> 'settings' ->> 'profile_visibility', 'private', 'profiles start private');
select is((public.get_profile('owner_one') ->> 'stats_verified')::boolean, true, 'stats are labelled verified');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d2');
select is(public.get_profile('owner_one'), null, 'a private profile is invisible to others');
select is(public.get_profile('no_such_user'), null, 'unknown usernames look the same as private ones (no enumeration)');

-- ── friends = private until Phase 6 ──
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1');
select public.update_profile('{"profile_visibility":"friends"}');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d2');
select is(public.get_profile('owner_one'), null, '"friends" profiles stay hidden until friendships exist');

-- ── public, with selected stats ──
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1');
select public.update_profile('{"profile_visibility":"public","stat_visibility":["quests","focus"],"bio":"Learning  Kubernetes\u0007","country":"IN","showcase_achievements":["first-quest"]}');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d2');
select is(public.get_profile('OWNER_ONE') ->> 'display_name', 'Owner', 'a public profile is visible (username case-insensitive)');
select is(public.get_profile('owner_one') -> 'stats', '{"quests":2,"focus":25}'::jsonb, 'visitors see only the stats the owner chose');
select is(public.get_profile('owner_one') -> 'settings', null, 'visitors never see the owner''s settings');
select is(public.get_profile('owner_one') ->> 'bio', 'Learning  Kubernetes', 'bio control characters stripped');
select is(public.get_profile('owner_one') -> 'showcase', '["first-quest"]'::jsonb, 'showcase visible');
select is((public.get_profile('owner_one') ->> 'is_own')::boolean, false, 'is_own false for visitors');
select ok(not exists (select 1 from pg_temp.all_keys(public.get_profile('owner_one')) k where k ilike '%email%'), 'no email key in a visitor''s view');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1');
select ok(not exists (select 1 from pg_temp.all_keys(public.get_profile('owner_one')) k where k ilike '%email%'), 'no email key even in the owner''s view');
select public.update_profile('{"stat_visibility":["level"]}');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d2');
select is(public.get_profile('owner_one') -> 'stats', '{"xp":70}'::jsonb, '"level" shares xp (the level is derived from it)');

-- ── validation ──
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok($$ select public.update_profile('{"email":"x@y.z"}') $$, 'P0001', 'unknown_field:email', 'unknown fields rejected');
select throws_ok($$ select public.update_profile(jsonb_build_object('bio', repeat('a', 281))) $$, 'P0001', 'bio_too_long', 'bio length');
select throws_ok($$ select public.update_profile('{"country":"india"}') $$, 'P0001', 'invalid_country', 'country must be ISO alpha-2');
select throws_ok($$ select public.update_profile('{"avatar_id":"nope"}') $$, 'P0001', 'invalid_avatar', 'avatar must exist');
select throws_ok($$ select public.update_profile('{"stat_visibility":["email"]}') $$, 'P0001', 'invalid_stat', 'only known stats');
select throws_ok($$ select public.update_profile('{"showcase_achievements":["streak-100"]}') $$, 'P0001', 'showcase_not_unlocked', 'showcase only unlocked achievements');
select throws_ok($$ select public.update_profile('{"showcase_achievements":["a","b","c","d","e","f"]}') $$, 'P0001', 'showcase_too_long', 'showcase at most 5');
select throws_ok($$ select public.update_profile('{"profile_visibility":"everyone"}') $$, 'P0001', 'invalid_value', 'enum values checked');
select throws_ok($$ select public.update_profile('{"timezone":"Mars/Olympus"}') $$, 'P0001', 'invalid_timezone', 'IANA time zones only');
select public.update_profile('{"timezone":"Asia/Kolkata"}');
select throws_ok($$ select public.update_profile('{"timezone":"Europe/London"}') $$, 'P0001', 'timezone_cooldown', 'time zone changes have a 30-day cooldown');

-- ── username changes ──
select is(public.change_username('owner_renamed') ->> 'username', 'owner_renamed', 'first change allowed');
select throws_ok($$ select public.change_username('owner_again') $$, 'P0001', 'username_cooldown', 'then a 30-day cooldown');

select * from finish();
rollback;
