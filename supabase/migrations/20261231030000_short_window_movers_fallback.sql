begin;

-- Keep the public signature and grants. Short-window comparisons
-- continue to require uninterrupted continuity.
create or replace function public.read_history_integrity_movers_fallback(p_window text,p_max_age_seconds integer)
returns table(
  snapshot_observed_at timestamptz,snapshot_market_count integer,market_id text,market_identity_key text,
  market_name text,category text,venue text,protocol_native boolean,closes_at timestamptz,
  yes_probability numeric,no_probability numeric,continuity_started_at timestamptz,
  historical_bucket_at timestamptz,historical_observed_at timestamptz,historical_ingested_at timestamptz,
  historical_continuity_started_at timestamptz,historical_yes_probability numeric
) language plpgsql stable security definer set search_path='' as $$
declare v_duration interval;v_tolerance interval;
begin
  if p_max_age_seconds is null or p_max_age_seconds not between 1 and 600 then raise exception 'Invalid maximum age' using errcode='22023';end if;
  case p_window when '5m' then v_duration:=interval '5 minutes';v_tolerance:=interval '2 minutes 30 seconds';
    when '1h' then v_duration:=interval '1 hour';v_tolerance:=interval '5 minutes';
    when '24h' then v_duration:=interval '24 hours';v_tolerance:=interval '10 minutes';
    else raise exception 'Unsupported Movers window' using errcode='22023';end case;
  if p_window='24h' then
    -- Select one complete catalog batch before filtering its qualified rows.
    -- An unpriced market must not invalidate other endpoints in that batch.
    return query with batch as (
      select b.batch_id,b.observed_at from public.market_current_snapshot_batches b
      where b.observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp
        and (select count(*) from public.market_current_snapshot_markets s where s.batch_id=b.batch_id)=b.market_count
      order by b.observed_at desc limit 1
    ), qualified as materialized (
      select m.* from batch b join public.market_current_snapshot_markets m using(batch_id)
      where m.quality_status='qualified'
        and m.market_identity_key ~ '^hip4:[0-9]+:[0-9a-f]{64}$'
        and split_part(m.market_identity_key,':',2)=m.market_id
        and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp
        and m.continuity_started_at is not null and isfinite(m.continuity_started_at)
        and m.continuity_started_at<=m.price_observed_at
        and (m.closes_at is null or m.closes_at>b.observed_at)
        and m.yes_probability between 0 and 1 and m.no_probability between 0 and 1
        and abs(m.yes_probability+m.no_probability-1)<=0.000001
    ), endpoint as (
      select min(q.price_observed_at) observed_at,count(*)::integer market_count from qualified q
    )
    select e.observed_at,e.market_count,m.market_id,m.market_identity_key,m.market_name,m.category,m.venue,
      m.protocol_native,m.closes_at,m.yes_probability,m.no_probability,m.continuity_started_at,
      h.bucket_at,h.observed_at,h.ingested_at,h.continuity_started_at,h.yes_probability
    from qualified m cross join endpoint e
    left join lateral (
      select o.bucket_at,o.observed_at,o.ingested_at,o.continuity_started_at,o.yes_probability
      from public.market_probability_observations o
      where o.market_identity_key=m.market_identity_key and o.market_id=m.market_id and o.quality_status='qualified'
        and o.ingested_at is not null and o.continuity_started_at is not null
        and o.observed_at between e.observed_at-v_duration-v_tolerance and e.observed_at-v_duration+v_tolerance
      order by abs(extract(epoch from o.observed_at-(e.observed_at-v_duration))),o.observed_at desc limit 1
    ) h on h.bucket_at=date_bin(interval '5 minutes',h.observed_at,'1970-01-01Z'::timestamptz)
      and h.continuity_started_at<=h.observed_at
      and h.ingested_at-h.observed_at between interval '0' and interval '15 seconds'
      and h.ingested_at<=e.observed_at and h.observed_at<e.observed_at
      and (h.continuity_started_at=m.continuity_started_at or h.observed_at<m.continuity_started_at)
      and m.continuity_started_at<=e.observed_at and h.yes_probability between 0 and 1
    order by m.market_id;
    return;
  end if;

  -- A complete batch includes unavailable rows. Validate publication before
  -- selecting qualified, still-open markets and counting the returned subset.
  return query with batch as (
    select b.batch_id,b.observed_at
    from public.market_current_snapshot_batches b
    where b.observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp
      and (select count(*) from public.market_current_snapshot_markets s where s.batch_id=b.batch_id)=b.market_count
    order by b.observed_at desc limit 1
  ), qualified as materialized (
    select m.* from batch b join public.market_current_snapshot_markets m using(batch_id)
    where m.quality_status='qualified'
      and m.market_identity_key ~ '^hip4:[0-9]+:[0-9a-f]{64}$'
      and split_part(m.market_identity_key,':',2)=m.market_id
      and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and b.observed_at
      and isfinite(m.continuity_started_at)
      and m.continuity_started_at<=m.price_observed_at
      and (m.closes_at is null or m.closes_at>b.observed_at)
      and m.yes_probability between 0 and 1 and m.no_probability between 0 and 1
      and abs(m.yes_probability+m.no_probability-1)<=0.000001
  ), endpoint as (
    select min(q.price_observed_at) observed_at from qualified q
  ), eligible as materialized (
    select q.*,e.observed_at as snapshot_at from qualified q cross join endpoint e
    where q.continuity_started_at<=e.observed_at
  )
  select m.snapshot_at,count(*) over ()::integer,m.market_id,m.market_identity_key,m.market_name,m.category,m.venue,
    m.protocol_native,m.closes_at,m.yes_probability,m.no_probability,m.continuity_started_at,
    h.bucket_at,h.observed_at,h.ingested_at,h.continuity_started_at,h.yes_probability
  from eligible m
  left join lateral (
    select o.bucket_at,o.observed_at,o.ingested_at,o.continuity_started_at,o.yes_probability
    from public.market_probability_observations o
    where o.market_identity_key=m.market_identity_key and o.market_id=m.market_id and o.quality_status='qualified'
      and o.continuity_started_at=m.continuity_started_at
      and o.observed_at between m.snapshot_at-v_duration-v_tolerance and m.snapshot_at-v_duration+v_tolerance
      and o.bucket_at=date_bin(interval '5 minutes',o.observed_at,'1970-01-01Z'::timestamptz)
      and o.continuity_started_at<=o.observed_at
      and o.ingested_at-o.observed_at between interval '0' and interval '15 seconds'
      and o.ingested_at<=m.snapshot_at and o.observed_at<m.snapshot_at
      and o.yes_probability between 0 and 1
    order by abs(extract(epoch from o.observed_at-(m.snapshot_at-v_duration))),o.observed_at desc limit 1
  ) h on true order by m.market_id;

end $$;

commit;
