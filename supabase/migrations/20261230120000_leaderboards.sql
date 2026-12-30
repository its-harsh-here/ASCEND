-- ASCEND 2.0 · Phase 5b · Leaderboards (#27; DATABASE §5.4–5.6)
--
-- Reads go through two SECURITY DEFINER functions; leaderboard_scores stays unreadable directly. Order is total and
-- deterministic: value desc, then whoever reached it first, then user id. Rank = 1 + rows strictly ahead, which
-- lb_rank_idx / lb_focus_idx serve as index-only scans (spike P0-04). Pagination is keyset, never OFFSET.

create table public.leaderboard_snapshots (
  period_kind   public.period_kind not null,
  period_start  date not null,
  snapshot_date date not null,
  user_id       uuid not null references auth.users (id) on delete cascade,
  rank          integer not null check (rank > 0),
  xp            integer not null,
  primary key (period_kind, period_start, snapshot_date, user_id)
);
alter table public.leaderboard_snapshots enable row level security;
alter table public.leaderboard_snapshots force row level security;
revoke all on public.leaderboard_snapshots from public, anon, authenticated;

-- Append-only operational log; service role only (no policies → nobody else can read it).
create table public.audit_events (
  id         bigint generated always as identity primary key,
  user_id    uuid references auth.users (id) on delete set null,
  actor      uuid,
  kind       text not null,
  detail     jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_events_created_idx on public.audit_events (created_at);
alter table public.audit_events enable row level security;
alter table public.audit_events force row level security;
revoke all on public.audit_events from public, anon, authenticated;

create function private.current_period_start(k public.period_kind) returns date
language sql stable set search_path = '' as $$
  select case k when 'week' then date_trunc('week', now() at time zone 'UTC')::date
                when 'month' then date_trunc('month', now() at time zone 'UTC')::date
                else date '1970-01-01' end
$$;

-- Each query below is written so it maps straight onto lb_rank_idx / lb_focus_idx: equality on the period, then a
-- range on the metric column, with the (reached_at, user_id) tie-break as a row comparison. A generic
-- "xp-or-focus" expression or an OR across columns defeats the index (measured: 0.5–2 s at 100k players).
-- The metric column comes from a fixed whitelist, never from caller text.
create function private.metric_col(metric text) returns text
language sql immutable set search_path = '' as $$
  select case metric when 'xp' then 'xp' when 'focus' then 'focus_minutes' end
$$;

-- 1 + eligible rows strictly ahead of (v, at, uid) in the order: value desc, reached_at asc, user_id asc.
create function private.rank_of(k public.period_kind, ps date, col text, v integer, at timestamptz, uid uuid) returns integer
language plpgsql stable set search_path = '' as $$
declare r integer;
begin
  execute format($q$
    select 1 + (select count(*) from public.leaderboard_scores s
                 where s.eligible and s.period_kind = $1 and s.period_start = $2 and s.%1$I > $3)::integer
             + (select count(*) from public.leaderboard_scores s
                 where s.eligible and s.period_kind = $1 and s.period_start = $2 and s.%1$I = $3
                   and (s.reached_at, s.user_id) < ($4, $5))::integer $q$, col)
    into r using k, ps, v, at, uid;
  return r;
end $$;

-- The next n eligible rows after a cursor (or from the top), in board order. Two index range scans, merged.
create function private.lb_page(k public.period_kind, ps date, col text, after_v integer, after_at timestamptz, after_uid uuid, n integer)
returns table (user_id uuid, v integer, reached_at timestamptz)
language plpgsql stable set search_path = '' as $$
begin
  if after_uid is null then
    return query execute format($q$
      select s.user_id, s.%1$I, s.reached_at from public.leaderboard_scores s
       where s.eligible and s.period_kind = $1 and s.period_start = $2 and s.%1$I > 0
       order by s.%1$I desc, s.reached_at, s.user_id limit $3 $q$, col) using k, ps, n;
  else
    return query execute format($q$
      select * from (
        (select s.user_id, s.%1$I v, s.reached_at from public.leaderboard_scores s
          where s.eligible and s.period_kind = $1 and s.period_start = $2 and s.%1$I = $3 and (s.reached_at, s.user_id) > ($4, $5)
          order by s.reached_at, s.user_id limit $6)
        union all
        (select s.user_id, s.%1$I, s.reached_at from public.leaderboard_scores s
          where s.eligible and s.period_kind = $1 and s.period_start = $2 and s.%1$I < $3 and s.%1$I > 0
          order by s.%1$I desc, s.reached_at, s.user_id limit $6)) t
      order by t.v desc, t.reached_at, t.user_id limit $6 $q$, col) using k, ps, after_v, after_at, after_uid, n;
  end if;
end $$;

-- The n rows immediately ahead of a position, nearest first.
create function private.lb_ahead(k public.period_kind, ps date, col text, pos_v integer, pos_at timestamptz, pos_uid uuid, n integer)
returns table (user_id uuid, v integer, reached_at timestamptz)
language plpgsql stable set search_path = '' as $$
begin
  return query execute format($q$
    select * from (
      (select s.user_id, s.%1$I v, s.reached_at from public.leaderboard_scores s
        where s.eligible and s.period_kind = $1 and s.period_start = $2 and s.%1$I = $3 and (s.reached_at, s.user_id) < ($4, $5)
        order by s.reached_at desc, s.user_id desc limit $6)
      union all
      (select s.user_id, s.%1$I, s.reached_at from public.leaderboard_scores s
        where s.eligible and s.period_kind = $1 and s.period_start = $2 and s.%1$I > $3
        order by s.%1$I, s.reached_at desc, s.user_id desc limit $6)) t
    order by t.v, t.reached_at desc, t.user_id desc limit $6 $q$, col) using k, ps, pos_v, pos_at, pos_uid, n;
end $$;

create function private.lb_row(k public.period_kind, ps date, uid uuid, v integer, at timestamptz, metric text, rnk integer, me uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'rank', rnk,
    'username', p.username, 'display_name', p.display_name, 'avatar_id', p.avatar_id,
    'value', v,
    'reached_at', at,
    'user_id', uid,                 -- opaque cursor component; never joined to anything else client-side
    'is_me', uid = me,
    -- Positive = climbed since today's snapshot. XP boards only; null when there is no snapshot to compare.
    'rank_delta', case when metric = 'xp' then (
        select sn.rank - rnk from public.leaderboard_snapshots sn
         where sn.period_kind = k and sn.period_start = ps and sn.user_id = uid
         order by sn.snapshot_date desc limit 1) end)
  from public.profiles p where p.id = uid
$$;

create function public.get_leaderboard(
  kind public.period_kind,
  metric text default 'xp',
  after_value integer default null,
  after_reached_at timestamptz default null,
  after_user uuid default null,
  lim integer default 50
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  ps date := private.current_period_start(kind);
  col text := private.metric_col(metric);
  n integer := least(greatest(coalesce(lim, 50), 1), 100);
  first_rank integer;
  out jsonb;
begin
  if me is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if col is null then raise exception 'invalid_metric' using errcode = '22023'; end if;
  first_rank := case when after_user is null then 1
                     else private.rank_of(kind, ps, col, after_value, after_reached_at, after_user) + 1 end;
  select coalesce(jsonb_agg(private.lb_row(kind, ps, t.user_id, t.v, t.reached_at, metric, first_rank + t.rn - 1, me) order by t.rn), '[]') into out
    from (select p.*, (row_number() over (order by p.v desc, p.reached_at, p.user_id))::integer rn
            from private.lb_page(kind, ps, col, after_value, after_reached_at, after_user, n) p) t;
  return jsonb_build_object('period_kind', kind, 'period_start', ps, 'metric', metric, 'rows', out,
                            'has_more', jsonb_array_length(out) = n);
end $$;

-- Your own standing plus up to two players either side. Explains when you are not on the board.
create function public.get_rank_around_me(kind public.period_kind, metric text default 'xp') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  ps date := private.current_period_start(kind);
  col text := private.metric_col(metric);
  mine public.leaderboard_scores;
  prof public.profiles;
  r integer;
  v integer;
  rows jsonb;
  status text;
begin
  if me is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if col is null then raise exception 'invalid_metric' using errcode = '22023'; end if;
  select * into prof from public.profiles p where p.id = me;
  select * into mine from public.leaderboard_scores s where s.user_id = me and s.period_kind = kind and s.period_start = ps;
  v := coalesce(case metric when 'focus' then mine.focus_minutes else mine.xp end, 0);
  status := case
    when prof.id is null then 'no_profile'
    when not prof.leaderboard_opt_in then 'not_opted_in'
    when prof.flagged then 'under_review'
    when prof.created_at > now() - interval '24 hours' then 'account_too_new'
    when v = 0 then 'no_score_yet'
    else 'ranked' end;
  if status <> 'ranked' then
    return jsonb_build_object('status', status, 'value', v, 'rank', null, 'rows', '[]'::jsonb,
                              'eligible_at', case when status = 'account_too_new' then prof.created_at + interval '24 hours' end);
  end if;
  r := private.rank_of(kind, ps, col, v, mine.reached_at, me);
  select coalesce(jsonb_agg(private.lb_row(kind, ps, t.user_id, t.v, t.reached_at, metric, t.rnk, me) order by t.rnk), '[]') into rows from (
    select a.user_id, a.v, a.reached_at, r - (row_number() over (order by a.v, a.reached_at desc, a.user_id desc))::integer rnk
      from private.lb_ahead(kind, ps, col, v, mine.reached_at, me, 2) a
    union all select me, v, mine.reached_at, r
    union all
    select b.user_id, b.v, b.reached_at, r + (row_number() over (order by b.v desc, b.reached_at, b.user_id))::integer
      from private.lb_page(kind, ps, col, v, mine.reached_at, me, 2) b) t;
  return jsonb_build_object('status', status, 'value', v, 'rank', r, 'rows', rows,
                            -- rows strictly ahead of (0, -infinity, nil uuid) = everyone with a score above zero
                            'total', private.rank_of(kind, ps, col, 0, '-infinity', '00000000-0000-0000-0000-000000000000') - 1);
end $$;

-- Daily: start-of-day ranks (top 500 per current period) → rank_delta. Phase 6 adds friend-graph members.
create function private.leaderboard_snapshot() returns integer
language plpgsql set search_path = '' as $$
declare k public.period_kind; ps date; n integer := 0; c integer;
begin
  foreach k in array array['week', 'month', 'all']::public.period_kind[] loop
    ps := private.current_period_start(k);
    insert into public.leaderboard_snapshots (period_kind, period_start, snapshot_date, user_id, rank, xp)
    select k, ps, (now() at time zone 'UTC')::date, s.user_id, (row_number() over (order by s.xp desc, s.reached_at, s.user_id))::integer, s.xp
      from public.leaderboard_scores s
     where s.eligible and s.period_kind = k and s.period_start = ps and s.xp > 0
     order by s.xp desc, s.reached_at, s.user_id limit 500
    on conflict (period_kind, period_start, snapshot_date, user_id) do update set rank = excluded.rank, xp = excluded.xp;
    get diagnostics c = row_count; n := n + c;
  end loop;
  delete from public.leaderboard_snapshots where snapshot_date < now() - interval '12 months';
  delete from public.leaderboard_scores where period_kind <> 'all' and period_start < now() - interval '12 months';
  return n;
end $$;

-- Hourly: accounts crossing the 24-hour mark become eligible without waiting for another profile change.
create function private.refresh_eligibility() returns integer
language plpgsql set search_path = '' as $$
declare n integer;
begin
  update public.leaderboard_scores s set eligible = private.is_eligible(s.user_id)
   where s.eligible is distinct from private.is_eligible(s.user_id)
     and s.user_id in (select p.id from public.profiles p where p.created_at > now() - interval '3 days');
  get diagnostics n = row_count;
  return n;
end $$;

-- Daily: automatic review flags (§5.6). Hidden from public boards until a person unflags them (OPERATIONS).
create function private.flag_anomalies() returns integer
language plpgsql set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in
    with capped_days as (
      select l.user_id, count(distinct l.day) d from public.verified_xp_ledger l
       where l.reason = 'daily_cap' and l.day >= (now() at time zone 'UTC')::date - 7 group by l.user_id),
    daily as (
      select l.user_id, l.day, sum(l.amount) xp from public.verified_xp_ledger l
       where l.status = 'credited' and l.source_kind = 'quest' and l.day >= (now() at time zone 'UTC')::date - 31 group by l.user_id, l.day),
    z as (
      select y.user_id, y.xp, avg(h.xp) mean, stddev_samp(h.xp) sd, count(h.*) days
        from daily y join daily h on h.user_id = y.user_id and h.day < y.day
       where y.day = (now() at time zone 'UTC')::date - 1
       group by y.user_id, y.xp)
    select coalesce(c.user_id, z.user_id) user_id,
           case when c.d >= 5 then 'cap_5_of_7' else 'xp_zscore' end why,
           jsonb_build_object('capped_days', c.d, 'xp', z.xp, 'mean', round(z.mean, 1), 'sd', round(z.sd, 1)) detail
      from capped_days c full join z on z.user_id = c.user_id
     where c.d >= 5 or (z.days >= 7 and z.sd > 0 and (z.xp - z.mean) / z.sd > 4)
  loop
    update public.profiles p set flagged = true where p.id = r.user_id and not p.flagged;
    if found then
      insert into public.audit_events (user_id, kind, detail) values (r.user_id, 'auto_flag', r.detail || jsonb_build_object('reason', r.why));
      n := n + 1;
    end if;
  end loop;
  delete from public.audit_events where created_at < now() - interval '180 days';
  return n;
end $$;

-- Profile changes worth an audit trail (username, visibility, opt-in, flag).
create function private.audit_profile() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.username is distinct from old.username then
    insert into public.audit_events (user_id, actor, kind, detail) values (new.id, (select auth.uid()), 'username_change', jsonb_build_object('from', old.username, 'to', new.username));
  end if;
  if new.profile_visibility is distinct from old.profile_visibility or new.leaderboard_opt_in is distinct from old.leaderboard_opt_in then
    insert into public.audit_events (user_id, actor, kind, detail) values (new.id, (select auth.uid()), 'visibility_change',
      jsonb_build_object('profile_visibility', new.profile_visibility, 'leaderboard_opt_in', new.leaderboard_opt_in));
  end if;
  if new.flagged is distinct from old.flagged and not new.flagged then
    insert into public.audit_events (user_id, actor, kind) values (new.id, (select auth.uid()), 'unflag');
  end if;
  return null;
end $$;
create trigger profiles_audit after update of username, profile_visibility, leaderboard_opt_in, flagged on public.profiles
  for each row execute function private.audit_profile();

-- Leaderboard opt-in from the app (validated like every other profile field).
create function public.set_leaderboard_opt_in(opt_in boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  update public.profiles set leaderboard_opt_in = coalesce(opt_in, false) where id = me;
  if not found then raise exception 'no_profile' using errcode = 'P0002'; end if;
  return public.get_rank_around_me('week');
end $$;

select cron.schedule('ascend-lb-snapshot', '5 0 * * *', $$select private.leaderboard_snapshot()$$);
select cron.schedule('ascend-lb-flags', '15 0 * * *', $$select private.flag_anomalies()$$);
select cron.schedule('ascend-lb-eligibility', '17 * * * *', $$select private.refresh_eligibility()$$);

revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on function public.get_leaderboard(public.period_kind, text, integer, timestamptz, uuid, integer) from public, anon;
revoke execute on function public.get_rank_around_me(public.period_kind, text) from public, anon;
revoke execute on function public.set_leaderboard_opt_in(boolean) from public, anon;
grant execute on function public.get_leaderboard(public.period_kind, text, integer, timestamptz, uuid, integer) to authenticated;
grant execute on function public.get_rank_around_me(public.period_kind, text) to authenticated;
grant execute on function public.set_leaderboard_opt_in(boolean) to authenticated;
