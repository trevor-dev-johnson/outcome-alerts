-- Phase 2B: old midpoint observations remain explicitly unverified. Only
-- timestamped, bounded-spread Hyperliquid BBO observations may be published.
alter table public.market_probability_observations
  add column quality_status text not null default 'unverified'
    check (quality_status in ('qualified', 'unverified')),
  add column provenance text not null default 'legacy-unverified'
    check (provenance in ('legacy-unverified', 'hyperliquid-bbo-yes', 'hyperliquid-bbo-no', 'hyperliquid-bbo-dual')),
  add column yes_best_bid numeric check (yes_best_bid between 0 and 1),
  add column yes_best_ask numeric check (yes_best_ask between 0 and 1),
  add column no_best_bid numeric check (no_best_bid between 0 and 1),
  add column no_best_ask numeric check (no_best_ask between 0 and 1),
  add column max_spread numeric check (max_spread between 0 and 0.10);

alter table public.market_current_snapshot_markets
  add column yes_coin text,
  add column no_coin text,
  add column price_observed_at timestamptz,
  add column quality_status text not null default 'unverified'
    check (quality_status in ('qualified', 'unverified')),
  add column provenance text not null default 'legacy-unverified'
    check (provenance in ('legacy-unverified', 'hyperliquid-bbo-yes', 'hyperliquid-bbo-no', 'hyperliquid-bbo-dual')),
  add column yes_best_bid numeric check (yes_best_bid between 0 and 1),
  add column yes_best_ask numeric check (yes_best_ask between 0 and 1),
  add column no_best_bid numeric check (no_best_bid between 0 and 1),
  add column no_best_ask numeric check (no_best_ask between 0 and 1),
  add column max_spread numeric check (max_spread between 0 and 0.10);

create or replace function public.publish_market_current_snapshot(
  p_observed_at timestamptz,
  p_markets jsonb
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch_id uuid;
  v_market_count integer;
begin
  if p_observed_at is null or not isfinite(p_observed_at)
     or p_observed_at > clock_timestamp() + interval '2 seconds'
     or p_observed_at < clock_timestamp() - interval '2 minutes' then
    raise exception 'Observation timestamp is outside the publication window.' using errcode = '22023';
  end if;
  if p_markets is null or jsonb_typeof(p_markets) <> 'array' then
    raise exception 'Markets must be a JSON array.' using errcode = '22023';
  end if;
  v_market_count := jsonb_array_length(p_markets);
  if v_market_count < 1 or v_market_count > 900 then
    raise exception 'Snapshot must contain between 1 and 900 markets.' using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_markets) as market(
      market_id text, market_name text, yes_coin text, no_coin text,
      category text, venue text, protocol_native boolean, closes_at timestamptz,
      yes_probability numeric, no_probability numeric, price_observed_at timestamptz,
      quality_status text, provenance text,
      yes_best_bid numeric, yes_best_ask numeric, no_best_bid numeric, no_best_ask numeric,
      max_spread numeric
    )
    where market.market_id is null or length(market.market_id) not between 1 and 120
       or market.market_name is null or length(market.market_name) not between 1 and 500
       or market.yes_coin is null or length(market.yes_coin) not between 1 and 120
       or market.no_coin is null or length(market.no_coin) not between 1 and 120
       or market.yes_coin = market.no_coin
       or market.yes_probability not between 0 and 1
       or market.no_probability not between 0 and 1
       or abs((market.yes_probability + market.no_probability) - 1) > 0.000001
       or market.price_observed_at is null
       or market.price_observed_at > p_observed_at
       or market.price_observed_at < p_observed_at - interval '15 seconds'
       or market.quality_status <> 'qualified'
       or market.provenance not in ('hyperliquid-bbo-yes', 'hyperliquid-bbo-no', 'hyperliquid-bbo-dual')
       or market.max_spread is null
       or market.max_spread not between 0 and 0.10
       or (market.yes_best_bid is not null and market.yes_best_ask is not null
           and market.yes_best_ask - market.yes_best_bid > market.max_spread)
       or (market.no_best_bid is not null and market.no_best_ask is not null
           and market.no_best_ask - market.no_best_bid > market.max_spread)
       or (market.provenance = 'hyperliquid-bbo-yes' and (
           market.yes_best_bid is null or market.yes_best_ask is null
           or abs(market.yes_probability - ((market.yes_best_bid + market.yes_best_ask) / 2)) > 0.000001))
       or (market.provenance = 'hyperliquid-bbo-no' and (
           market.no_best_bid is null or market.no_best_ask is null
           or abs(market.no_probability - ((market.no_best_bid + market.no_best_ask) / 2)) > 0.000001))
       or (market.provenance = 'hyperliquid-bbo-dual' and (
           market.yes_best_bid is null or market.yes_best_ask is null
           or market.no_best_bid is null or market.no_best_ask is null
           or abs(((market.yes_best_bid + market.yes_best_ask) / 2)
             - (1 - ((market.no_best_bid + market.no_best_ask) / 2))) > 0.05
           or abs(market.yes_probability - (
             (((market.yes_best_bid + market.yes_best_ask) / 2)
               + (1 - ((market.no_best_bid + market.no_best_ask) / 2))) / 2
           )) > 0.000001))
       or not (
         (market.yes_best_bid is not null and market.yes_best_ask is not null
          and market.yes_best_bid <= market.yes_best_ask)
         or
         (market.no_best_bid is not null and market.no_best_ask is not null
          and market.no_best_bid <= market.no_best_ask)
       )
  ) then
    raise exception 'Snapshot contains an unqualified market.' using errcode = '22023';
  end if;

  if (select count(distinct market.market_id)
      from jsonb_to_recordset(p_markets) as market(market_id text)) <> v_market_count then
    raise exception 'Snapshot market IDs must be unique.' using errcode = '22023';
  end if;

  insert into public.market_current_snapshot_batches(observed_at, market_count)
  values (p_observed_at, v_market_count)
  on conflict (observed_at) do update
    set market_count = excluded.market_count, published_at = clock_timestamp()
  returning batch_id into v_batch_id;

  delete from public.market_current_snapshot_markets where batch_id = v_batch_id;
  insert into public.market_current_snapshot_markets(
    batch_id, market_id, market_name, yes_coin, no_coin, category, venue,
    protocol_native, closes_at, yes_probability, no_probability,
    price_observed_at, quality_status, provenance,
    yes_best_bid, yes_best_ask, no_best_bid, no_best_ask, max_spread
  )
  select v_batch_id, market.market_id, market.market_name, market.yes_coin, market.no_coin,
    market.category, market.venue, coalesce(market.protocol_native, false), market.closes_at,
    market.yes_probability, market.no_probability, market.price_observed_at,
    market.quality_status, market.provenance,
    market.yes_best_bid, market.yes_best_ask, market.no_best_bid, market.no_best_ask,
    market.max_spread
  from jsonb_to_recordset(p_markets) as market(
    market_id text, market_name text, yes_coin text, no_coin text,
    category text, venue text, protocol_native boolean, closes_at timestamptz,
    yes_probability numeric, no_probability numeric, price_observed_at timestamptz,
    quality_status text, provenance text,
    yes_best_bid numeric, yes_best_ask numeric, no_best_bid numeric, no_best_ask numeric,
    max_spread numeric
  );

  delete from public.market_current_snapshot_batches
  where batch_id <> v_batch_id and observed_at < p_observed_at - interval '20 minutes';
  return v_market_count;
end;
$$;

alter function public.publish_market_current_snapshot(timestamptz, jsonb) owner to postgres;
revoke all on function public.publish_market_current_snapshot(timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.publish_market_current_snapshot(timestamptz, jsonb) to service_role;

create or replace function public.read_qualified_market_snapshot(p_max_age_seconds integer)
returns table (
  snapshot_observed_at timestamptz, market_id text, market_name text,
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
    select batch.batch_id, batch.observed_at
    from public.market_current_snapshot_batches batch
    where batch.observed_at between current_timestamp - make_interval(secs => p_max_age_seconds) and current_timestamp
      and (select count(*) from public.market_current_snapshot_markets counted
           where counted.batch_id = batch.batch_id and counted.quality_status = 'qualified') = batch.market_count
    order by batch.observed_at desc limit 1
  )
  select batch.observed_at, market.market_id, market.market_name,
    market.yes_coin, market.no_coin, market.category, market.venue, market.protocol_native,
    market.closes_at, market.yes_probability, market.no_probability,
    market.price_observed_at, market.provenance,
    market.yes_best_bid, market.yes_best_ask, market.no_best_bid, market.no_best_ask,
    market.max_spread
  from latest_batch batch
  join public.market_current_snapshot_markets market on market.batch_id = batch.batch_id
  where market.quality_status = 'qualified'
    and market.price_observed_at >= current_timestamp - interval '60 seconds'
    and (market.closes_at is null or market.closes_at > batch.observed_at)
  order by market.market_id;
end;
$$;

alter function public.read_qualified_market_snapshot(integer) owner to postgres;
revoke all on function public.read_qualified_market_snapshot(integer) from public, anon, authenticated;
grant execute on function public.read_qualified_market_snapshot(integer) to anon, authenticated, service_role;

-- Existing rows retain the defaults above and are excluded from both history and Movers.
create or replace function public.closest_market_probability_observations(
  p_market_ids text[], p_target_at timestamptz, p_tolerance_seconds integer
) returns table (market_id text, bucket_at timestamptz, observed_at timestamptz, yes_probability numeric)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_market_ids is null or cardinality(p_market_ids) = 0 then return; end if;
  if cardinality(p_market_ids) > 300 then
    raise exception 'At most 300 market IDs may be requested.' using errcode = '22023';
  end if;
  if p_target_at is null or not isfinite(p_target_at) then
    raise exception 'A finite target timestamp is required.' using errcode = '22023';
  end if;
  if p_tolerance_seconds is null or p_tolerance_seconds < 0 or p_tolerance_seconds > 600 then
    raise exception 'Tolerance must be between 0 and 600 seconds.' using errcode = '22023';
  end if;
  return query
  select distinct on (observation.market_id)
    observation.market_id, observation.bucket_at, observation.observed_at, observation.yes_probability
  from public.market_probability_observations observation
  where observation.market_id = any(p_market_ids)
    and observation.quality_status = 'qualified'
    and observation.observed_at between p_target_at - make_interval(secs => p_tolerance_seconds)
                                      and p_target_at + make_interval(secs => p_tolerance_seconds)
  order by observation.market_id,
    abs(extract(epoch from observation.observed_at - p_target_at)), observation.observed_at desc;
end;
$$;

alter function public.closest_market_probability_observations(text[], timestamptz, integer) owner to postgres;
revoke all on function public.closest_market_probability_observations(text[], timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.closest_market_probability_observations(text[], timestamptz, integer)
  to anon, authenticated, service_role;

-- The existing durable fallback keeps its return contract; these predicates make
-- both its current and lateral historical inputs fail closed.
create index market_probability_observations_qualified_time
  on public.market_probability_observations (market_id, observed_at desc)
  where quality_status = 'qualified';

create or replace function public.read_market_movers_fallback(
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
    select batch.batch_id, batch.observed_at, batch.market_count
    from public.market_current_snapshot_batches batch
    where batch.observed_at between current_timestamp - make_interval(secs => p_max_age_seconds) and current_timestamp
      and (select count(*) from public.market_current_snapshot_markets counted
           where counted.batch_id = batch.batch_id and counted.quality_status = 'qualified') = batch.market_count
    order by batch.observed_at desc limit 1
  )
  select batch.observed_at, batch.market_count,
    current_market.market_id, current_market.market_name, current_market.category,
    current_market.venue, current_market.protocol_native, current_market.closes_at,
    current_market.yes_probability, current_market.no_probability,
    historical.bucket_at, historical.observed_at, historical.yes_probability
  from latest_batch batch
  join public.market_current_snapshot_markets current_market
    on current_market.batch_id = batch.batch_id and current_market.quality_status = 'qualified'
  left join lateral (
    select observation.bucket_at, observation.observed_at, observation.yes_probability
    from public.market_probability_observations observation
    where observation.market_id = current_market.market_id
      and observation.quality_status = 'qualified'
      and observation.observed_at between batch.observed_at - v_duration - v_tolerance
                                         and batch.observed_at - v_duration + v_tolerance
    order by abs(extract(epoch from observation.observed_at - (batch.observed_at - v_duration))),
      observation.observed_at desc limit 1
  ) historical on true
  where (current_market.closes_at is null or current_market.closes_at > batch.observed_at)
    and current_market.price_observed_at >= batch.observed_at - interval '15 seconds'
  order by current_market.market_id;
end;
$$;

alter function public.read_market_movers_fallback(text, integer) owner to postgres;
revoke all on function public.read_market_movers_fallback(text, integer) from public, anon, authenticated;
grant execute on function public.read_market_movers_fallback(text, integer)
  to anon, authenticated, service_role;
