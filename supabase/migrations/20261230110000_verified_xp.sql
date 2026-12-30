-- ASCEND 2.0 · Phase 5a · Verified XP (#27; DATABASE §5.1–5.4, adapted to the ADR-017 record store)
--
-- The client's own XP (settings multipliers, xp overrides, its xpEvents ledger) is never trusted for anything
-- public. Verified XP is computed HERE, by triggers on the synced records that prove work happened:
--   * a 'complete' quest-completion event → credit the quest's difficulty XP (server rules), once per quest;
--   * a 'reopen' event → revoke it; completing again restores the same ledger row (never a duplicate);
--   * a focus session → credit its minutes (focus has its own metric; it is not leaderboard XP).
-- Every decision is recorded in verified_xp_ledger with a status and reason, so a player can see why something
-- didn't count. leaderboard_scores is updated in the same transaction.

create type public.period_kind as enum ('week', 'month', 'all');
create type public.xp_source_kind as enum ('quest', 'focus', 'bonus');
create type public.xp_status as enum ('credited', 'revoked', 'capped', 'rejected');

-- Server constants (fixture: supabase/tests/fixtures/xp_rules.json).
create table private.xp_rules (difficulty text primary key, xp integer not null check (xp between 0 and 500));
insert into private.xp_rules (difficulty, xp) values
  ('trivial', 10), ('easy', 25), ('medium', 50), ('hard', 100), ('boss', 250), ('legendary', 500);
insert into private.config (key, value) values
  ('daily_quest_xp_cap', '1500'), ('daily_boss_cap', '3'), ('weekly_legendary_cap', '1'),
  ('daily_focus_minutes_cap', '480'), ('min_quest_age_minutes', '10'), ('max_offline_age_days', '7');

create function private.cfg_int(k text) returns integer
language sql stable set search_path = '' as $$ select (c.value #>> '{}')::integer from private.config c where c.key = k $$;

alter table public.profiles add column flagged boolean not null default false;

create table public.verified_xp_ledger (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  source_kind public.xp_source_kind not null,
  source_id   text not null,
  amount      integer not null default 0 check (amount between 0 and 500),
  minutes     integer not null default 0 check (minutes between 0 and 1440),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  day         date not null,          -- UTC day of occurred_at (caps)
  week_start  date not null,          -- ISO week (Monday), UTC
  month_start date not null,
  status      public.xp_status not null,
  reason      text,
  difficulty  text,
  -- THE duplicate-reward guarantee: one row per source, ever. Re-completion updates it.
  unique (user_id, source_kind, source_id)
);
create index verified_xp_ledger_day_idx on public.verified_xp_ledger (user_id, day) where status = 'credited';
alter table public.verified_xp_ledger enable row level security;
alter table public.verified_xp_ledger force row level security;
create policy ledger_owner_read on public.verified_xp_ledger for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.verified_xp_ledger from public, anon, authenticated;
grant select on public.verified_xp_ledger to authenticated;

create table public.leaderboard_scores (
  period_kind   public.period_kind not null,
  period_start  date not null,                    -- 1970-01-01 for 'all'
  user_id       uuid not null references auth.users (id) on delete cascade,
  xp            integer not null default 0 check (xp >= 0),
  quests        integer not null default 0 check (quests >= 0),
  focus_minutes integer not null default 0 check (focus_minutes >= 0),
  reached_at    timestamptz not null default now(), -- when xp last rose: tie-break (first there ranks higher)
  eligible      boolean not null default false,     -- opted in, not flagged, account ≥ 24 h (denormalized, spike P0-04)
  primary key (period_kind, period_start, user_id)
);
create index lb_rank_idx on public.leaderboard_scores (period_kind, period_start, xp desc, reached_at asc, user_id) where eligible;
create index lb_focus_idx on public.leaderboard_scores (period_kind, period_start, focus_minutes desc, reached_at asc, user_id) where eligible;
alter table public.leaderboard_scores enable row level security;
alter table public.leaderboard_scores force row level security;
revoke all on public.leaderboard_scores from public, anon, authenticated; -- read only through ranking RPCs (5b)

create function private.is_eligible(uid uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select p.leaderboard_opt_in and not p.flagged and p.created_at <= now() - interval '24 hours'
                   from public.profiles p where p.id = uid), false)
$$;

-- Add a delta to the three period rows of a ledger entry.
create function private.bump_scores(uid uuid, week date, month date, d_xp integer, d_quests integer, d_minutes integer) returns void
language plpgsql set search_path = '' as $$
declare k public.period_kind; ps date; elig boolean := private.is_eligible(uid);
begin
  foreach k in array array['week', 'month', 'all']::public.period_kind[] loop
    ps := case k when 'week' then week when 'month' then month else date '1970-01-01' end;
    insert into public.leaderboard_scores as s (period_kind, period_start, user_id, xp, quests, focus_minutes, reached_at, eligible)
    values (k, ps, uid, greatest(d_xp, 0), greatest(d_quests, 0), greatest(d_minutes, 0), now(), elig)
    on conflict (period_kind, period_start, user_id) do update set
      xp = greatest(s.xp + d_xp, 0),
      quests = greatest(s.quests + d_quests, 0),
      focus_minutes = greatest(s.focus_minutes + d_minutes, 0),
      reached_at = case when d_xp > 0 or d_minutes > 0 then now() else s.reached_at end,
      eligible = elig;
  end loop;
end $$;

-- Rules 1–4 of DATABASE §5.3 for one quest completion event.
create function private.credit_quest(uid uuid, quest_id text, event_at timestamptz) returns void
language plpgsql set search_path = '' as $$
declare
  q public.synced_records;
  diff text;
  base integer;
  occurred timestamptz;
  d date; wk date; mo date;
  existing public.verified_xp_ledger;
  status public.xp_status := 'credited';
  why text;
  amount integer;
  day_total integer;
begin
  select * into q from public.synced_records r where r.user_id = uid and r.tbl = 'quests' and r.id = quest_id;
  select * into existing from public.verified_xp_ledger l where l.user_id = uid and l.source_kind = 'quest' and l.source_id = quest_id for update;
  if found and existing.status = 'credited' then return; end if; -- already counted: completing twice never pays twice

  diff := coalesce(q.data ->> 'difficulty', 'medium');
  select r.xp into base from private.xp_rules r where r.difficulty = diff;
  base := coalesce(base, 0);
  -- The client's clock is advisory: clamp to [first time the server saw the quest, now].
  occurred := least(greatest(coalesce(event_at, now()), coalesce(q.first_seen_at, now())), now());
  d := (occurred at time zone 'UTC')::date;
  wk := date_trunc('week', occurred at time zone 'UTC')::date;
  mo := date_trunc('month', occurred at time zone 'UTC')::date;

  if q.id is null or q.deleted_at is not null then
    status := 'rejected'; why := 'quest_unknown';
  elsif q.data ->> 'origin' = 'revision' then
    status := 'rejected'; why := 'revision_quest';           -- auto-generated filler earns no verified XP
  elsif now() - q.first_seen_at < make_interval(mins => private.cfg_int('min_quest_age_minutes')) then
    status := 'rejected'; why := 'quest_too_new';            -- blocks create-and-complete farming
  elsif coalesce(event_at, now()) < now() - make_interval(days => private.cfg_int('max_offline_age_days')) then
    status := 'rejected'; why := 'stale_offline';
  else
    select coalesce(sum(l.amount), 0) into day_total from public.verified_xp_ledger l
     where l.user_id = uid and l.day = d and l.source_kind = 'quest' and l.status = 'credited';
    if day_total + base > private.cfg_int('daily_quest_xp_cap') then
      status := 'capped'; why := 'daily_cap';
    elsif diff = 'boss' and (select count(*) from public.verified_xp_ledger l where l.user_id = uid and l.day = d
                              and l.difficulty = 'boss' and l.status = 'credited') >= private.cfg_int('daily_boss_cap') then
      status := 'capped'; why := 'daily_boss_cap';
    elsif diff = 'legendary' and (select count(*) from public.verified_xp_ledger l where l.user_id = uid and l.week_start = wk
                                   and l.difficulty = 'legendary' and l.status = 'credited') >= private.cfg_int('weekly_legendary_cap') then
      status := 'capped'; why := 'weekly_legendary_cap';
    end if;
  end if;
  amount := case when status = 'credited' then base else 0 end;

  insert into public.verified_xp_ledger as l (user_id, source_kind, source_id, amount, occurred_at, day, week_start, month_start, status, reason, difficulty)
  values (uid, 'quest', quest_id, amount, occurred, d, wk, mo, status, why, diff)
  on conflict (user_id, source_kind, source_id) do update set
    amount = excluded.amount, occurred_at = excluded.occurred_at, received_at = now(), day = excluded.day,
    week_start = excluded.week_start, month_start = excluded.month_start, status = excluded.status,
    reason = excluded.reason, difficulty = excluded.difficulty;

  if status = 'credited' then perform private.bump_scores(uid, wk, mo, amount, 1, 0); end if;
end $$;

create function private.revoke_source(uid uuid, kind public.xp_source_kind, sid text, why text) returns void
language plpgsql set search_path = '' as $$
declare l public.verified_xp_ledger;
begin
  select * into l from public.verified_xp_ledger x where x.user_id = uid and x.source_kind = kind and x.source_id = sid for update;
  if not found or l.status <> 'credited' then return; end if;
  update public.verified_xp_ledger x set status = 'revoked', reason = why where x.id = l.id;
  perform private.bump_scores(uid, l.week_start, l.month_start, -l.amount, case when kind = 'quest' then -1 else 0 end, -l.minutes);
end $$;

-- Rule 6: focus minutes, capped per UTC day, sessions must have ended, no overlap with an already-credited session.
create function private.credit_focus(uid uuid, sid text, data jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  started timestamptz; ended timestamptz; mins integer; day_total integer;
  d date; wk date; mo date; status public.xp_status := 'credited'; why text;
begin
  if exists (select 1 from public.verified_xp_ledger l where l.user_id = uid and l.source_kind = 'focus' and l.source_id = sid) then return; end if;
  if data ->> 'mode' is distinct from 'focus' then return; end if;   -- breaks earn nothing and aren't recorded
  begin
    started := (data ->> 'startedAt')::timestamptz;
    ended := (data ->> 'endedAt')::timestamptz;
  exception when others then
    started := null;
  end;
  mins := least(greatest(floor(coalesce((data ->> 'actualMinutes')::numeric, 0))::integer, 0), 1440);
  if started is null or ended is null or ended < started then
    status := 'rejected'; why := 'invalid_times'; started := coalesce(started, now()); ended := started;
  elsif ended > now() + interval '1 minute' then
    status := 'rejected'; why := 'ends_in_future';
  elsif ended < now() - make_interval(days => private.cfg_int('max_offline_age_days')) then
    status := 'rejected'; why := 'stale_offline';
  elsif mins > ceil(extract(epoch from ended - started) / 60) + 1 then
    status := 'rejected'; why := 'minutes_exceed_duration';
  elsif exists (select 1 from public.verified_xp_ledger l join public.synced_records r
                  on r.user_id = l.user_id and r.tbl = 'focusSessions' and r.id = l.source_id
                 where l.user_id = uid and l.source_kind = 'focus' and l.status = 'credited'
                   and tstzrange((r.data ->> 'startedAt')::timestamptz, (r.data ->> 'endedAt')::timestamptz) && tstzrange(started, ended)) then
    status := 'rejected'; why := 'overlapping_session';
  end if;
  d := (started at time zone 'UTC')::date;
  wk := date_trunc('week', started at time zone 'UTC')::date;
  mo := date_trunc('month', started at time zone 'UTC')::date;
  if status = 'credited' then
    select coalesce(sum(l.minutes), 0) into day_total from public.verified_xp_ledger l
     where l.user_id = uid and l.day = d and l.source_kind = 'focus' and l.status = 'credited';
    if day_total >= private.cfg_int('daily_focus_minutes_cap') then
      status := 'capped'; why := 'daily_focus_cap'; mins := 0;
    else
      mins := least(mins, private.cfg_int('daily_focus_minutes_cap') - day_total); -- partial up to the cap
    end if;
  else
    mins := 0;
  end if;
  insert into public.verified_xp_ledger (user_id, source_kind, source_id, amount, minutes, occurred_at, day, week_start, month_start, status, reason)
  values (uid, 'focus', sid, 0, mins, started, d, wk, mo, status, why);
  if status = 'credited' and mins > 0 then perform private.bump_scores(uid, wk, mo, 0, 0, mins); end if;
end $$;

-- Fires inside sync_push's transaction for every synced record that can carry verified credit.
create function private.on_synced_record() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.tbl = 'questCompletionEvents' and tg_op = 'INSERT' then
    if new.data ->> 'kind' = 'complete' then
      perform private.credit_quest(new.user_id, new.data ->> 'questId', (new.data ->> 'occurredAt')::timestamptz);
    elsif new.data ->> 'kind' = 'reopen' then
      perform private.revoke_source(new.user_id, 'quest', new.data ->> 'questId', 'reopened');
    end if;
  elsif new.tbl = 'focusSessions' then
    if new.deleted_at is not null then
      perform private.revoke_source(new.user_id, 'focus', new.id, 'session_deleted');
    elsif tg_op = 'INSERT' then
      perform private.credit_focus(new.user_id, new.id, new.data);
    end if;
  end if;
  return null;
exception
  when invalid_datetime_format or datetime_field_overflow then
    return null; -- a malformed timestamp in client data never blocks the sync itself
end $$;

create trigger synced_records_credit after insert or update of deleted_at on public.synced_records
  for each row when (new.tbl in ('questCompletionEvents', 'focusSessions'))
  execute function private.on_synced_record();

-- Keep the denormalized eligibility in step with the profile (opt-in, flag). Account age is refreshed daily (5b).
create function private.sync_eligibility() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.leaderboard_scores s set eligible = private.is_eligible(new.id) where s.user_id = new.id;
  return null;
end $$;
create trigger profiles_eligibility after update of leaderboard_opt_in, flagged on public.profiles
  for each row execute function private.sync_eligibility();

-- The player's own verified totals and recent decisions ("why didn't this count?").
create function public.my_verified_xp() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'week', coalesce((select jsonb_build_object('xp', s.xp, 'quests', s.quests, 'focus_minutes', s.focus_minutes) from public.leaderboard_scores s
                       where s.user_id = (select auth.uid()) and s.period_kind = 'week' and s.period_start = date_trunc('week', now() at time zone 'UTC')::date), '{"xp":0,"quests":0,"focus_minutes":0}'),
    'all', coalesce((select jsonb_build_object('xp', s.xp, 'quests', s.quests, 'focus_minutes', s.focus_minutes) from public.leaderboard_scores s
                      where s.user_id = (select auth.uid()) and s.period_kind = 'all'), '{"xp":0,"quests":0,"focus_minutes":0}'),
    'eligible', private.is_eligible((select auth.uid())),
    'recent', coalesce((select jsonb_agg(x order by x ->> 'received_at' desc) from (
        select jsonb_build_object('source_kind', l.source_kind, 'source_id', l.source_id, 'amount', l.amount, 'minutes', l.minutes,
                                  'status', l.status, 'reason', l.reason, 'received_at', l.received_at) x
          from public.verified_xp_ledger l where l.user_id = (select auth.uid()) order by l.received_at desc limit 50) t), '[]'))
  where (select auth.uid()) is not null
$$;

revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on function public.my_verified_xp() from public, anon;
grant execute on function public.my_verified_xp() to authenticated;
