-- #25: health() is callable with the anon key and exposes nothing but liveness.
begin;
select plan(4);
select set_config('role', 'anon', true), set_config('request.jwt.claims', '{"role":"anon"}', true);
select is((public.health() ->> 'ok')::boolean, true, 'anon can call health()');
select is((select array_agg(k order by k) from jsonb_object_keys(public.health()) k), array['at', 'ok'], 'returns only ok and a timestamp');
reset role;
select is((select provolatile from pg_proc where oid = 'public.health()'::regprocedure), 's', 'stable: performs no writes');
select is((select prosecdef from pg_proc where oid = 'public.health()'::regprocedure), false, 'runs with the caller''s rights, not elevated');
select * from finish();
rollback;
