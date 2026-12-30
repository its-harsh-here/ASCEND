-- ASCEND 2.0 · Phase 5c · Profiles show verified stats (#27; P5-07)
--
-- XP (and the level derived from it), quests completed and focus minutes now come from the server's verified
-- ledger totals (leaderboard_scores, period 'all') instead of the player's own journal. The achievement count is
-- still read from synced unlocks and is labelled self-reported (P4-02 lists which ones Phase 5 can re-derive).

create or replace function private.profile_stats(uid uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'xp', coalesce((select s.xp from public.leaderboard_scores s where s.user_id = uid and s.period_kind = 'all'), 0),
    'quests', coalesce((select s.quests from public.leaderboard_scores s where s.user_id = uid and s.period_kind = 'all'), 0),
    'focus', coalesce((select s.focus_minutes from public.leaderboard_scores s where s.user_id = uid and s.period_kind = 'all'), 0),
    'achievements', (select count(*) from public.synced_records r
                      where r.user_id = uid and r.tbl = 'achievements' and r.deleted_at is null)
  )
$$;

create or replace function public.get_profile(username text) returns jsonb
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
    'stats_verified', true,                                          -- xp, level and quests and focus come from the server's ledger
    'self_reported', case when visible_stats ? 'achievements' then '["achievements"]'::jsonb end,  -- unlocks are still claimed by the client
    'is_own', own,
    -- the owner also gets their own settings back
    'settings', case when own then jsonb_build_object(
      'profile_visibility', p.profile_visibility, 'discoverable', p.discoverable,
      'leaderboard_opt_in', p.leaderboard_opt_in, 'friend_requests_from', p.friend_requests_from,
      'stat_visibility', to_jsonb(p.stat_visibility), 'timezone', p.timezone,
      'username_changed_at', p.username_changed_at) end
  ));
end $$;

revoke execute on function private.profile_stats(uuid) from public, anon, authenticated;
