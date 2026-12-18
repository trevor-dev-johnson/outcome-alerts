-- Consolidated adversarial QA remediation. Worker ownership is enforced at
-- every database mutation boundary and the public catalog remains complete
-- when the upstream subscription budget cannot cover every market.

alter table public.worker_runtime_leases
  drop constraint if exists worker_runtime_leases_contract_version_check;
alter table public.worker_runtime_leases alter column contract_version set default 2;
update public.worker_runtime_leases set contract_version = 2;
alter table public.worker_runtime_leases
  add constraint worker_runtime_leases_contract_version_check check (contract_version = 2);

alter table public.market_current_snapshot_markets
  alter column yes_probability drop not null,
  alter column no_probability drop not null;
alter table public.market_current_snapshot_markets
  drop constraint if exists market_current_snapshot_markets_quality_status_check;
alter table public.market_current_snapshot_markets
  add constraint market_current_snapshot_markets_quality_status_check
    check (quality_status in ('qualified', 'unverified', 'unavailable'));

create function public.checkpoint_alert_baseline_with_worker_lease(
  p_alert_id uuid, p_arm_generation bigint, p_market_identity_key text,
  p_current_price numeric, p_holder_id uuid
) returns boolean language plpgsql security definer set search_path='' as $$
declare affected integer;
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then return false; end if;
  update public.alerts set last_observed_price=p_current_price
  where id=p_alert_id and status='active' and arm_generation=p_arm_generation
    and market_identity_key=p_market_identity_key;
  get diagnostics affected = row_count;
  return affected=1;
end $$;

create function public.insert_history_with_worker_lease(p_holder_id uuid,p_rows jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare affected integer;
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then
    raise exception 'Worker lease is not current' using errcode='55000';
  end if;
  if p_rows is null or jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows)>900 then
    raise exception 'Invalid history batch' using errcode='22023';
  end if;
  insert into public.market_probability_observations(
    market_id,market_identity_key,bucket_at,observed_at,ingested_at,continuity_started_at,
    yes_probability,quality_status,provenance,yes_best_bid,yes_best_ask,
    no_best_bid,no_best_ask,max_spread
  ) select r.market_id,r.market_identity_key,r.bucket_at,r.observed_at,r.ingested_at,r.continuity_started_at,
      r.yes_probability,r.quality_status,r.provenance,r.yes_best_bid,r.yes_best_ask,
      r.no_best_bid,r.no_best_ask,r.max_spread
    from jsonb_to_recordset(p_rows) r(
      market_id text,market_identity_key text,bucket_at timestamptz,observed_at timestamptz,
      ingested_at timestamptz,continuity_started_at timestamptz,yes_probability numeric,
      quality_status text,provenance text,yes_best_bid numeric,yes_best_ask numeric,
      no_best_bid numeric,no_best_ask numeric,max_spread numeric
    )
  on conflict(market_identity_key,bucket_at) do nothing;
  get diagnostics affected = row_count;
  return affected;
end $$;

create function public.publish_worker_market_snapshot_with_worker_lease(
  p_holder_id uuid,p_observed_at timestamptz,p_markets jsonb
) returns integer language plpgsql security definer set search_path='' as $$
declare v_batch_id uuid;v_count integer;
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then
    raise exception 'Worker lease is not current' using errcode='55000';
  end if;
  if p_observed_at is null or not isfinite(p_observed_at)
    or p_observed_at>clock_timestamp()+interval '2 seconds'
    or p_observed_at<clock_timestamp()-interval '2 minutes'
    or p_markets is null or jsonb_typeof(p_markets)<>'array' then
    raise exception 'Invalid worker snapshot' using errcode='22023';
  end if;
  v_count:=jsonb_array_length(p_markets);
  if v_count<1 or v_count>900 then raise exception 'Invalid worker snapshot size' using errcode='22023';end if;
  if exists(
    select 1 from jsonb_to_recordset(p_markets) m(
      market_id text,market_identity_key text,market_name text,yes_coin text,no_coin text,
      category text,venue text,protocol_native boolean,closes_at timestamptz,
      yes_probability numeric,no_probability numeric,price_observed_at timestamptz,
      continuity_started_at timestamptz,quality_status text,provenance text,
      yes_best_bid numeric,yes_best_ask numeric,no_best_bid numeric,no_best_ask numeric,max_spread numeric
    ) where m.market_id is null or length(m.market_id) not between 1 and 120
      or m.market_identity_key !~ ('^hip4:'||m.market_id||':[0-9a-f]{64}$')
      or m.market_name is null or length(m.market_name) not between 1 and 500
      or m.yes_coin is null or m.no_coin is null or m.yes_coin=m.no_coin
      or m.quality_status not in ('qualified','unavailable')
      or (m.quality_status='unavailable' and (
        m.provenance<>'legacy-unverified' or m.yes_probability is not null or m.no_probability is not null
        or m.price_observed_at is not null or m.continuity_started_at is not null
        or m.yes_best_bid is not null or m.yes_best_ask is not null
        or m.no_best_bid is not null or m.no_best_ask is not null or m.max_spread is not null
      ))
      or (m.quality_status='qualified' and (
        m.yes_probability is null or m.yes_probability not between 0 and 1
        or m.no_probability is null or m.no_probability not between 0 and 1
        or abs(m.yes_probability+m.no_probability-1)>0.000001
        or m.price_observed_at is null or not isfinite(m.price_observed_at)
        or m.price_observed_at>p_observed_at or p_observed_at-m.price_observed_at>interval '15 seconds'
        or m.continuity_started_at is null or not isfinite(m.continuity_started_at)
        or m.continuity_started_at>m.price_observed_at
        or m.provenance not in ('hyperliquid-bbo-yes','hyperliquid-bbo-no','hyperliquid-bbo-dual')
        or m.max_spread is null or m.max_spread not between 0 and .10
        or (m.provenance='hyperliquid-bbo-yes' and (
          m.yes_best_bid is null or m.yes_best_ask is null or m.yes_best_bid>m.yes_best_ask
          or abs(m.yes_probability-(m.yes_best_bid+m.yes_best_ask)/2)>0.000001))
        or (m.provenance='hyperliquid-bbo-no' and (
          m.no_best_bid is null or m.no_best_ask is null or m.no_best_bid>m.no_best_ask
          or abs(m.no_probability-(m.no_best_bid+m.no_best_ask)/2)>0.000001))
        or (m.provenance='hyperliquid-bbo-dual' and (
          m.yes_best_bid is null or m.yes_best_ask is null or m.no_best_bid is null or m.no_best_ask is null
          or m.yes_best_bid>m.yes_best_ask or m.no_best_bid>m.no_best_ask
          or abs((m.yes_best_bid+m.yes_best_ask)/2-(1-(m.no_best_bid+m.no_best_ask)/2))>.05
          or abs(m.yes_probability-(((m.yes_best_bid+m.yes_best_ask)/2+(1-(m.no_best_bid+m.no_best_ask)/2))/2))>.000001))
      ))
  ) then raise exception 'Worker snapshot contains an invalid market' using errcode='22023';end if;
  if (select count(distinct market_id) from jsonb_to_recordset(p_markets) m(market_id text))<>v_count
    or (select count(distinct market_identity_key) from jsonb_to_recordset(p_markets) m(market_identity_key text))<>v_count
    or (select count(distinct coin) from jsonb_to_recordset(p_markets) m(yes_coin text,no_coin text)
        cross join lateral(values(m.yes_coin),(m.no_coin)) c(coin))<>v_count*2 then
    raise exception 'Worker snapshot identities must be unique' using errcode='22023';
  end if;
  insert into public.market_current_snapshot_batches(observed_at,market_count)
    values(p_observed_at,v_count) on conflict(observed_at) do update
    set market_count=excluded.market_count,published_at=clock_timestamp() returning batch_id into v_batch_id;
  delete from public.market_current_snapshot_markets where batch_id=v_batch_id;
  insert into public.market_current_snapshot_markets(
    batch_id,market_id,market_identity_key,market_name,yes_coin,no_coin,category,venue,
    protocol_native,closes_at,yes_probability,no_probability,price_observed_at,
    continuity_started_at,quality_status,provenance,yes_best_bid,yes_best_ask,
    no_best_bid,no_best_ask,max_spread
  ) select v_batch_id,m.market_id,m.market_identity_key,m.market_name,m.yes_coin,m.no_coin,m.category,m.venue,
      coalesce(m.protocol_native,false),m.closes_at,m.yes_probability,m.no_probability,m.price_observed_at,
      m.continuity_started_at,m.quality_status,m.provenance,m.yes_best_bid,m.yes_best_ask,
      m.no_best_bid,m.no_best_ask,m.max_spread
    from jsonb_to_recordset(p_markets) m(
      market_id text,market_identity_key text,market_name text,yes_coin text,no_coin text,
      category text,venue text,protocol_native boolean,closes_at timestamptz,
      yes_probability numeric,no_probability numeric,price_observed_at timestamptz,
      continuity_started_at timestamptz,quality_status text,provenance text,
      yes_best_bid numeric,yes_best_ask numeric,no_best_bid numeric,no_best_ask numeric,max_spread numeric
    );
  delete from public.market_current_snapshot_batches
    where batch_id<>v_batch_id and observed_at<p_observed_at-interval '20 minutes';
  return v_count;
end $$;

create function public.prune_history_with_worker_lease(p_holder_id uuid,p_cutoff timestamptz)
returns integer language plpgsql security definer set search_path='' as $$
declare affected integer;
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then raise exception 'Worker lease is not current' using errcode='55000';end if;
  if p_cutoff is null or not isfinite(p_cutoff) then raise exception 'Invalid history cutoff' using errcode='22023';end if;
  delete from public.market_probability_observations where quality_status='qualified' and observed_at<p_cutoff;
  get diagnostics affected=row_count;return affected;
end $$;

create function public.prune_radar_events_with_worker_lease(p_before timestamptz,p_holder_id uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare affected integer;
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then raise exception 'Worker lease is not current' using errcode='55000';end if;
  if p_before is null or not isfinite(p_before) then raise exception 'Invalid Radar cutoff' using errcode='22023';end if;
  delete from public.radar_events where created_at<p_before;
  get diagnostics affected=row_count;return affected;
end $$;

create function public.consume_telegram_connection_token_with_worker_lease(
  p_token_hash text,p_telegram_user_id bigint,p_telegram_chat_id bigint,
  p_telegram_username text,p_holder_id uuid
) returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then return false;end if;
  return public.consume_telegram_connection_token(
    p_token_hash,p_telegram_user_id,p_telegram_chat_id,p_telegram_username
  );
end $$;

create function public.read_worker_market_snapshot(p_max_age_seconds integer)
returns table(
  snapshot_observed_at timestamptz,snapshot_market_count integer,
  market_id text,market_identity_key text,market_name text,yes_coin text,no_coin text,
  category text,venue text,protocol_native boolean,closes_at timestamptz,
  price_available boolean,yes_probability numeric,no_probability numeric,
  price_observed_at timestamptz,continuity_started_at timestamptz,provenance text,
  yes_best_bid numeric,yes_best_ask numeric,no_best_bid numeric,no_best_ask numeric,max_spread numeric
) language plpgsql stable security definer set search_path='' as $$
begin
  if p_max_age_seconds is null or p_max_age_seconds not between 1 and 60 then
    raise exception 'Invalid maximum age' using errcode='22023';end if;
  return query with latest as(
    select b.batch_id,b.observed_at,b.market_count from public.market_current_snapshot_batches b
    where b.observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp
      and (select count(*) from public.market_current_snapshot_markets m where m.batch_id=b.batch_id)=b.market_count
    order by b.observed_at desc limit 1
  ) select l.observed_at,l.market_count,m.market_id,m.market_identity_key,m.market_name,m.yes_coin,m.no_coin,
      m.category,m.venue,m.protocol_native,m.closes_at,
      (m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp),
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.yes_probability end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.no_probability end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.price_observed_at end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.continuity_started_at end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.provenance else 'legacy-unverified' end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.yes_best_bid end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.yes_best_ask end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.no_best_bid end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.no_best_ask end,
      case when m.quality_status='qualified' and m.price_observed_at between current_timestamp-make_interval(secs=>p_max_age_seconds) and current_timestamp then m.max_spread end
    from latest l join public.market_current_snapshot_markets m on m.batch_id=l.batch_id
    where m.market_identity_key is not null and (m.closes_at is null or m.closes_at>l.observed_at)
    order by m.market_id;
end $$;

alter function public.checkpoint_alert_baseline_with_worker_lease(uuid,bigint,text,numeric,uuid) owner to postgres;
alter function public.insert_history_with_worker_lease(uuid,jsonb) owner to postgres;
alter function public.publish_worker_market_snapshot_with_worker_lease(uuid,timestamptz,jsonb) owner to postgres;
alter function public.prune_history_with_worker_lease(uuid,timestamptz) owner to postgres;
alter function public.prune_radar_events_with_worker_lease(timestamptz,uuid) owner to postgres;
alter function public.consume_telegram_connection_token_with_worker_lease(text,bigint,bigint,text,uuid) owner to postgres;
alter function public.read_worker_market_snapshot(integer) owner to postgres;

revoke all on function public.checkpoint_alert_baseline_with_worker_lease(uuid,bigint,text,numeric,uuid),
  public.insert_history_with_worker_lease(uuid,jsonb),
  public.publish_worker_market_snapshot_with_worker_lease(uuid,timestamptz,jsonb),
  public.prune_history_with_worker_lease(uuid,timestamptz),
  public.prune_radar_events_with_worker_lease(timestamptz,uuid),
  public.consume_telegram_connection_token_with_worker_lease(text,bigint,bigint,text,uuid),
  public.read_worker_market_snapshot(integer) from public,anon,authenticated;
grant execute on function public.checkpoint_alert_baseline_with_worker_lease(uuid,bigint,text,numeric,uuid),
  public.insert_history_with_worker_lease(uuid,jsonb),
  public.publish_worker_market_snapshot_with_worker_lease(uuid,timestamptz,jsonb),
  public.prune_history_with_worker_lease(uuid,timestamptz),
  public.prune_radar_events_with_worker_lease(timestamptz,uuid),
  public.consume_telegram_connection_token_with_worker_lease(text,bigint,bigint,text,uuid)
  to service_role;
grant execute on function public.read_worker_market_snapshot(integer) to anon,authenticated,service_role;

-- Remove every superseded worker mutation route, including overloads missed by
-- the Phase 2F migration and pre-lease history/Telegram publication functions.
revoke execute on function public.claim_alert_delivery(uuid,uuid,numeric),
  public.complete_alert_delivery(uuid,uuid),
  public.claim_alert_delivery_for_generation(uuid,bigint,uuid,numeric),
  public.complete_alert_delivery_for_generation(uuid,bigint,uuid),
  public.claim_alert_delivery_for_identity(uuid,bigint,uuid,numeric,text),
  public.claim_radar_event(uuid,bigint,text,timestamptz,timestamptz,uuid),
  public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid),
  public.begin_radar_delivery(uuid),public.finish_radar_delivery(uuid,text),
  public.publish_market_current_snapshot(timestamptz,jsonb),
  public.publish_market_current_snapshot_with_identity(timestamptz,jsonb),
  public.publish_history_integrity_market_snapshot(timestamptz,jsonb),
  public.consume_telegram_connection_token(text,bigint,bigint,text)
  from service_role;

revoke insert,update,delete,truncate on public.alerts,public.alert_delivery_claims,
  public.market_probability_observations,public.market_current_snapshot_batches,
  public.market_current_snapshot_markets,public.radar_accounts,
  public.radar_subscriptions,public.radar_events,public.telegram_connection_tokens
  from service_role;
revoke update on public.profiles from service_role;

-- Lease rows are private to the owner and the existing lease RPCs.
-- Table revocations alone do not remove separately granted column privileges.
revoke all privileges on table public.worker_runtime_leases
  from public,anon,authenticated,service_role;
do $$
declare lease_columns text;
begin
  select pg_catalog.string_agg(pg_catalog.quote_ident(attname), ', ' order by attnum)
    into lease_columns from pg_catalog.pg_attribute
    where attrelid='public.worker_runtime_leases'::pg_catalog.regclass
      and attnum>0 and not attisdropped;
  if lease_columns is null then
    raise exception 'Worker lease columns are missing';
  end if;
  execute pg_catalog.format(
    'revoke all privileges (%s) on table public.worker_runtime_leases from public,anon,authenticated,service_role',
    lease_columns
  );
end $$;

create function public.worker_database_contract_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare required_ok boolean;reader_ok boolean;legacy_ok boolean;writes_ok boolean;
begin
  select bool_and(p.oid is not null and pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')) into required_ok
  from (values
    ('public.acquire_worker_runtime_lease(uuid,integer)'),('public.renew_worker_runtime_lease(uuid)'),
    ('public.release_worker_runtime_lease(uuid)'),
    ('public.claim_alert_delivery_with_worker_lease(uuid,bigint,uuid,numeric,text,uuid)'),
    ('public.complete_alert_delivery_with_worker_lease(uuid,bigint,uuid,uuid)'),
    ('public.checkpoint_alert_baseline_with_worker_lease(uuid,bigint,text,numeric,uuid)'),
    ('public.claim_radar_event_with_worker_lease(uuid,bigint,text,text,timestamptz,timestamptz,uuid,uuid)'),
    ('public.begin_radar_delivery_with_worker_lease(uuid,uuid)'),
    ('public.finish_radar_delivery_with_worker_lease(uuid,text,uuid)'),
    ('public.insert_history_with_worker_lease(uuid,jsonb)'),
    ('public.publish_worker_market_snapshot_with_worker_lease(uuid,timestamptz,jsonb)'),
    ('public.prune_history_with_worker_lease(uuid,timestamptz)'),
    ('public.prune_radar_events_with_worker_lease(timestamptz,uuid)'),
    ('public.consume_telegram_connection_token_with_worker_lease(text,bigint,bigint,text,uuid)')
  ) wanted(signature) left join lateral(select pg_catalog.to_regprocedure(wanted.signature)::oid oid)p on true;
  select p.oid is not null
      and pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE')
      and pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
      and pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')
    into reader_ok
    from (select pg_catalog.to_regprocedure('public.read_worker_market_snapshot(integer)')::oid oid) p;
  select bool_and(p.oid is null or not pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')) into legacy_ok
  from (values
    ('public.claim_alert_delivery(uuid,uuid,numeric)'),('public.complete_alert_delivery(uuid,uuid)'),
    ('public.claim_alert_delivery_for_generation(uuid,bigint,uuid,numeric)'),
    ('public.complete_alert_delivery_for_generation(uuid,bigint,uuid)'),
    ('public.claim_alert_delivery_for_identity(uuid,bigint,uuid,numeric,text)'),
    ('public.claim_radar_event(uuid,bigint,text,timestamptz,timestamptz,uuid)'),
    ('public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid)'),
    ('public.begin_radar_delivery(uuid)'),('public.finish_radar_delivery(uuid,text)'),
    ('public.publish_market_current_snapshot(timestamptz,jsonb)'),
    ('public.publish_market_current_snapshot_with_identity(timestamptz,jsonb)'),
    ('public.publish_history_integrity_market_snapshot(timestamptz,jsonb)'),
    ('public.consume_telegram_connection_token(text,bigint,bigint,text)')
  ) legacy(signature) left join lateral(select pg_catalog.to_regprocedure(legacy.signature)::oid oid)p on true;
  select bool_and(not pg_catalog.has_table_privilege('service_role',table_name,privilege)) into writes_ok
  from (values
    ('public.alerts'),('public.alert_delivery_claims'),('public.market_probability_observations'),
    ('public.market_current_snapshot_batches'),('public.market_current_snapshot_markets'),
    ('public.radar_accounts'),('public.radar_subscriptions'),('public.radar_events'),
    ('public.telegram_connection_tokens'),('public.worker_runtime_leases')
  ) tables(table_name) cross join (values('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) privileges(privilege);
  writes_ok := coalesce(writes_ok,false)
    and not pg_catalog.has_table_privilege('service_role','public.profiles','UPDATE')
    and not exists (
      select 1
      from (values('anon'),('authenticated'),('service_role')) roles(role_name)
      cross join (values('SELECT'),('INSERT'),('UPDATE'),('DELETE'),
        ('TRUNCATE'),('REFERENCES'),('TRIGGER')) privileges(privilege)
      where pg_catalog.has_table_privilege(role_name,'public.worker_runtime_leases',privilege)
    )
    and not exists (
      select 1
      from (values('anon'),('authenticated'),('service_role')) roles(role_name)
      cross join (values('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) privileges(privilege)
      where pg_catalog.has_any_column_privilege(role_name,'public.worker_runtime_leases',privilege)
    );
  -- MAINTAIN was introduced in PostgreSQL 17.
  if pg_catalog.current_setting('server_version_num')::integer >= 170000 then
    writes_ok := writes_ok and not exists (
      select 1
      from (values('anon'),('authenticated'),('service_role')) roles(role_name)
      where pg_catalog.has_table_privilege(role_name,'public.worker_runtime_leases','MAINTAIN')
    );
  end if;
  return pg_catalog.jsonb_build_object(
    'contractVersion',2,'requiredPrivileges',coalesce(required_ok,false) and coalesce(reader_ok,false),
    'legacyRevocations',coalesce(legacy_ok,false),'directWritesRevoked',coalesce(writes_ok,false),
    'compatible',coalesce(required_ok,false) and coalesce(reader_ok,false)
      and coalesce(legacy_ok,false) and coalesce(writes_ok,false)
  );
end $$;
alter function public.worker_database_contract_status() owner to postgres;
revoke all on function public.worker_database_contract_status() from public,anon,authenticated;
grant execute on function public.worker_database_contract_status() to service_role;
