-- Phase 2E: source time, ingestion time, bucket time, and continuity are
-- independent facts. Legacy observations remain preserved and unverified.
alter table public.market_probability_observations
  add column ingested_at timestamptz,
  add column continuity_started_at timestamptz,
  add constraint qualified_history_temporal_integrity check (
    quality_status <> 'qualified' or (
      ingested_at is not null and continuity_started_at is not null
      and isfinite(ingested_at) and isfinite(continuity_started_at)
      and continuity_started_at <= observed_at
      and observed_at <= ingested_at
      and ingested_at - observed_at <= interval '15 seconds'
      and market_identity_key ~ ('^hip4:' || market_id || ':[0-9a-f]{64}$')
    )
  );

alter table public.market_current_snapshot_markets
  add column continuity_started_at timestamptz,
  add constraint qualified_snapshot_continuity_integrity check (
    continuity_started_at is null or (
      isfinite(continuity_started_at)
      and price_observed_at is not null
      and continuity_started_at <= price_observed_at
    )
  );

create index market_probability_identity_qualified_time
  on public.market_probability_observations (market_identity_key, observed_at desc)
  include (bucket_at, ingested_at, continuity_started_at, yes_probability)
  where quality_status = 'qualified';

create function public.publish_history_integrity_market_snapshot(
  p_observed_at timestamptz, p_markets jsonb
) returns integer language plpgsql security definer set search_path='' as $$
declare v_count integer;
begin
  if p_markets is null or jsonb_typeof(p_markets) <> 'array' or exists (
    select 1 from jsonb_to_recordset(p_markets) m(
      market_id text, market_identity_key text, price_observed_at timestamptz,
      continuity_started_at timestamptz, quality_status text
    ) where m.quality_status <> 'qualified'
      or m.market_identity_key is null
      or m.market_identity_key !~ ('^hip4:' || m.market_id || ':[0-9a-f]{64}$')
      or m.price_observed_at is null or not isfinite(m.price_observed_at)
      or m.continuity_started_at is null or not isfinite(m.continuity_started_at)
      or m.continuity_started_at > m.price_observed_at
      or m.price_observed_at > p_observed_at
      or p_observed_at - m.price_observed_at > interval '15 seconds'
  ) then
    raise exception 'Snapshot contains invalid historical continuity.' using errcode='22023';
  end if;
  v_count := public.publish_market_current_snapshot_with_identity(p_observed_at,p_markets);
  update public.market_current_snapshot_markets stored
  set continuity_started_at=incoming.continuity_started_at
  from public.market_current_snapshot_batches batch,
       jsonb_to_recordset(p_markets) incoming(market_id text,continuity_started_at timestamptz)
  where batch.observed_at=p_observed_at and stored.batch_id=batch.batch_id
    and stored.market_id=incoming.market_id;
  if (select count(*) from public.market_current_snapshot_markets stored
      join public.market_current_snapshot_batches batch on batch.batch_id=stored.batch_id
      where batch.observed_at=p_observed_at and stored.continuity_started_at is not null) <> v_count then
    raise exception 'Snapshot continuity publication was incomplete.' using errcode='22023';
  end if;
  return v_count;
end $$;
alter function public.publish_history_integrity_market_snapshot(timestamptz,jsonb) owner to postgres;
revoke all on function public.publish_history_integrity_market_snapshot(timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.publish_history_integrity_market_snapshot(timestamptz,jsonb) to service_role;

create function public.read_history_integrity_market_snapshot(p_max_age_seconds integer)
returns table(
  snapshot_observed_at timestamptz,snapshot_market_count integer,
  market_id text,market_identity_key text,market_name text,yes_coin text,no_coin text,
  category text,venue text,protocol_native boolean,closes_at timestamptz,
  yes_probability numeric,no_probability numeric,price_observed_at timestamptz,
  continuity_started_at timestamptz,provenance text,
  yes_best_bid numeric,yes_best_ask numeric,no_best_bid numeric,no_best_ask numeric,max_spread numeric
) language sql stable security definer set search_path='' as $$
  select legacy.snapshot_observed_at,legacy.snapshot_market_count,
    legacy.market_id,legacy.market_identity_key,legacy.market_name,legacy.yes_coin,legacy.no_coin,
    legacy.category,legacy.venue,legacy.protocol_native,legacy.closes_at,
    legacy.yes_probability,legacy.no_probability,legacy.price_observed_at,
    stored.continuity_started_at,legacy.provenance,
    legacy.yes_best_bid,legacy.yes_best_ask,legacy.no_best_bid,legacy.no_best_ask,legacy.max_spread
  from public.read_identity_qualified_market_snapshot(p_max_age_seconds) legacy
  join public.market_current_snapshot_batches batch on batch.observed_at=legacy.snapshot_observed_at
  join public.market_current_snapshot_markets stored
    on stored.batch_id=batch.batch_id and stored.market_identity_key=legacy.market_identity_key
  where stored.continuity_started_at is not null
    and stored.continuity_started_at<=stored.price_observed_at
$$;
alter function public.read_history_integrity_market_snapshot(integer) owner to postgres;
revoke all on function public.read_history_integrity_market_snapshot(integer) from public,anon,authenticated;
grant execute on function public.read_history_integrity_market_snapshot(integer) to anon,authenticated,service_role;

create function public.closest_history_integrity_observations(
  p_market_ids text[],p_target_at timestamptz,p_tolerance_seconds integer
) returns table(
  market_id text,market_identity_key text,bucket_at timestamptz,observed_at timestamptz,
  ingested_at timestamptz,continuity_started_at timestamptz,yes_probability numeric
) language plpgsql stable security definer set search_path='' as $$
begin
  if p_market_ids is null or cardinality(p_market_ids)=0 then return; end if;
  if cardinality(p_market_ids)>300 or p_tolerance_seconds is null or p_tolerance_seconds not between 0 and 600
    or p_target_at is null or not isfinite(p_target_at)
    or exists(select 1 from unnest(p_market_ids) requested(identity_key)
      where requested.identity_key is null or requested.identity_key !~ '^hip4:[0-9]+:[0-9a-f]{64}$') then
    raise exception 'Invalid historical observation request' using errcode='22023';
  end if;
  return query
  select distinct on(o.market_identity_key)
    o.market_id,o.market_identity_key,o.bucket_at,o.observed_at,o.ingested_at,o.continuity_started_at,o.yes_probability
  from public.market_probability_observations o
  where o.market_identity_key=any(p_market_ids) and o.quality_status='qualified'
    and o.ingested_at is not null and o.continuity_started_at is not null
    and o.observed_at between p_target_at-make_interval(secs=>p_tolerance_seconds)
      and p_target_at+make_interval(secs=>p_tolerance_seconds)
  order by o.market_identity_key,abs(extract(epoch from o.observed_at-p_target_at)),o.observed_at desc;
end $$;
alter function public.closest_history_integrity_observations(text[],timestamptz,integer) owner to postgres;
revoke all on function public.closest_history_integrity_observations(text[],timestamptz,integer) from public,anon,authenticated;
grant execute on function public.closest_history_integrity_observations(text[],timestamptz,integer) to anon,authenticated,service_role;

create function public.read_history_integrity_probability_series(text[],timestamptz,timestamptz,timestamptz)
returns table(
  market_id text,market_identity_key text,bucket_at timestamptz,observed_at timestamptz,
  ingested_at timestamptz,continuity_started_at timestamptz,yes_probability numeric
) language plpgsql stable security definer set search_path='' as $$
begin
  if $1 is null or cardinality($1)<>1 or ($1)[1] !~ '^hip4:[0-9]+:[0-9a-f]{64}$'
    or $2 is null or $3 is null or $4 is null or not isfinite($2) or not isfinite($3) or not isfinite($4)
    or $3<$2 or $3-$2>interval '24 hours' or $4>$3 then
    raise exception 'Invalid historical series request' using errcode='22023';
  end if;
  return query select o.market_id,o.market_identity_key,o.bucket_at,o.observed_at,
    o.ingested_at,o.continuity_started_at,o.yes_probability
  from public.market_probability_observations o
  where o.market_identity_key=($1)[1] and o.quality_status='qualified'
    and o.continuity_started_at=$4
    and o.observed_at between $2 and $3
    and o.ingested_at is not null and o.continuity_started_at is not null
  order by o.observed_at;
end $$;
alter function public.read_history_integrity_probability_series(text[],timestamptz,timestamptz,timestamptz) owner to postgres;
revoke all on function public.read_history_integrity_probability_series(text[],timestamptz,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.read_history_integrity_probability_series(text[],timestamptz,timestamptz,timestamptz) to anon,authenticated,service_role;

create function public.read_history_integrity_movers_fallback(p_window text,p_max_age_seconds integer)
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
alter function public.read_history_integrity_movers_fallback(text,integer) owner to postgres;
revoke all on function public.read_history_integrity_movers_fallback(text,integer) from public,anon,authenticated;
grant execute on function public.read_history_integrity_movers_fallback(text,integer) to anon,authenticated,service_role;

create or replace function public.claim_radar_event_with_identity(
  p_subscription uuid,p_generation bigint,p_market text,p_market_identity_key text,
  p_current_bucket timestamptz,p_baseline_bucket timestamptz,p_event uuid
) returns boolean language plpgsql security definer set search_path='' as $$
declare owner_id uuid;s public.radar_subscriptions%rowtype;c public.market_probability_observations%rowtype;
  b public.market_probability_observations%rowtype;duration_seconds integer;tolerance_seconds integer;
begin
  select user_id into owner_id from public.radar_subscriptions where id=p_subscription;
  if owner_id is null then return false;end if;
  perform 1 from public.radar_accounts where user_id=owner_id for update;
  select * into s from public.radar_subscriptions where id=p_subscription for update;
  if not found or s.paused or s.generation is distinct from p_generation
    or(s.target_kind='market' and(s.target<>p_market or s.market_identity_key<>p_market_identity_key))then return false;end if;
  if not exists(select 1 from public.profiles where id=owner_id and telegram_chat_id is not null)then return false;end if;
  if exists(select 1 from public.radar_events where id=p_event and subscription_id=s.id
    and generation=p_generation and market_id=p_market and market_identity_key=p_market_identity_key
    and current_bucket=p_current_bucket and baseline_bucket=p_baseline_bucket and status='reserved')then return true;end if;
  select * into c from public.market_probability_observations
    where market_identity_key=p_market_identity_key and bucket_at=p_current_bucket and quality_status='qualified';
  select * into b from public.market_probability_observations
    where market_identity_key=p_market_identity_key and bucket_at=p_baseline_bucket and quality_status='qualified';
  if c.market_identity_key is null or b.market_identity_key is null
    or c.market_id<>p_market or b.market_id<>p_market
    or c.continuity_started_at is null or c.continuity_started_at<>b.continuity_started_at then return false;end if;
  duration_seconds:=case s.window_name when '5m' then 300 when '1h' then 3600 else 86400 end;
  tolerance_seconds:=case s.window_name when '5m' then 150 when '1h' then 300 else 600 end;
  if c.observed_at>clock_timestamp() or c.observed_at<clock_timestamp()-interval '60 seconds'
    or c.ingested_at>clock_timestamp() or c.bucket_at=b.bucket_at
    or c.observed_at-b.observed_at<interval '150 seconds'
    or abs(extract(epoch from c.observed_at-b.observed_at)-duration_seconds)>tolerance_seconds
    or abs(c.yes_probability-b.yes_probability)*100<s.threshold_points then return false;end if;
  if exists(select 1 from public.radar_events where user_id=owner_id and created_at>clock_timestamp()-interval '1 hour'
    and((target_kind=s.target_kind and target=s.target and window_name=s.window_name)
      or(market_id=p_market and window_name=s.window_name)))then return false;end if;
  if(select count(*) from public.radar_events where user_id=owner_id and created_at>clock_timestamp()-interval '1 hour')>=6 then return false;end if;
  insert into public.radar_events(id,user_id,subscription_id,generation,target_kind,target,window_name,
    market_id,market_identity_key,current_bucket,baseline_bucket,current_at,baseline_at,current_probability,baseline_probability)
  values(p_event,owner_id,s.id,s.generation,s.target_kind,s.target,s.window_name,
    p_market,p_market_identity_key,c.bucket_at,b.bucket_at,c.observed_at,b.observed_at,c.yes_probability,b.yes_probability)
  on conflict do nothing;
  return found;
end $$;
alter function public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid) owner to postgres;
revoke all on function public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid) to service_role;
