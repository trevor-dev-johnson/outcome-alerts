begin;

-- Internal selector shared by the live and durable one-hour reads.
create function public.select_guarded_hour_mover_baseline(
  p_identity text, p_current_at timestamptz, p_current_run timestamptz
)
returns table (
  market_id text, market_identity_key text, bucket_at timestamptz, observed_at timestamptz,
  ingested_at timestamptz, continuity_started_at timestamptz, yes_probability numeric,
  comparison_kind text
)
language sql stable set search_path='' as $$
  with qualified as materialized (
    select o.market_id,o.market_identity_key,o.bucket_at,o.observed_at,o.ingested_at,
      o.continuity_started_at,o.yes_probability
    from public.market_probability_observations o
    where isfinite(p_current_run) and p_current_run<=p_current_at
      and o.market_identity_key=p_identity and o.market_id=split_part(p_identity,':',2)
      and o.quality_status='qualified'
      and o.observed_at>=p_current_at-interval '65 minutes' and o.observed_at<p_current_at
      and o.bucket_at=date_bin(interval '5 minutes',o.observed_at,'1970-01-01Z'::timestamptz)
      and isfinite(o.continuity_started_at) and o.continuity_started_at<=o.observed_at
      and o.ingested_at-o.observed_at between interval '0 seconds' and interval '15 seconds'
      and o.ingested_at<=p_current_at and o.yes_probability between 0 and 1
  ), preferred as (
    select q.* from qualified q
    where q.observed_at<=p_current_at-interval '55 minutes'
      and (q.continuity_started_at=p_current_run or q.observed_at<p_current_run)
    order by (q.continuity_started_at=p_current_run) desc,
      abs(extract(epoch from q.observed_at-(p_current_at-interval '1 hour'))),q.observed_at desc
    limit 1
  )
  select h.*, case
    when h.continuity_started_at=p_current_run then 'same-run'
    when p_current_at-p_current_run<interval '60 seconds' then 'blocked'
    when exists (
      select 1 from (
        select p.observed_at-lag(p.observed_at) over w as elapsed,
          p.bucket_at-lag(p.bucket_at) over w as bucket_gap
        from (
          select q.observed_at,q.bucket_at from qualified q where q.observed_at>=h.observed_at
          union all
          select p_current_at,date_bin(interval '5 minutes',p_current_at,'1970-01-01Z'::timestamptz)
        ) p window w as (order by p.observed_at)
      ) gaps where gaps.elapsed>interval '6 minutes' or gaps.bucket_gap>interval '5 minutes'
    ) then 'blocked'
    else 'guarded'
  end
  from preferred h;
$$;
alter function public.select_guarded_hour_mover_baseline(text,timestamptz,timestamptz) owner to postgres;
revoke all on function public.select_guarded_hour_mover_baseline(text,timestamptz,timestamptz) from public,anon,authenticated,service_role;

create function public.read_guarded_hour_mover_baselines(
  p_market_ids text[], p_target_at timestamptz, p_tolerance_seconds integer,
  p_continuity_started_at timestamptz[]
)
returns table (
  market_id text, market_identity_key text, bucket_at timestamptz, observed_at timestamptz,
  ingested_at timestamptz, continuity_started_at timestamptz, yes_probability numeric,
  comparison_kind text
)
language plpgsql stable security definer set search_path='' as $$
declare v_current_at timestamptz;
begin
  if p_market_ids is null or cardinality(p_market_ids) not between 1 and 300
    or p_continuity_started_at is null or cardinality(p_continuity_started_at)<>cardinality(p_market_ids)
    or p_tolerance_seconds is distinct from 300
    or p_target_at is null or not isfinite(p_target_at)
    or exists(select 1 from unnest(p_market_ids) x(identity)
              where x.identity is null or x.identity !~ '^hip4:[0-9]{1,120}:[0-9a-f]{64}$')
    or (select count(distinct identity) from unnest(p_market_ids) x(identity))<>cardinality(p_market_ids)
  then raise exception 'Invalid one-hour history request' using errcode='22023'; end if;
  if p_target_at not between current_timestamp-interval '61 minutes' and current_timestamp-interval '1 hour'
  then return; end if;
  v_current_at:=p_target_at+interval '1 hour';

  return query
  select h.* from unnest(p_market_ids,p_continuity_started_at) x(identity,run_start)
  cross join lateral public.select_guarded_hour_mover_baseline(x.identity,v_current_at,x.run_start) h;
end $$;
alter function public.read_guarded_hour_mover_baselines(text[],timestamptz,integer,timestamptz[]) owner to postgres;
revoke all on function public.read_guarded_hour_mover_baselines(text[],timestamptz,integer,timestamptz[]) from public,anon,authenticated;
grant execute on function public.read_guarded_hour_mover_baselines(text[],timestamptz,integer,timestamptz[]) to anon,authenticated,service_role;

create function public.read_guarded_hour_movers_fallback(p_max_age_seconds integer)
returns table (
  snapshot_observed_at timestamptz,snapshot_market_count integer,market_id text,market_identity_key text,
  market_name text,category text,venue text,protocol_native boolean,closes_at timestamptz,
  yes_probability numeric,no_probability numeric,continuity_started_at timestamptz,
  historical_bucket_at timestamptz,historical_observed_at timestamptz,historical_ingested_at timestamptz,
  historical_continuity_started_at timestamptz,historical_yes_probability numeric,comparison_kind text
)
language plpgsql stable security definer set search_path='' as $$
begin
  if p_max_age_seconds is null or p_max_age_seconds not between 1 and 600 then
    raise exception 'Invalid maximum age' using errcode='22023';
  end if;
  return query with batch as (
    select b.batch_id,b.observed_at
    from public.market_current_snapshot_batches b
    where b.observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp
      and (select count(*) from public.market_current_snapshot_markets x where x.batch_id=b.batch_id)=b.market_count
    order by b.observed_at desc limit 1
  ), qualified as materialized (
    select m.* from batch b join public.market_current_snapshot_markets m using(batch_id)
    where m.quality_status='qualified'
      and m.market_identity_key ~ '^hip4:[0-9]{1,120}:[0-9a-f]{64}$'
      and split_part(m.market_identity_key,':',2)=m.market_id
      and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and b.observed_at
      and isfinite(m.continuity_started_at) and m.continuity_started_at<=m.price_observed_at
      and (m.closes_at is null or m.closes_at>b.observed_at)
      and m.yes_probability between 0 and 1 and m.no_probability between 0 and 1
      and abs(m.yes_probability+m.no_probability-1)<=0.000001
  ), endpoint as (
    select min(q.price_observed_at) as observed_at from qualified q
  )
  select e.observed_at,count(*) over ()::integer,m.market_id,m.market_identity_key,m.market_name,
    m.category,m.venue,m.protocol_native,m.closes_at,m.yes_probability,m.no_probability,m.continuity_started_at,
    h.bucket_at,h.observed_at,h.ingested_at,h.continuity_started_at,h.yes_probability,h.comparison_kind
  from qualified m cross join endpoint e
  left join lateral public.select_guarded_hour_mover_baseline(m.market_identity_key,e.observed_at,m.continuity_started_at) h on true
  where m.continuity_started_at<=e.observed_at
  order by m.market_id;
end $$;
alter function public.read_guarded_hour_movers_fallback(integer) owner to postgres;
revoke all on function public.read_guarded_hour_movers_fallback(integer) from public,anon,authenticated;
grant execute on function public.read_guarded_hour_movers_fallback(integer) to anon,authenticated,service_role;

commit;
