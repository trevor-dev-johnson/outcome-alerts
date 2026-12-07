-- Phase 2D: identity is the authoritative outcome definition fingerprint, not
-- the reusable numeric outcome id. Existing user records are preserved but are
-- not guessed into a new identity.
alter table public.alerts
  add column market_identity_key text,
  add column yes_coin text,
  add column no_coin text,
  add constraint alerts_verified_identity_shape check (
    market_identity_key is null or (
      market_identity_key ~ ('^hip4:' || market_id || ':[0-9a-f]{64}$')
      and yes_coin ~ '^#[0-9]+$' and no_coin ~ '^#[0-9]+$' and yes_coin <> no_coin
    )
  );

alter table public.market_probability_observations add column market_identity_key text;
update public.market_probability_observations
set market_identity_key = 'legacy:' || market_id,
    quality_status = 'unverified', provenance = 'legacy-unverified';
alter table public.market_probability_observations alter column market_identity_key set not null;
alter table public.market_probability_observations drop constraint market_probability_observations_pkey;
alter table public.market_probability_observations
  add primary key (market_identity_key, bucket_at),
  add constraint market_probability_identity_shape check (
    market_identity_key = 'legacy:' || market_id
    or market_identity_key ~ ('^hip4:' || market_id || ':[0-9a-f]{64}$')
  );
create index market_probability_observations_market_time
  on public.market_probability_observations(market_id, observed_at desc);

alter table public.market_current_snapshot_markets
  add column market_identity_key text,
  add constraint current_snapshot_identity_shape check (
    market_identity_key is null or market_identity_key ~ ('^hip4:' || market_id || ':[0-9a-f]{64}$')
  );

alter table public.radar_subscriptions add column market_identity_key text;
alter table public.radar_events add column market_identity_key text;

create function public.publish_market_current_snapshot_with_identity(
  p_observed_at timestamptz, p_markets jsonb
) returns integer language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  if p_markets is null or jsonb_typeof(p_markets) <> 'array' or exists (
    select 1 from jsonb_to_recordset(p_markets) m(
      market_id text, market_identity_key text, yes_coin text, no_coin text
    ) where m.market_identity_key is null
      or m.market_identity_key !~ ('^hip4:' || m.market_id || ':[0-9a-f]{64}$')
      or m.yes_coin is null or m.no_coin is null or m.yes_coin = m.no_coin
  ) then raise exception 'Snapshot contains unresolved market identity.' using errcode = '22023'; end if;
  if (select count(distinct m.market_identity_key) from jsonb_to_recordset(p_markets) m(market_identity_key text))
     <> jsonb_array_length(p_markets) then
    raise exception 'Snapshot identities must be unique.' using errcode = '22023';
  end if;
  v_count := public.publish_market_current_snapshot(p_observed_at, p_markets);
  update public.market_current_snapshot_markets stored
  set market_identity_key = incoming.market_identity_key
  from public.market_current_snapshot_batches batch,
       jsonb_to_recordset(p_markets) incoming(market_id text, market_identity_key text)
  where batch.observed_at = p_observed_at and stored.batch_id = batch.batch_id
    and stored.market_id = incoming.market_id;
  if (select count(*) from public.market_current_snapshot_markets stored
      join public.market_current_snapshot_batches batch on batch.batch_id = stored.batch_id
      where batch.observed_at = p_observed_at and stored.market_identity_key is not null) <> v_count then
    raise exception 'Snapshot identity publication was incomplete.' using errcode = '22023';
  end if;
  return v_count;
end $$;
alter function public.publish_market_current_snapshot_with_identity(timestamptz,jsonb) owner to postgres;
revoke all on function public.publish_market_current_snapshot_with_identity(timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.publish_market_current_snapshot_with_identity(timestamptz,jsonb) to service_role;

create function public.read_identity_qualified_market_snapshot(p_max_age_seconds integer)
returns table (
  snapshot_observed_at timestamptz, snapshot_market_count integer,
  market_id text, market_identity_key text, market_name text, yes_coin text, no_coin text,
  category text, venue text, protocol_native boolean, closes_at timestamptz,
  yes_probability numeric, no_probability numeric, price_observed_at timestamptz, provenance text,
  yes_best_bid numeric, yes_best_ask numeric, no_best_bid numeric, no_best_ask numeric, max_spread numeric
) language sql stable security definer set search_path = '' as $$
  select legacy.snapshot_observed_at, legacy.snapshot_market_count,
    legacy.market_id, stored.market_identity_key, legacy.market_name, legacy.yes_coin, legacy.no_coin,
    legacy.category, legacy.venue, legacy.protocol_native, legacy.closes_at,
    legacy.yes_probability, legacy.no_probability, legacy.price_observed_at, legacy.provenance,
    legacy.yes_best_bid, legacy.yes_best_ask, legacy.no_best_bid, legacy.no_best_ask, legacy.max_spread
  from public.read_qualified_market_snapshot(p_max_age_seconds) legacy
  join public.market_current_snapshot_batches batch on batch.observed_at = legacy.snapshot_observed_at
  join public.market_current_snapshot_markets stored
    on stored.batch_id = batch.batch_id and stored.market_id = legacy.market_id
  where stored.market_identity_key is not null
    and stored.market_identity_key ~ ('^hip4:' || stored.market_id || ':[0-9a-f]{64}$')
$$;
alter function public.read_identity_qualified_market_snapshot(integer) owner to postgres;
revoke all on function public.read_identity_qualified_market_snapshot(integer) from public,anon,authenticated;
grant execute on function public.read_identity_qualified_market_snapshot(integer) to anon,authenticated,service_role;

create function public.closest_identity_market_probability_observations(
  p_market_ids text[], p_target_at timestamptz, p_tolerance_seconds integer
) returns table(market_id text, market_identity_key text, bucket_at timestamptz, observed_at timestamptz, yes_probability numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_market_ids is null or cardinality(p_market_ids) = 0 then return; end if;
  if cardinality(p_market_ids) > 300 or p_tolerance_seconds not between 0 and 600
    or p_target_at is null or not isfinite(p_target_at) then raise exception 'Invalid identity history request' using errcode='22023'; end if;
  return query select distinct on (o.market_identity_key) o.market_id,o.market_identity_key,o.bucket_at,o.observed_at,o.yes_probability
  from public.market_probability_observations o
  where o.market_identity_key = any(p_market_ids) and o.quality_status='qualified'
    and o.observed_at between p_target_at-make_interval(secs=>p_tolerance_seconds) and p_target_at+make_interval(secs=>p_tolerance_seconds)
  order by o.market_identity_key,abs(extract(epoch from o.observed_at-p_target_at)),o.observed_at desc;
end $$;
alter function public.closest_identity_market_probability_observations(text[],timestamptz,integer) owner to postgres;
revoke all on function public.closest_identity_market_probability_observations(text[],timestamptz,integer) from public,anon,authenticated;
grant execute on function public.closest_identity_market_probability_observations(text[],timestamptz,integer) to anon,authenticated,service_role;

create function public.read_identity_market_probability_series(text[],timestamptz,timestamptz)
returns table(market_id text,market_identity_key text,observed_at timestamptz,yes_probability numeric)
language sql stable security definer set search_path='' as $$
  select o.market_id,o.market_identity_key,o.observed_at,o.yes_probability
  from public.market_probability_observations o
  where o.market_identity_key=any($1) and o.quality_status='qualified' and o.observed_at between $2 and $3
  order by o.market_identity_key,o.observed_at
$$;
alter function public.read_identity_market_probability_series(text[],timestamptz,timestamptz) owner to postgres;
revoke all on function public.read_identity_market_probability_series(text[],timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.read_identity_market_probability_series(text[],timestamptz,timestamptz) to anon,authenticated,service_role;

create function public.read_identity_market_movers_fallback(p_window text,p_max_age_seconds integer)
returns table(snapshot_observed_at timestamptz,snapshot_market_count integer,market_id text,market_identity_key text,
  market_name text,category text,venue text,protocol_native boolean,closes_at timestamptz,
  yes_probability numeric,no_probability numeric,historical_bucket_at timestamptz,
  historical_observed_at timestamptz,historical_yes_probability numeric)
language plpgsql stable security definer set search_path='' as $$
declare v_duration interval; v_tolerance interval;
begin
  if p_max_age_seconds not between 1 and 600 then raise exception 'Invalid maximum age' using errcode='22023'; end if;
  case p_window when '5m' then v_duration:=interval '5 minutes';v_tolerance:=interval '2 minutes 30 seconds';
    when '1h' then v_duration:=interval '1 hour';v_tolerance:=interval '5 minutes';
    when '24h' then v_duration:=interval '24 hours';v_tolerance:=interval '10 minutes';
    else raise exception 'Unsupported Movers window' using errcode='22023'; end case;
  return query with latest as (
    select b.batch_id,b.market_count,min(m.price_observed_at) observed_at
    from public.market_current_snapshot_batches b join public.market_current_snapshot_markets m on m.batch_id=b.batch_id
    where b.observed_at<=current_timestamp and m.quality_status='qualified' and m.market_identity_key is not null
    group by b.batch_id,b.market_count
    having count(*)=b.market_count and min(m.price_observed_at)>=current_timestamp-make_interval(secs=>p_max_age_seconds)
    order by min(m.price_observed_at) desc limit 1
  ) select l.observed_at,l.market_count,m.market_id,m.market_identity_key,m.market_name,m.category,m.venue,m.protocol_native,m.closes_at,
    m.yes_probability,m.no_probability,h.bucket_at,h.observed_at,h.yes_probability
  from latest l join public.market_current_snapshot_markets m on m.batch_id=l.batch_id
  left join lateral(select o.bucket_at,o.observed_at,o.yes_probability from public.market_probability_observations o
    where o.market_identity_key=m.market_identity_key and o.quality_status='qualified'
      and o.observed_at between l.observed_at-v_duration-v_tolerance and l.observed_at-v_duration+v_tolerance
    order by abs(extract(epoch from o.observed_at-(l.observed_at-v_duration))),o.observed_at desc limit 1) h on true
  where m.closes_at is null or m.closes_at>l.observed_at order by m.market_id;
end $$;
alter function public.read_identity_market_movers_fallback(text,integer) owner to postgres;
revoke all on function public.read_identity_market_movers_fallback(text,integer) from public,anon,authenticated;
grant execute on function public.read_identity_market_movers_fallback(text,integer) to anon,authenticated,service_role;

create function public.claim_alert_delivery_for_identity(p_alert_id uuid,p_arm_generation bigint,p_claim_id uuid,p_current_price numeric,p_market_identity_key text)
returns bigint language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.alerts where id=p_alert_id and arm_generation=p_arm_generation
    and market_identity_key=p_market_identity_key for update;
  if not found then return null; end if;
  return public.claim_alert_delivery_for_generation(p_alert_id,p_arm_generation,p_claim_id,p_current_price);
end $$;
alter function public.claim_alert_delivery_for_identity(uuid,bigint,uuid,numeric,text) owner to postgres;
revoke all on function public.claim_alert_delivery_for_identity(uuid,bigint,uuid,numeric,text) from public,anon,authenticated;
grant execute on function public.claim_alert_delivery_for_identity(uuid,bigint,uuid,numeric,text) to service_role;
revoke execute on function public.claim_alert_delivery_for_generation(uuid,bigint,uuid,numeric) from service_role;
revoke execute on function public.claim_alert_delivery(uuid,uuid,numeric) from service_role;

create function public.create_radar_subscription(p_kind text,p_target text,p_market_identity_key text,p_window text,p_threshold numeric,p_consent boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
  if p_kind='market' and (p_market_identity_key is null or p_market_identity_key !~ ('^hip4:'||p_target||':[0-9a-f]{64}$')) then
    raise exception 'Verified market identity required' using errcode='22023';
  end if;
  result := public.create_radar_subscription(p_kind,p_target,p_window,p_threshold,p_consent);
  update public.radar_subscriptions set market_identity_key=p_market_identity_key where id=result and user_id=auth.uid();
  return result;
end $$;
alter function public.create_radar_subscription(text,text,text,text,numeric,boolean) owner to postgres;
revoke all on function public.create_radar_subscription(text,text,text,text,numeric,boolean) from public,anon,authenticated;
grant execute on function public.create_radar_subscription(text,text,text,text,numeric,boolean) to authenticated;
revoke execute on function public.create_radar_subscription(text,text,text,numeric,boolean) from authenticated;

-- Identity-aware Radar claims are intentionally introduced as a separate RPC.
-- The legacy claim loses service access so an old worker fails closed.
create function public.claim_radar_event_with_identity(p_subscription uuid,p_generation bigint,p_market text,p_market_identity_key text,
  p_current_bucket timestamptz,p_baseline_bucket timestamptz,p_event uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare s public.radar_subscriptions%rowtype; c public.market_probability_observations%rowtype; b public.market_probability_observations%rowtype; claimed boolean;
begin
  select * into s from public.radar_subscriptions where id=p_subscription for update;
  if not found or s.paused or s.generation<>p_generation
    or (s.target_kind='market' and (s.target<>p_market or s.market_identity_key<>p_market_identity_key)) then return false; end if;
  select * into c from public.market_probability_observations where market_identity_key=p_market_identity_key and bucket_at=p_current_bucket;
  select * into b from public.market_probability_observations where market_identity_key=p_market_identity_key and bucket_at=p_baseline_bucket;
  if c.market_identity_key is null or b.market_identity_key is null then return false; end if;
  -- Delegate quotas and delivery state only after identity-specific samples are proven.
  claimed := public.claim_radar_event(p_subscription,p_generation,p_market,p_current_bucket,p_baseline_bucket,p_event);
  if claimed then
    update public.radar_events set market_identity_key=p_market_identity_key where id=p_event;
  end if;
  return claimed;
exception when cardinality_violation then return false;
end $$;
alter function public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid) owner to postgres;
revoke all on function public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid) to service_role;
revoke execute on function public.claim_radar_event(uuid,bigint,text,timestamptz,timestamptz,uuid) from service_role;
