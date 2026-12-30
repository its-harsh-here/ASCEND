-- ASCEND 2.0 · Phase 4 · Public profiles (#26; DATABASE §3.1)
--
-- Private by default: a new profile is visible only to its owner until they choose otherwise.
--   profile_visibility  private (default) | friends (treated as private until Phase 6 adds friendships) | public
--   stat_visibility     which stats a visitor may see; empty by default
-- Profiles are readable only through get_profile(), which applies these rules and never returns email.
-- Stats come from the owner's synced journal and are labelled self-reported until Phase 5 verifies XP.

create type public.profile_visibility as enum ('public', 'friends', 'private');
create type public.friend_requests_from as enum ('everyone', 'nobody');

alter table public.profiles
  add column bio text not null default '' check (char_length(bio) <= 280),
  add column country char(2) check (country ~ '^[A-Z]{2}$'),
  add column timezone text,
  add column timezone_changed_at timestamptz,
  add column profile_visibility public.profile_visibility not null default 'private',
  add column discoverable boolean not null default false,
  add column friend_requests_from public.friend_requests_from not null default 'everyone',
  add column stat_visibility text[] not null default '{}'
    check (stat_visibility <@ array['level', 'xp', 'quests', 'focus', 'achievements']),
  add column showcase_achievements text[] not null default '{}' check (cardinality(showcase_achievements) <= 5);

-- Control characters out of bios (newlines kept); length re-checked after cleaning.
create function private.clean_bio(raw text) returns text
language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(coalesce(raw, ''), '[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]', '', 'g')), 280)
$$;

-- Stats derived from the owner's synced journal (self-reported until Phase 5).
create function private.profile_stats(uid uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'xp', coalesce((select sum((r.data ->> 'amount')::numeric) from public.synced_records r
                     where r.user_id = uid and r.tbl = 'xpEvents' and r.deleted_at is null
                       and coalesce((r.data ->> 'revoked')::boolean, false) = false), 0)::bigint,
    'quests', (select count(*) from public.synced_records r
                where r.user_id = uid and r.tbl = 'quests' and r.deleted_at is null and r.data ->> 'status' = 'done'),
    'focus', coalesce((select sum((r.data ->> 'actualMinutes')::numeric) from public.synced_records r
                        where r.user_id = uid and r.tbl = 'focusSessions' and r.deleted_at is null and r.data ->> 'mode' = 'focus'), 0)::bigint,
    'achievements', (select count(*) from public.synced_records r
                      where r.user_id = uid and r.tbl = 'achievements' and r.deleted_at is null)
  )
$$;

-- What a viewer may see. NULL when the profile doesn't exist or isn't visible to them — the two cases are
-- indistinguishable on purpose (no username enumeration through visibility).
create function public.get_profile(username text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  viewer uuid := private.assert_authenticated();
  p public.profiles;
  stats jsonb;
  visible_stats jsonb := '{}'::jsonb;
  s text;
  own boolean;
begin
  select * into p from public.profiles x where x.username = lower(btrim(get_profile.username))::extensions.citext;
  if not found then return null; end if;
  own := p.id = viewer;
  if not own and p.profile_visibility <> 'public' then return null; end if; -- 'friends' arrives with Phase 6

  stats := private.profile_stats(p.id);
  if own then
    visible_stats := stats;
  else
    foreach s in array p.stat_visibility loop
      if s = 'level' then visible_stats := visible_stats || jsonb_build_object('xp', stats -> 'xp'); -- level is derived from xp client-side
      elsif stats ? s then visible_stats := visible_stats || jsonb_build_object(s, stats -> s);
      end if;
    end loop;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'username', p.username::text,
    'display_name', p.display_name,
    'avatar_id', p.avatar_id,
    'bio', nullif(p.bio, ''),
    'country', p.country,
    'joined', p.created_at,
    'showcase', to_jsonb(p.showcase_achievements),
    'stats', visible_stats,
    'stats_verified', false,
    'is_own', own,
    -- the owner also gets their own settings back
    'settings', case when own then jsonb_build_object(
      'profile_visibility', p.profile_visibility, 'discoverable', p.discoverable,
      'leaderboard_opt_in', p.leaderboard_opt_in, 'friend_requests_from', p.friend_requests_from,
      'stat_visibility', to_jsonb(p.stat_visibility), 'timezone', p.timezone,
      'username_changed_at', p.username_changed_at) end
  ));
end $$;

-- Edit your own profile. Only the listed keys are accepted; everything is validated here.
create function public.update_profile(patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := private.assert_authenticated();
  k text;
  allowed text[] := array['display_name', 'avatar_id', 'bio', 'country', 'timezone', 'profile_visibility', 'discoverable',
                          'leaderboard_opt_in', 'friend_requests_from', 'stat_visibility', 'showcase_achievements'];
  cur public.profiles;
  tz text;
  showcase text[];
  vis text[];
begin
  perform private.rate_limit('profile', 30, interval '1 minute');
  if jsonb_typeof(patch) <> 'object' then raise exception 'invalid_patch' using errcode = 'P0001'; end if;
  for k in select jsonb_object_keys(patch) loop
    if not k = any(allowed) then raise exception 'unknown_field:%', k using errcode = 'P0001'; end if;
  end loop;
  select * into cur from public.profiles p where p.id = uid for update;
  if not found then raise exception 'profile_missing' using errcode = 'P0001'; end if;

  if patch ? 'display_name' and private.clean_display_name(patch ->> 'display_name') is null then
    raise exception 'invalid_display_name' using errcode = 'P0001';
  end if;
  if patch ? 'avatar_id' and not exists (select 1 from private.avatar_catalog a where a.id = patch ->> 'avatar_id') then
    raise exception 'invalid_avatar' using errcode = 'P0001';
  end if;
  if patch ? 'bio' and char_length(coalesce(patch ->> 'bio', '')) > 280 then
    raise exception 'bio_too_long' using errcode = 'P0001';
  end if;
  if patch ? 'country' and patch ->> 'country' is not null and (patch ->> 'country') !~ '^[A-Z]{2}$' then
    raise exception 'invalid_country' using errcode = 'P0001';
  end if;
  if patch ? 'timezone' then
    tz := patch ->> 'timezone';
    if tz is not null and not exists (select 1 from pg_catalog.pg_timezone_names n where n.name = tz) then
      raise exception 'invalid_timezone' using errcode = 'P0001';
    end if;
    -- 30-day cooldown once set: streaks and daily caps are computed in the player's time zone (Phase 5).
    if tz is distinct from cur.timezone and cur.timezone is not null and cur.timezone_changed_at > now() - interval '30 days' then
      raise exception 'timezone_cooldown' using errcode = 'P0001';
    end if;
  end if;
  if patch ? 'stat_visibility' then
    select coalesce(array_agg(distinct v), '{}') into vis from jsonb_array_elements_text(patch -> 'stat_visibility') v;
    if not vis <@ array['level', 'xp', 'quests', 'focus', 'achievements'] then raise exception 'invalid_stat' using errcode = 'P0001'; end if;
  end if;
  if patch ? 'showcase_achievements' then
    select coalesce(array_agg(v), '{}') into showcase from jsonb_array_elements_text(patch -> 'showcase_achievements') v;
    if cardinality(showcase) > 5 then raise exception 'showcase_too_long' using errcode = 'P0001'; end if;
    -- Only achievements this player has unlocked (Phase 5 tightens this to verified unlocks).
    if exists (select 1 from unnest(showcase) a where not exists (
                 select 1 from public.synced_records r where r.user_id = uid and r.tbl = 'achievements' and r.id = a and r.deleted_at is null)) then
      raise exception 'showcase_not_unlocked' using errcode = 'P0001';
    end if;
  end if;

  update public.profiles p set
    display_name = case when patch ? 'display_name' then private.clean_display_name(patch ->> 'display_name') else p.display_name end,
    avatar_id = case when patch ? 'avatar_id' then patch ->> 'avatar_id' else p.avatar_id end,
    bio = case when patch ? 'bio' then private.clean_bio(patch ->> 'bio') else p.bio end,
    country = case when patch ? 'country' then patch ->> 'country' else p.country end,
    timezone = case when patch ? 'timezone' then tz else p.timezone end,
    timezone_changed_at = case when patch ? 'timezone' and tz is distinct from p.timezone then now() else p.timezone_changed_at end,
    profile_visibility = case when patch ? 'profile_visibility' then (patch ->> 'profile_visibility')::public.profile_visibility else p.profile_visibility end,
    discoverable = case when patch ? 'discoverable' then (patch ->> 'discoverable')::boolean else p.discoverable end,
    leaderboard_opt_in = case when patch ? 'leaderboard_opt_in' then (patch ->> 'leaderboard_opt_in')::boolean else p.leaderboard_opt_in end,
    friend_requests_from = case when patch ? 'friend_requests_from' then (patch ->> 'friend_requests_from')::public.friend_requests_from else p.friend_requests_from end,
    stat_visibility = case when patch ? 'stat_visibility' then vis else p.stat_visibility end,
    showcase_achievements = case when patch ? 'showcase_achievements' then showcase else p.showcase_achievements end
  where p.id = uid;

  -- Without a claimed username there is no public profile yet; the settings are still saved.
  return coalesce(public.get_profile(cur.username::text), '{}'::jsonb);
exception
  when invalid_text_representation then raise exception 'invalid_value' using errcode = 'P0001';
end $$;

-- Change an already-claimed username, at most once every 30 days.
create function public.change_username(new_username text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := private.assert_authenticated();
  wanted text := lower(btrim(new_username));
  cur public.profiles;
  st text;
begin
  perform private.rate_limit('username', 30, interval '1 minute');
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  select * into cur from public.profiles p where p.id = uid for update;
  if cur.username is null then raise exception 'username_not_set' using errcode = 'P0001'; end if;
  if cur.username = wanted::extensions.citext then return public.get_profile(wanted); end if;
  if cur.username_changed_at > now() - interval '30 days' then raise exception 'username_cooldown' using errcode = 'P0001'; end if;
  st := private.username_status(wanted, uid);
  if st <> 'available' then raise exception 'username_%', st using errcode = 'P0001'; end if;
  begin
    update public.profiles p set username = wanted::extensions.citext, username_changed_at = now() where p.id = uid;
  exception when unique_violation then
    raise exception 'username_taken' using errcode = 'P0001';
  end;
  return public.get_profile(wanted);
end $$;

revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on function public.get_profile(text) from public, anon;
revoke execute on function public.update_profile(jsonb) from public, anon;
revoke execute on function public.change_username(text) from public, anon;
grant execute on function public.get_profile(text) to authenticated;
grant execute on function public.update_profile(jsonb) to authenticated;
grant execute on function public.change_username(text) to authenticated;
