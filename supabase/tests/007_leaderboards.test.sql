-- Phase 5b: rankings, ties, keyset pagination, around-me, eligibility, snapshots → rank delta, anomaly flags, audit.
begin;
select plan(35);

-- Six players. Scores are seeded directly (crediting itself is covered by 006).
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-0000000001' || lpad(i::text, 2, '0'))::uuid, 'lb' || i || '@example.test' from generate_series(1, 6) i;
update public.profiles set username = 'lb_' || right(id::text, 2), display_name = 'Player ' || right(id::text, 2),
       created_at = now() - interval '3 days', leaderboard_opt_in = true
 where id::text like '00000000-0000-0000-0000-0000000001%';

create function pg_temp.uid(i int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000001' || lpad(i::text, 2, '0'))::uuid $$;
create function pg_temp.seed(i int, xp int, focus int, at timestamptz) returns void language sql as $$
  insert into public.leaderboard_scores (period_kind, period_start, user_id, xp, quests, focus_minutes, reached_at, eligible)
  values ('week', private.current_period_start('week'), pg_temp.uid(i), xp, 1, focus, at, private.is_eligible(pg_temp.uid(i)))
$$;
create function pg_temp.act_as(uid uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true), set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.as_owner() returns void language sql as $$ select set_config('role', 'postgres', true) $$;
create function pg_temp.names(j jsonb) returns text language sql as $$ select string_agg(r ->> 'username', ',' order by (r ->> 'rank')::int) from jsonb_array_elements(j -> 'rows') r $$;

-- 01: 500 xp · 02 & 03 tie on 300 (03 got there first) · 04: 100 · 05: 0 (not on the board) · 06: opted out.
select pg_temp.seed(1, 500, 10, now() - interval '5 hours');
select pg_temp.seed(2, 300, 90, now() - interval '1 hour');
select pg_temp.seed(3, 300, 40, now() - interval '2 hours');
select pg_temp.seed(4, 100, 90, now() - interval '3 hours');
select pg_temp.seed(5, 0, 0, now());
update public.profiles set leaderboard_opt_in = false where id = pg_temp.uid(6);
select pg_temp.seed(6, 900, 0, now());

select ok(not has_function_privilege('anon', 'public.get_leaderboard(public.period_kind, text, integer, timestamptz, uuid, integer)', 'execute'), 'signed-out visitors cannot read boards');
select ok(not has_table_privilege('authenticated', 'public.leaderboard_snapshots', 'select'), 'snapshots are not directly readable');
select ok(not has_table_privilege('authenticated', 'public.audit_events', 'select'), 'audit log is not readable by players');
select ok(not has_function_privilege('authenticated', 'private.flag_anomalies()', 'execute'), 'flagging is not callable');

select pg_temp.act_as(pg_temp.uid(4));
select is(pg_temp.names(public.get_leaderboard('week')), 'lb_01,lb_03,lb_02,lb_04', 'ordered by XP; a tie goes to whoever got there first; zero and opted-out players are absent');
select is((public.get_leaderboard('week') -> 'rows' -> 1 ->> 'rank')::int, 2, 'ranks are positions');
select is((select r ->> 'is_me' from jsonb_array_elements(public.get_leaderboard('week') -> 'rows') r where r ->> 'username' = 'lb_04'), 'true', 'your own row is marked');
select is((select count(*)::int from jsonb_array_elements(public.get_leaderboard('week') -> 'rows') r, jsonb_object_keys(r) k
            where k not in ('rank','username','display_name','avatar_id','value','reached_at','user_id','is_me','rank_delta')), 0, 'rows carry only public fields');
select is(pg_temp.names(public.get_leaderboard('week', 'focus')), 'lb_04,lb_02,lb_03,lb_01', 'focus board orders by minutes (ties: first there)');

-- keyset pagination: two pages of two, continuous ranks, no overlap
create temp table p1 as select public.get_leaderboard('week', 'xp', null, null, null, 2) j;
select is(pg_temp.names((select j from p1)), 'lb_01,lb_03', 'page 1');
select is(((select j from p1) ->> 'has_more')::boolean, true, 'page 1 says there is more');
select is(pg_temp.names(public.get_leaderboard('week', 'xp',
  ((select j from p1) -> 'rows' -> 1 ->> 'value')::int, ((select j from p1) -> 'rows' -> 1 ->> 'reached_at')::timestamptz,
  ((select j from p1) -> 'rows' -> 1 ->> 'user_id')::uuid, 2)), 'lb_02,lb_04', 'page 2 continues exactly after the cursor (through the tie)');
select is((public.get_leaderboard('week', 'xp',
  ((select j from p1) -> 'rows' -> 1 ->> 'value')::int, ((select j from p1) -> 'rows' -> 1 ->> 'reached_at')::timestamptz,
  ((select j from p1) -> 'rows' -> 1 ->> 'user_id')::uuid, 2) -> 'rows' -> 0 ->> 'rank')::int, 3, 'page 2 ranks continue from page 1');
select is((public.get_leaderboard('week', 'xp', null, null, null, 1000) -> 'rows' ->> 0) is not null, true, 'page size is clamped, not rejected');
select throws_ok($$ select public.get_leaderboard('week', 'coins') $$, '22023', 'invalid_metric', 'unknown metrics are rejected');

-- around me
select is((public.get_rank_around_me('week') ->> 'rank')::int, 4, 'your rank');
select is(pg_temp.names(public.get_rank_around_me('week')), 'lb_03,lb_02,lb_04', 'two above you, then you (nobody below)');
select is((public.get_rank_around_me('week') ->> 'total')::int, 4, 'board size');
select pg_temp.act_as(pg_temp.uid(1));
select is(pg_temp.names(public.get_rank_around_me('week')), 'lb_01,lb_03,lb_02', 'at the top: you, then two below');
select pg_temp.act_as(pg_temp.uid(5));
select is(public.get_rank_around_me('week') ->> 'status', 'no_score_yet', 'no score yet: explained, not ranked');
select pg_temp.act_as(pg_temp.uid(6));
select is(public.get_rank_around_me('week') ->> 'status', 'not_opted_in', 'opted out: explained');
select is(public.set_leaderboard_opt_in(true) ->> 'status', 'ranked', 'opting in puts you on the board immediately');
select is(pg_temp.names(public.get_leaderboard('week', 'xp', null, null, null, 1)), 'lb_06', '…at the top with 900');
select public.set_leaderboard_opt_in(false);
select is(pg_temp.names(public.get_leaderboard('week', 'xp', null, null, null, 1)), 'lb_01', 'opting out removes you immediately');

-- new accounts wait 24 h; the hourly refresh lets them in
select pg_temp.as_owner();
update public.profiles set created_at = now() - interval '1 hour' where id = pg_temp.uid(4);
update public.profiles set leaderboard_opt_in = false where id = pg_temp.uid(4);
update public.profiles set leaderboard_opt_in = true where id = pg_temp.uid(4);
select pg_temp.act_as(pg_temp.uid(4));
select is(public.get_rank_around_me('week') ->> 'status', 'account_too_new', 'accounts under 24 hours old are not ranked yet');
select ok(public.get_rank_around_me('week') ->> 'eligible_at' is not null, '…and are told when they will be');
select pg_temp.as_owner();
update public.profiles set created_at = now() - interval '25 hours' where id = pg_temp.uid(4);
select ok(private.refresh_eligibility() >= 1, 'the hourly refresh admits accounts that crossed 24 hours');
select pg_temp.act_as(pg_temp.uid(4));
select is(public.get_rank_around_me('week') ->> 'status', 'ranked', '…so they are ranked');

-- snapshot → rank delta
select pg_temp.as_owner();
select ok(private.leaderboard_snapshot() > 0, 'daily snapshot records start-of-day ranks');
update public.leaderboard_scores set xp = 600, reached_at = now() where user_id = pg_temp.uid(4) and period_kind = 'week';
select pg_temp.act_as(pg_temp.uid(4));
select is((public.get_leaderboard('week') -> 'rows' -> 0 ->> 'rank_delta')::int, 3, 'climbing from 4th to 1st shows +3');

-- anomaly flags: daily cap hit on 5 of the last 7 days
select pg_temp.as_owner();
insert into public.verified_xp_ledger (user_id, source_kind, source_id, amount, occurred_at, day, week_start, month_start, status, reason)
select pg_temp.uid(2), 'quest', 'cap' || d, 0, now() - make_interval(days => d), (now() - make_interval(days => d))::date, current_date, current_date, 'capped', 'daily_cap'
  from generate_series(1, 5) d;
select is(private.flag_anomalies(), 1, 'a player at the daily cap on 5 of 7 days is flagged');
select is((select flagged from public.profiles where id = pg_temp.uid(2)), true, '…on their profile');
select is((select kind from public.audit_events where user_id = pg_temp.uid(2) and kind = 'auto_flag'), 'auto_flag', '…with an audit record');
select pg_temp.act_as(pg_temp.uid(2));
select is(public.get_rank_around_me('week') ->> 'status', 'under_review', 'flagged players see "under review"');
select ok(position('lb_02' in coalesce(pg_temp.names(public.get_leaderboard('week')), '')) = 0, '…and are hidden from the public board');

select * from finish();
rollback;
