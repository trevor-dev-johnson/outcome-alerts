\set ON_ERROR_STOP on
-- Run as postgres in a fresh disposable database.
\ir test-short-window-movers-fallback.sql
truncate public.market_current_snapshot_batches,public.market_current_snapshot_markets,public.market_probability_observations;
create index guarded_hour_fixture_history on public.market_probability_observations
 (market_identity_key,observed_at) where quality_status='qualified';

create temporary table hour_fixture as
select date_trunc('milliseconds',current_timestamp)-interval '2 seconds' as endpoint;
insert into public.market_current_snapshot_batches select 10,endpoint,8 from hour_fixture;
insert into public.market_current_snapshot_markets (
 batch_id,market_id,market_identity_key,yes_probability,no_probability,price_observed_at,continuity_started_at,quality_status
)
select 10,id,'hip4:'||id||':'||repeat('a',64),0.6,0.4,endpoint,endpoint-age,'qualified'
from hour_fixture cross join (values
 ('1',interval '30 minutes'), -- guarded
 ('2',interval '58 minutes'), -- a valid same-run point beats a closer old-run point
 ('3',interval '30 minutes'), -- a missing bucket
 ('4',interval '30 minutes'), -- a >6m gap between adjacent buckets
 ('5',interval '59 seconds'), -- current run too young
 ('6',interval '60 seconds'), -- exact guard boundary
 ('7',interval '30 minutes')  -- no valid historical endpoint for this identity
) f(id,age);
insert into public.market_current_snapshot_markets(batch_id,market_id,market_identity_key,quality_status)
values(10,'8','hip4:8:'||repeat('a',64),'unavailable');
insert into public.market_probability_observations
select m.market_id,m.market_identity_key,date_bin(interval '5 minutes',t.at,'1970-01-01Z'),
 t.at,t.at,case when t.at>=m.continuity_started_at then m.continuity_started_at else f.endpoint-interval '2 hours' end,
 case when m.market_id='2' and n.minutes=55 then 0.49 else 0.5 end,'qualified'
from hour_fixture f cross join public.market_current_snapshot_markets m
cross join generate_series(5,60,5) n(minutes)
cross join lateral (select case when m.market_id='4' and n.minutes in (35,30)
 then date_bin(interval '5 minutes',f.endpoint-make_interval(mins=>n.minutes),'1970-01-01Z')
      + case when n.minutes=35 then interval '10 seconds' else interval '81 seconds' end
 else f.endpoint-make_interval(mins=>n.minutes) end as at) t
where m.quality_status='qualified' and m.market_id<>'7'
 and (m.market_id<>'3' or n.minutes<>30);
insert into public.market_probability_observations
select '7','hip4:7:'||repeat('b',64),date_bin(interval '5 minutes',endpoint-interval '1 hour','1970-01-01Z'),
 endpoint-interval '1 hour',endpoint-interval '1 hour',endpoint-interval '2 hours',0.5,'qualified'
from hour_fixture;
insert into public.market_probability_observations
select '7','hip4:7:'||repeat('a',64),date_bin(interval '5 minutes',endpoint-interval '1 hour','1970-01-01Z'),
 endpoint-interval '1 hour',endpoint-interval '1 hour'+interval '16 seconds',endpoint-interval '2 hours',0.5,'qualified'
from hour_fixture;
\ir ../supabase/migrations/20261231030000_short_window_movers_fallback.sql
create temporary table original_five as select * from public.read_history_integrity_movers_fallback('5m',600);
create temporary table original_daily as select * from public.read_history_integrity_movers_fallback('24h',600);
\ir ../supabase/migrations/20261231040000_guarded_hour_movers.sql

create temporary table live_hour as
select h.* from hour_fixture f cross join lateral public.read_guarded_hour_mover_baselines(
 array(select m.market_identity_key from public.market_current_snapshot_markets m where m.quality_status='qualified' order by m.market_id),
 f.endpoint-interval '1 hour',300,
 array(select m.continuity_started_at from public.market_current_snapshot_markets m where m.quality_status='qualified' order by m.market_id)
) h;
create temporary table fallback_hour as select * from public.read_guarded_hour_movers_fallback(600);
do $$
begin
 if (select count(*) from fallback_hour)<>7 or (select min(snapshot_market_count) from fallback_hour)<>7
 or (select count(*) from live_hour)<>6 then raise exception 'Unexpected batch cardinality'; end if;
 if exists (
  select 1 from live_hour l full join (select * from fallback_hour where comparison_kind is not null) f using(market_id)
  where l.market_identity_key is distinct from f.market_identity_key or l.observed_at is distinct from f.historical_observed_at
   or l.yes_probability is distinct from f.historical_yes_probability or l.comparison_kind is distinct from f.comparison_kind
 ) then raise exception 'Live/durable parity failed'; end if;
 if not exists(select 1 from live_hour where market_id='2' and comparison_kind='same-run' and yes_probability=0.49)
  or (select array_agg(market_id order by market_id) from live_hour where comparison_kind='guarded')
     is distinct from array['1','6']
  or (select array_agg(market_id order by market_id) from live_hour where comparison_kind='blocked')
     is distinct from array['3','4','5']
 then raise exception 'Baseline priority, gap, or 60-second guard failed'; end if;
 if (select count(*) from original_five)<>(select count(*) from public.read_history_integrity_movers_fallback('5m',600))
    or exists(select * from original_five except all select * from public.read_history_integrity_movers_fallback('5m',600))
    or (select count(*) from original_daily)<>(select count(*) from public.read_history_integrity_movers_fallback('24h',600))
    or exists(select * from original_daily except all select * from public.read_history_integrity_movers_fallback('24h',600))
 then raise exception '5m or 24h output changed'; end if;
end $$;

set role anon;
do $$
begin
 if not exists(select from public.read_guarded_hour_movers_fallback(600) where comparison_kind='guarded')
  or has_function_privilege('anon','public.select_guarded_hour_mover_baseline(text,timestamptz,timestamptz)','EXECUTE')
  or has_table_privilege('anon','public.market_probability_observations','SELECT')
 then raise exception 'Unexpected public permissions'; end if;
 begin
  perform public.read_guarded_hour_mover_baselines(
   array_fill('hip4:1:'||repeat('a',64),array[301]),current_timestamp-interval '1 hour',
   300,array_fill(current_timestamp-interval '30 minutes',array[301]));
  raise exception 'Oversized request accepted';
 exception when sqlstate '22023' then null;
 end;
end $$;
reset role;
\ir ../supabase/rollback/20261231040000_guarded_hour_movers.sql
do $$
begin
 if to_regprocedure('public.read_guarded_hour_movers_fallback(integer)') is not null
  or to_regprocedure('public.read_guarded_hour_mover_baselines(text[],timestamptz,integer,timestamptz[])') is not null
  or to_regprocedure('public.select_guarded_hour_mover_baseline(text,timestamptz,timestamptz)') is not null
  or not exists(select * from public.read_history_integrity_movers_fallback('1h',600) where market_id='2' and historical_yes_probability=0.49)
 then raise exception 'Rollback did not preserve the previous same-run contract'; end if;
end $$;
select 'Guarded one-hour selector, parity, permissions and rollback verified' as result;
