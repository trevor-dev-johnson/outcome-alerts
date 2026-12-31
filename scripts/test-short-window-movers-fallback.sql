\set ON_ERROR_STOP on
-- Run from psql against a fresh disposable PostgreSQL database as postgres.
create role anon;
create role authenticated;
create role service_role;
create table public.market_current_snapshot_batches (
  batch_id integer primary key, observed_at timestamptz not null, market_count integer not null
);
create table public.market_current_snapshot_markets (
  batch_id integer not null, market_id text not null, market_identity_key text not null,
  market_name text not null default 'Fixture', category text, venue text, protocol_native boolean default false,
  closes_at timestamptz, yes_probability numeric, no_probability numeric,
  price_observed_at timestamptz, continuity_started_at timestamptz, quality_status text not null,
  primary key (batch_id, market_id)
);
create table public.market_probability_observations (
  market_id text not null, market_identity_key text not null, bucket_at timestamptz not null,
  observed_at timestamptz not null, ingested_at timestamptz not null,
  continuity_started_at timestamptz not null, yes_probability numeric not null, quality_status text not null
);
\ir ../supabase/migrations/20261230150000_qualified_24h_movers_fallback.sql
revoke execute on function public.read_history_integrity_movers_fallback(text,integer) from public;
grant execute on function public.read_history_integrity_movers_fallback(text,integer) to anon,authenticated,service_role;
create temporary table fixture_time as
select date_bin(interval '5 minutes',now(),'1970-01-01Z')-interval '10 seconds' as endpoint;
insert into public.market_current_snapshot_batches select 1,endpoint,4 from fixture_time;
insert into public.market_current_snapshot_markets (
 batch_id, market_id, market_identity_key, closes_at, yes_probability, no_probability,
 price_observed_at, continuity_started_at, quality_status
) select 1,id,'hip4:'||id||':'||repeat('a',64),
 case when id='4' then endpoint else null end,
 case when id='2' then null else 0.6 end,case when id='2' then null else 0.4 end,
 case when id='2' then null else endpoint end,
 case when id='2' then null when id='3' then endpoint-interval '1 minute' else endpoint-interval '2 days' end,
 case when id='2' then 'unavailable' else 'qualified' end
from fixture_time cross join (values ('1'),('2'),('3'),('4')) x(id);
insert into public.market_probability_observations
select id,'hip4:'||id||':'||repeat('a',64),
 date_bin(interval '5 minutes',endpoint-delta,'1970-01-01Z'),
 endpoint-delta,endpoint-delta+ingest,endpoint-interval '2 days',0.5,'qualified'
from fixture_time cross join (values ('1'),('3')) x(id)
cross join (values
 (interval '5 minutes',interval '16 seconds'),(interval '5 minutes 15 seconds',interval '0'),
 (interval '1 hour',interval '16 seconds'),(interval '1 hour 15 seconds',interval '0'),
 (interval '24 hours',interval '0')
) h(delta,ingest);
create temporary table original_definition as
select pg_get_functiondef('public.read_history_integrity_movers_fallback(text,integer)'::regprocedure) as ddl;
create temporary table original_day as
select * from public.read_history_integrity_movers_fallback('24h',600);
create temporary table original_acl as
select proacl from pg_proc where oid='public.read_history_integrity_movers_fallback(text,integer)'::regprocedure;
set role anon;
do $$
begin
  if exists(select from public.read_history_integrity_movers_fallback('5m',600))
    or exists(select from public.read_history_integrity_movers_fallback('1h',600)) then
    raise exception 'Expected old mixed-batch failure';
  end if;
end $$;
reset role;

\ir ../supabase/migrations/20261231030000_short_window_movers_fallback.sql
-- A newer incomplete batch must be skipped in favor of the complete mixed batch.
insert into public.market_current_snapshot_batches select 2,endpoint+interval '1 second',2 from fixture_time;
insert into public.market_current_snapshot_markets
select 2,market_id,market_identity_key,market_name,category,venue,protocol_native,closes_at,
 yes_probability,no_probability,price_observed_at,continuity_started_at,quality_status
from public.market_current_snapshot_markets where batch_id=1 and market_id='1';
set role anon;
do $$
declare w text;
begin
  foreach w in array array['5m','1h'] loop
    if (select count(*) from public.read_history_integrity_movers_fallback(w,600))<>2
      or (select min(snapshot_market_count) from public.read_history_integrity_movers_fallback(w,600))<>2
      or (select max(snapshot_market_count) from public.read_history_integrity_movers_fallback(w,600))<>2
      or not exists(select from public.read_history_integrity_movers_fallback(w,600)
                    where market_id='1' and historical_yes_probability=0.5)
      or not exists(select from public.read_history_integrity_movers_fallback(w,600)
                    where market_id='3' and historical_observed_at is null) then
      raise exception 'Mixed/incomplete batch, eligibility, latency or continuity failed for %',w;
    end if;
  end loop;
end $$;
reset role;
do $$
begin
  if exists((select * from original_day except all
     select * from public.read_history_integrity_movers_fallback('24h',600))
     union all (select * from public.read_history_integrity_movers_fallback('24h',600)
     except all select * from original_day)) then
    raise exception '24h output changed';
  end if;
  if (select proacl from pg_proc where oid='public.read_history_integrity_movers_fallback(text,integer)'::regprocedure)
     is distinct from (select proacl from original_acl) then raise exception 'ACL changed'; end if;
end $$;
-- Remove the incomplete batch and represent an entirely unpriced, complete latest batch.
delete from public.market_current_snapshot_markets where batch_id=2;
update public.market_current_snapshot_batches set market_count=1 where batch_id=2;
insert into public.market_current_snapshot_markets(batch_id,market_id,market_identity_key,quality_status)
values(2,'2','hip4:2:'||repeat('a',64),'unavailable');
do $$
begin
  if exists(select from public.read_history_integrity_movers_fallback('5m',600))
    or exists(select from public.read_history_integrity_movers_fallback('1h',600)) then
    raise exception 'Entirely unpriced latest batch produced rows';
  end if;
end $$;

-- Verify the fully qualified case and freshness are preserved.
delete from public.market_current_snapshot_markets where batch_id=2;
insert into public.market_current_snapshot_markets
select 2,market_id,market_identity_key,market_name,category,venue,protocol_native,closes_at,
 yes_probability,no_probability,price_observed_at,continuity_started_at,quality_status
from public.market_current_snapshot_markets where batch_id=1 and market_id='1';
do $$
begin
  if not exists(select from public.read_history_integrity_movers_fallback('5m',600)
                where snapshot_market_count=1 and historical_yes_probability=0.5)
    or not exists(select from public.read_history_integrity_movers_fallback('1h',600)
                where snapshot_market_count=1 and historical_yes_probability=0.5)
    or exists(select from public.read_history_integrity_movers_fallback('5m',1)) then
    raise exception 'Fully qualified or freshness check failed';
  end if;
end $$;
\ir ../supabase/rollback/20261231030000_short_window_movers_fallback.sql
do $$
begin
  if pg_get_functiondef('public.read_history_integrity_movers_fallback(text,integer)'::regprocedure)
      is distinct from (select ddl from original_definition) then raise exception 'Rollback definition changed'; end if;
  if (select proacl from pg_proc where oid='public.read_history_integrity_movers_fallback(text,integer)'::regprocedure)
     is distinct from (select proacl from original_acl) then raise exception 'Rollback ACL changed'; end if;
end $$;
select 'Short-window fallback and rollback verified' as result;
