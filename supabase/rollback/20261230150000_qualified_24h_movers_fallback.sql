-- Restore the previous fallback behavior without changing data or ACLs.
begin;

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
  return query with latest as(
    select b.batch_id,b.market_count,min(m.price_observed_at) observed_at
    from public.market_current_snapshot_batches b join public.market_current_snapshot_markets m on m.batch_id=b.batch_id
    where b.observed_at<=current_timestamp and m.quality_status='qualified'
      and m.market_identity_key is not null and m.continuity_started_at is not null
    group by b.batch_id,b.market_count
    having count(*)=b.market_count and min(m.price_observed_at)>=current_timestamp-make_interval(secs=>p_max_age_seconds)
    order by min(m.price_observed_at) desc limit 1
  ) select l.observed_at,l.market_count,m.market_id,m.market_identity_key,m.market_name,m.category,m.venue,
    m.protocol_native,m.closes_at,m.yes_probability,m.no_probability,m.continuity_started_at,
    h.bucket_at,h.observed_at,h.ingested_at,h.continuity_started_at,h.yes_probability
  from latest l join public.market_current_snapshot_markets m on m.batch_id=l.batch_id
  left join lateral(select o.bucket_at,o.observed_at,o.ingested_at,o.continuity_started_at,o.yes_probability
    from public.market_probability_observations o
    where o.market_identity_key=m.market_identity_key and o.quality_status='qualified'
      and o.continuity_started_at=m.continuity_started_at
      and o.observed_at between l.observed_at-v_duration-v_tolerance and l.observed_at-v_duration+v_tolerance
    order by abs(extract(epoch from o.observed_at-(l.observed_at-v_duration))),o.observed_at desc limit 1)h on true
  where m.closes_at is null or m.closes_at>l.observed_at order by m.market_id;
end $$;

commit;
