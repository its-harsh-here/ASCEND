-- ASCEND · Keep-alive (#25, OPERATIONS §6)
-- Free Supabase projects pause after 7 days without activity. A weekly workflow calls this with the public
-- anon key. It reads no table and returns nothing about any user: just that the database answered.
create function public.health() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('ok', true, 'at', now())
$$;
revoke execute on function public.health() from public;
grant execute on function public.health() to anon, authenticated;
