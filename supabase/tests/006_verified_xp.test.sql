-- Phase 5a: verified XP is computed by the server from synced records; caps, duplicates and timing hold.
begin;
select plan(38);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'xp@example.test'),
  ('00000000-0000-0000-0000-0000000000e2', 'other@example.test');

create function pg_temp.act_as(uid uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true), set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.push(tbl text, rid text, fields jsonb) returns jsonb language sql as $$
  select (public.sync_push(1, jsonb_build_array(jsonb_build_object('mutation_id', gen_random_uuid(), 'table', tbl, 'id', rid, 'op', 'upsert', 'fields', fields, 'base', '{}'::jsonb))) -> 'results') -> 0
$$;
create function pg_temp.del(tbl text, rid text) returns jsonb language sql as $$
  select (public.sync_push(1, jsonb_build_array(jsonb_build_object('mutation_id', gen_random_uuid(), 'table', tbl, 'id', rid, 'op', 'delete', 'fields', '{}'::jsonb, 'base', '{}'::jsonb))) -> 'results') -> 0
$$;
-- sync_stamp preserves first_seen_at on every update (the anti-cheat input can't be changed), so tests
-- back-date it with triggers off, as the owner, then return to acting as the player.
create function pg_temp.backdate(rid text, age interval) returns void language plpgsql as $$
declare r text := current_setting('role');
begin
  perform set_config('role', 'postgres', true);
  set local session_replication_role = replica;
  update public.synced_records set first_seen_at = now() - age where tbl = 'quests' and id = rid;
  set local session_replication_role = origin;
  perform set_config('role', r, true);
end $$;
-- A quest the server first saw an hour ago (old enough to count).
create function pg_temp.quest(rid text, difficulty text, extra jsonb default '{}') returns void language plpgsql as $$
begin
  perform pg_temp.push('quests', rid, jsonb_build_object('id', rid, 'title', rid, 'difficulty', difficulty) || extra);
  perform pg_temp.backdate(rid, interval '1 hour');
end $$;
create function pg_temp.event(qid text, kind text, at timestamptz default now()) returns jsonb language sql as $$
  select pg_temp.push('questCompletionEvents', gen_random_uuid()::text, jsonb_build_object('questId', qid, 'kind', kind, 'occurredAt', at))
$$;
create function pg_temp.ledger(qid text) returns public.verified_xp_ledger language sql as $$
  select * from public.verified_xp_ledger where source_kind = 'quest' and source_id = qid
$$;
-- leaderboard_scores is not readable by players (correctly), so the helper reads it as the owner.
create function pg_temp.score(kind public.period_kind default 'all') returns public.leaderboard_scores language plpgsql as $$
declare r text := current_setting('role'); out public.leaderboard_scores;
begin
  perform set_config('role', 'postgres', true);
  select * into out from public.leaderboard_scores where user_id = '00000000-0000-0000-0000-0000000000e1' and period_kind = kind;
  perform set_config('role', r, true);
  return out;
end $$;

select ok(not has_table_privilege('authenticated', 'public.leaderboard_scores', 'select'), 'scores are not directly readable');
select ok(not has_table_privilege('authenticated', 'public.verified_xp_ledger', 'insert'), 'no direct ledger writes');
select ok(not has_function_privilege('authenticated', 'private.credit_quest(uuid, text, timestamptz)', 'execute'), 'crediting is not callable');
select is((select count(*)::int from private.xp_rules), 6, 'six difficulty rules');

select pg_temp.act_as('00000000-0000-0000-0000-0000000000e1');

-- ── credit once, server rules ──
select pg_temp.quest('q1', 'medium');
select pg_temp.event('q1', 'complete');
select results_eq($$ select status::text, amount from pg_temp.ledger('q1') $$, $$ values ('credited', 50) $$, 'a completion credits the difficulty XP');
select results_eq($$ select xp, quests from pg_temp.score('all') $$, $$ values (50, 1) $$, 'all-time score updated in the same transaction');
select is((pg_temp.score('week')).xp, 50, 'weekly score too');
select is((pg_temp.score('month')).xp, 50, 'monthly score too');
select pg_temp.event('q1', 'complete');
select is((select count(*)::int from public.verified_xp_ledger where source_id = 'q1'), 1, 'completing twice never adds a second ledger row');
select is((pg_temp.score('all')).xp, 50, '…nor more XP');

-- ── reopen revokes; completing again restores the same row ──
select pg_temp.event('q1', 'reopen');
select is((pg_temp.ledger('q1')).status::text, 'revoked', 'reopen revokes');
select results_eq($$ select xp, quests from pg_temp.score('all') $$, $$ values (0, 0) $$, 'scores go back down');
select pg_temp.event('q1', 'complete');
select results_eq($$ select status::text, amount from pg_temp.ledger('q1') $$, $$ values ('credited', 50) $$, 're-completion restores the same row');
select is((select count(*)::int from public.verified_xp_ledger where source_id = 'q1'), 1, 'still one row');

-- ── the client's own XP settings are ignored ──
select pg_temp.quest('q2', 'hard', '{"xpReward": 99999}');
select pg_temp.event('q2', 'complete');
select is((pg_temp.ledger('q2')).amount, 100, 'xpReward overrides and multipliers are ignored: hard = 100');

-- ── rejections ──
select pg_temp.quest('rev', 'legendary', '{"origin": "revision"}');
select pg_temp.event('rev', 'complete');
select results_eq($$ select status::text, reason, amount from pg_temp.ledger('rev') $$, $$ values ('rejected', 'revision_quest', 0) $$, 'revision filler earns nothing');
select pg_temp.push('quests', 'fresh', '{"id":"fresh","title":"fresh","difficulty":"medium"}');
select pg_temp.event('fresh', 'complete');
select results_eq($$ select status::text, reason from pg_temp.ledger('fresh') $$, $$ values ('rejected', 'quest_too_new') $$, 'create-and-complete within 10 minutes is rejected');
select pg_temp.backdate('fresh', interval '20 minutes');
select pg_temp.event('fresh', 'complete');
select is((pg_temp.ledger('fresh')).status::text, 'credited', 'a rejected-as-new quest counts when completed again later');
select pg_temp.quest('old', 'medium');
select pg_temp.event('old', 'complete', now() - interval '8 days');
select is((pg_temp.ledger('old')).reason, 'stale_offline', 'completions claimed more than 7 days ago are not credited');
select pg_temp.event('ghost', 'complete');
select is((pg_temp.ledger('ghost')).reason, 'quest_unknown', 'an event for a quest the server never saw is rejected');
select pg_temp.quest('future', 'trivial');
select pg_temp.event('future', 'complete', now() + interval '3 days');
select ok((pg_temp.ledger('future')).occurred_at <= now(), 'a future client clock is clamped to now');

-- ── caps ──
select pg_temp.quest('leg1', 'legendary');
select pg_temp.quest('leg2', 'legendary');
select pg_temp.event('leg1', 'complete');
select pg_temp.event('leg2', 'complete');
select is((pg_temp.ledger('leg2')).reason, 'weekly_legendary_cap', 'one legendary per ISO week');
select pg_temp.quest('b1', 'boss'); select pg_temp.quest('b2', 'boss'); select pg_temp.quest('b3', 'boss'); select pg_temp.quest('b4', 'boss');
select set_config('role', 'postgres', true);
update private.config set value = '100000' where key = 'daily_quest_xp_cap'; -- isolate the boss cap
select pg_temp.act_as('00000000-0000-0000-0000-0000000000e1');
select pg_temp.event('b1', 'complete'); select pg_temp.event('b2', 'complete'); select pg_temp.event('b3', 'complete'); select pg_temp.event('b4', 'complete');
select results_eq($$ select status::text, reason, amount from pg_temp.ledger('b4') $$, $$ values ('capped', 'daily_boss_cap', 0) $$, 'at most 3 boss quests per day');
select set_config('role', 'postgres', true);
update private.config set value = '1500' where key = 'daily_quest_xp_cap';
select pg_temp.act_as('00000000-0000-0000-0000-0000000000e1');
select pg_temp.quest('m1', 'medium');
select pg_temp.event('m1', 'complete'); -- today's total is already well over 1,500 (bosses + legendary)
select results_eq($$ select status::text, reason from pg_temp.ledger('m1') $$, $$ values ('capped', 'daily_cap') $$, '1,500 verified quest XP per UTC day');

-- ── invariant: scores always equal the credited ledger ──
select is((pg_temp.score('all')).xp, (select sum(amount)::int from public.verified_xp_ledger where user_id = '00000000-0000-0000-0000-0000000000e1' and status = 'credited' and source_kind = 'quest'),
  'all-time XP equals the sum of credited ledger rows');

-- ── focus ──
select pg_temp.push('focusSessions', 'f1', jsonb_build_object('id','f1','mode','focus','actualMinutes',25,'plannedMinutes',25,'completed',true,'date','2026-12-30',
  'startedAt', now() - interval '2 hours', 'endedAt', now() - interval '95 minutes'));
select results_eq($$ select status::text, minutes, amount from public.verified_xp_ledger where source_id = 'f1' $$, $$ values ('credited', 25, 0) $$, 'focus credits minutes, not leaderboard XP');
select is((pg_temp.score('all')).focus_minutes, 25, 'focus minutes on the score');
select pg_temp.push('focusSessions', 'f2', jsonb_build_object('id','f2','mode','focus','actualMinutes',10,'startedAt', now() - interval '100 minutes', 'endedAt', now() - interval '90 minutes'));
select is((select reason from public.verified_xp_ledger where source_id = 'f2'), 'overlapping_session', 'overlapping sessions are rejected');
select pg_temp.push('focusSessions', 'f3', jsonb_build_object('id','f3','mode','focus','actualMinutes',300,'startedAt', now() - interval '60 minutes', 'endedAt', now() - interval '50 minutes'));
select is((select reason from public.verified_xp_ledger where source_id = 'f3'), 'minutes_exceed_duration', 'minutes cannot exceed the session length');
select pg_temp.push('focusSessions', 'brk', jsonb_build_object('id','brk','mode','break','actualMinutes',5,'startedAt', now() - interval '30 minutes', 'endedAt', now() - interval '25 minutes'));
select is((select count(*)::int from public.verified_xp_ledger where source_id = 'brk'), 0, 'breaks are not recorded');
select pg_temp.del('focusSessions', 'f1');
select results_eq($$ select status::text from public.verified_xp_ledger where source_id = 'f1' $$, $$ values ('revoked') $$, 'deleting a session revokes its minutes');
select is((pg_temp.score('all')).focus_minutes, 0, 'and they leave the score');
select is(pg_temp.push('focusSessions', 'bad', '{"id":"bad","mode":"focus","actualMinutes":5,"startedAt":"yesterday-ish","endedAt":"soon"}') ->> 'status', 'applied',
  'malformed client timestamps never block the sync itself');

-- ── eligibility (denormalized) ──
select set_config('role', 'postgres', true);
update public.profiles set leaderboard_opt_in = true where id = '00000000-0000-0000-0000-0000000000e1';
select is((pg_temp.score('all')).eligible, false, 'opted in but the account is under 24 h old: not eligible yet');
update public.profiles set created_at = now() - interval '2 days', leaderboard_opt_in = false where id = '00000000-0000-0000-0000-0000000000e1';
update public.profiles set leaderboard_opt_in = true where id = '00000000-0000-0000-0000-0000000000e1';
select is((pg_temp.score('all')).eligible, true, 'opted in and old enough: eligible');
update public.profiles set flagged = true where id = '00000000-0000-0000-0000-0000000000e1';
select is((pg_temp.score('all')).eligible, false, 'flagged accounts are hidden');

-- ── privacy ──
select pg_temp.act_as('00000000-0000-0000-0000-0000000000e2');
select is((select count(*)::int from public.verified_xp_ledger), 0, 'nobody else can read your ledger');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000e1');
select is((public.my_verified_xp() -> 'all' ->> 'xp')::int, (pg_temp.score('all')).xp, 'my_verified_xp reports your own totals');

select * from finish();
rollback;
