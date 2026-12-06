-- Phase 2C: a qualified snapshot is readable only when every advertised row is
-- present and every row is still current. The count lets application callers
-- independently reject partial PostgREST responses.
drop function if exists public.read_qualified_market_snapshot(integer);

create function public.read_qualified_market_snapshot(p_max_age_seconds integer)
returns table (
  snapshot_observed_at timestamptz, snapshot_market_count integer,
  market_id text, market_name text,
  yes_coin text, no_coin text, category text, venue text, protocol_native boolean,
  closes_at timestamptz, yes_probability numeric, no_probability numeric,
  price_observed_at timestamptz, provenance text,
  yes_best_bid numeric, yes_best_ask numeric, no_best_bid numeric, no_best_ask numeric,
  max_spread numeric
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_max_age_seconds is null or p_max_age_seconds < 1 or p_max_age_seconds > 60 then
    raise exception 'Maximum age must be between 1 and 60 seconds.' using errcode = '22023';
  end if;
  return query
  with latest_batch as (
    select batch.batch_id, batch.observed_at, batch.market_count
    from public.market_current_snapshot_batches batch
    where batch.observed_at between current_timestamp - make_interval(secs => p_max_age_seconds) and current_timestamp
      and (select count(*) from public.market_current_snapshot_markets counted
           where counted.batch_id = batch.batch_id
             and counted.quality_status = 'qualified'
             and counted.price_observed_at between
               current_timestamp - make_interval(secs => p_max_age_seconds)
               and current_timestamp) = batch.market_count
    order by batch.observed_at desc limit 1
  )
  select batch.observed_at, batch.market_count, market.market_id, market.market_name,
    market.yes_coin, market.no_coin, market.category, market.venue, market.protocol_native,
    market.closes_at, market.yes_probability, market.no_probability,
    market.price_observed_at, market.provenance,
    market.yes_best_bid, market.yes_best_ask, market.no_best_bid, market.no_best_ask,
    market.max_spread
  from latest_batch batch
  join public.market_current_snapshot_markets market on market.batch_id = batch.batch_id
  where market.quality_status = 'qualified'
    and market.price_observed_at between
      current_timestamp - make_interval(secs => p_max_age_seconds)
      and current_timestamp
    and (market.closes_at is null or market.closes_at > batch.observed_at)
  order by market.market_id;
end;
$$;

alter function public.read_qualified_market_snapshot(integer) owner to postgres;
revoke all on function public.read_qualified_market_snapshot(integer) from public, anon, authenticated;
grant execute on function public.read_qualified_market_snapshot(integer) to anon, authenticated, service_role;

-- Last-known Movers use the oldest qualified price observation in the complete
-- batch as their shared anchor. Batch publication time never extends price age.
drop function if exists public.read_market_movers_fallback(text, integer);

create function public.read_market_movers_fallback(
  p_window text,
  p_max_age_seconds integer
) returns table (
  snapshot_observed_at timestamptz, snapshot_market_count integer,
  market_id text, market_name text, category text, venue text,
  protocol_native boolean, closes_at timestamptz,
  yes_probability numeric, no_probability numeric,
  historical_bucket_at timestamptz, historical_observed_at timestamptz,
  historical_yes_probability numeric
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_duration interval;
  v_tolerance interval;
begin
  if p_max_age_seconds is null or p_max_age_seconds < 1 or p_max_age_seconds > 600 then
    raise exception 'Maximum age must be between 1 and 600 seconds.' using errcode = '22023';
  end if;
  case p_window
    when '5m' then v_duration := interval '5 minutes'; v_tolerance := interval '2 minutes 30 seconds';
    when '1h' then v_duration := interval '1 hour'; v_tolerance := interval '5 minutes';
    when '24h' then v_duration := interval '24 hours'; v_tolerance := interval '10 minutes';
    else raise exception 'Unsupported Movers window.' using errcode = '22023';
  end case;

  return query
  with latest_batch as (
    select batch.batch_id, batch.market_count
    from public.market_current_snapshot_batches batch
    where batch.observed_at <= current_timestamp
      and (select count(*) from public.market_current_snapshot_markets counted
           where counted.batch_id = batch.batch_id
             and counted.quality_status = 'qualified'
             and counted.price_observed_at between
               current_timestamp - make_interval(secs => p_max_age_seconds)
               and current_timestamp) = batch.market_count
    order by batch.observed_at desc limit 1
  ), current_snapshot as (
    select batch.batch_id, batch.market_count, min(market.price_observed_at) as price_observed_at
    from latest_batch batch
    join public.market_current_snapshot_markets market on market.batch_id = batch.batch_id
    where market.quality_status = 'qualified'
    group by batch.batch_id, batch.market_count
  )
  select snapshot.price_observed_at, snapshot.market_count,
    current_market.market_id, current_market.market_name, current_market.category,
    current_market.venue, current_market.protocol_native, current_market.closes_at,
    current_market.yes_probability, current_market.no_probability,
    historical.bucket_at, historical.observed_at, historical.yes_probability
  from current_snapshot snapshot
  join public.market_current_snapshot_markets current_market
    on current_market.batch_id = snapshot.batch_id and current_market.quality_status = 'qualified'
  left join lateral (
    select observation.bucket_at, observation.observed_at, observation.yes_probability
    from public.market_probability_observations observation
    where observation.market_id = current_market.market_id
      and observation.quality_status = 'qualified'
      and observation.observed_at between snapshot.price_observed_at - v_duration - v_tolerance
                                         and snapshot.price_observed_at - v_duration + v_tolerance
    order by abs(extract(epoch from observation.observed_at - (snapshot.price_observed_at - v_duration))),
      observation.observed_at desc limit 1
  ) historical on true
  where current_market.closes_at is null or current_market.closes_at > snapshot.price_observed_at
  order by current_market.market_id;
end;
$$;

alter function public.read_market_movers_fallback(text, integer) owner to postgres;
revoke all on function public.read_market_movers_fallback(text, integer) from public, anon, authenticated;
grant execute on function public.read_market_movers_fallback(text, integer)
  to anon, authenticated, service_role;

create or replace function public.read_market_probability_series(
  p_market_ids text[],
  p_start_at timestamptz,
  p_end_at timestamptz
) returns table (
  market_id text,
  observed_at timestamptz,
  yes_probability numeric
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_market_ids is null or cardinality(p_market_ids) < 1 or cardinality(p_market_ids) > 50 then
    raise exception 'Between 1 and 50 market IDs are required.' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(p_market_ids) requested(market_id)
    where requested.market_id is null or length(requested.market_id) not between 1 and 120
  ) then
    raise exception 'Market IDs must contain between 1 and 120 characters.' using errcode = '22023';
  end if;
  if p_start_at is null or p_end_at is null
     or not isfinite(p_start_at) or not isfinite(p_end_at)
     or p_start_at >= p_end_at
     or p_end_at - p_start_at > interval '48 hours' then
    raise exception 'A valid history window of at most 48 hours is required.' using errcode = '22023';
  end if;

  return query
  select observation.market_id, observation.observed_at, observation.yes_probability
  from public.market_probability_observations observation
  where observation.market_id = any(p_market_ids)
    and observation.quality_status = 'qualified'
    and observation.observed_at between p_start_at and p_end_at
  order by observation.market_id, observation.observed_at;
end;
$$;

alter function public.read_market_probability_series(text[], timestamptz, timestamptz) owner to postgres;
revoke all on function public.read_market_probability_series(text[], timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.read_market_probability_series(text[], timestamptz, timestamptz)
  to anon, authenticated, service_role;
