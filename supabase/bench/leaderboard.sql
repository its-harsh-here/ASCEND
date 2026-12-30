-- Leaderboard read benchmark: 100k eligible players, 40 iterations per call; everything is rolled back.
-- Run: docker exec -i supabase_db_<project> psql -U postgres -q < supabase/bench/leaderboard.sql
begin;
set local session_replication_role = replica;  -- skip profile-creation triggers for bulk seed
insert into auth.users (id, email) select gen_random_uuid(), 'perf' || i || '@x.test' from generate_series(1, 100000) i;
insert into public.profiles (id, username, display_name, avatar_id, leaderboard_opt_in, created_at)
select u.id, 'p' || replace(left(u.id::text, 13), '-', ''), 'P', 'phoenix', true, now() - interval '3 days' from auth.users u where u.email like 'perf%';
insert into public.leaderboard_scores (period_kind, period_start, user_id, xp, quests, focus_minutes, reached_at, eligible)
select 'week', private.current_period_start('week'), u.id, (random() * 5000)::int, 1, (random() * 900)::int, now() - random() * interval '6 days', true
  from auth.users u where u.email like 'perf%';
set local session_replication_role = origin;
analyze public.leaderboard_scores;
select set_config('role', 'authenticated', true),
       set_config('request.jwt.claims', json_build_object('sub', (select user_id from public.leaderboard_scores order by xp limit 1 offset 50000), 'role', 'authenticated')::text, true);
create temp table t(fn text, ms float8);
do $$
declare t0 timestamptz; i int; j jsonb;
begin
  for i in 1..40 loop
    t0 := clock_timestamp(); perform public.get_leaderboard('week'); insert into t values ('top50', extract(epoch from clock_timestamp() - t0) * 1000);
    t0 := clock_timestamp(); perform public.get_rank_around_me('week'); insert into t values ('around_me_xp', extract(epoch from clock_timestamp() - t0) * 1000);
    t0 := clock_timestamp(); perform public.get_rank_around_me('week', 'focus'); insert into t values ('around_me_focus', extract(epoch from clock_timestamp() - t0) * 1000);
    j := public.get_leaderboard('week', 'xp', 2500, now() - interval '3 days', gen_random_uuid(), 50);
    t0 := clock_timestamp(); perform public.get_leaderboard('week', 'xp', 2500, now() - interval '3 days', gen_random_uuid(), 50); insert into t values ('deep_page', extract(epoch from clock_timestamp() - t0) * 1000);
  end loop;
end $$;
select fn, round(percentile_cont(0.5) within group (order by ms)::numeric, 1) p50, round(percentile_cont(0.95) within group (order by ms)::numeric, 1) p95 from t group by fn order by fn;
rollback;
