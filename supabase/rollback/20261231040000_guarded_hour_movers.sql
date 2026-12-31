-- Roll the frontend back first so these one-hour RPCs are no longer called.
begin;
drop function public.read_guarded_hour_movers_fallback(integer);
drop function public.read_guarded_hour_mover_baselines(text[],timestamptz,integer,timestamptz[]);
drop function public.select_guarded_hour_mover_baseline(text,timestamptz,timestamptz);
commit;
