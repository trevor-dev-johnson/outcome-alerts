create table public.worker_runtime_leases (
  lease_name text primary key check (lease_name = 'alert-worker'),
  holder_id uuid not null,
  acquired_at timestamptz not null,
  heartbeat_at timestamptz not null,
  expires_at timestamptz not null,
  contract_version smallint not null default 1 check (contract_version = 1),
  check (expires_at > heartbeat_at)
);

alter table public.worker_runtime_leases enable row level security;
revoke all on public.worker_runtime_leases from public, anon, authenticated;
grant select on public.worker_runtime_leases to service_role;

create function public.acquire_worker_runtime_lease(p_holder_id uuid, p_ttl_seconds integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare affected_rows integer;
begin
  if p_holder_id is null or p_ttl_seconds < 30 or p_ttl_seconds > 300 then
    raise exception 'Invalid worker lease request' using errcode = '22023';
  end if;
  insert into public.worker_runtime_leases(lease_name,holder_id,acquired_at,heartbeat_at,expires_at)
  values('alert-worker',p_holder_id,clock_timestamp(),clock_timestamp(),clock_timestamp()+make_interval(secs=>p_ttl_seconds))
  on conflict(lease_name) do update set
    holder_id=excluded.holder_id,
    acquired_at=excluded.acquired_at,
    heartbeat_at=excluded.heartbeat_at,
    expires_at=excluded.expires_at
  where public.worker_runtime_leases.expires_at <= clock_timestamp()
     or public.worker_runtime_leases.holder_id = p_holder_id;
  get diagnostics affected_rows = row_count;
  return affected_rows = 1;
end $$;

create function public.renew_worker_runtime_lease(p_holder_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare affected_rows integer;
begin
  update public.worker_runtime_leases
  set heartbeat_at=clock_timestamp(), expires_at=clock_timestamp()+interval '60 seconds'
  where lease_name='alert-worker' and holder_id=p_holder_id and expires_at > clock_timestamp();
  get diagnostics affected_rows = row_count;
  return affected_rows = 1;
end $$;

create function public.release_worker_runtime_lease(p_holder_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.worker_runtime_leases where lease_name='alert-worker' and holder_id=p_holder_id;
$$;

alter function public.acquire_worker_runtime_lease(uuid,integer) owner to postgres;
alter function public.renew_worker_runtime_lease(uuid) owner to postgres;
alter function public.release_worker_runtime_lease(uuid) owner to postgres;
revoke all on function public.acquire_worker_runtime_lease(uuid,integer),
  public.renew_worker_runtime_lease(uuid), public.release_worker_runtime_lease(uuid)
  from public,anon,authenticated;
grant execute on function public.acquire_worker_runtime_lease(uuid,integer),
  public.renew_worker_runtime_lease(uuid), public.release_worker_runtime_lease(uuid)
  to service_role;

create function public.worker_runtime_lease_is_current(p_holder_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare current_lease boolean;
begin
  select true into current_lease from public.worker_runtime_leases
  where lease_name='alert-worker' and holder_id=p_holder_id and expires_at>clock_timestamp()
  for update;
  return coalesce(current_lease,false);
end $$;

create function public.claim_alert_delivery_with_worker_lease(
  p_alert_id uuid,p_arm_generation bigint,p_claim_id uuid,p_current_price numeric,
  p_market_identity_key text,p_holder_id uuid
) returns bigint language plpgsql security definer set search_path='' as $$
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then return null; end if;
  return public.claim_alert_delivery_for_identity(
    p_alert_id,p_arm_generation,p_claim_id,p_current_price,p_market_identity_key
  );
end $$;

create function public.complete_alert_delivery_with_worker_lease(
  p_alert_id uuid,p_arm_generation bigint,p_claim_id uuid,p_holder_id uuid
) returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then return false; end if;
  return public.complete_alert_delivery_for_generation(p_alert_id,p_arm_generation,p_claim_id);
end $$;

create function public.claim_radar_event_with_worker_lease(
  p_subscription uuid,p_generation bigint,p_market text,p_market_identity_key text,
  p_current_bucket timestamptz,p_baseline_bucket timestamptz,p_event uuid,p_holder_id uuid
) returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then return false; end if;
  return public.claim_radar_event_with_identity(
    p_subscription,p_generation,p_market,p_market_identity_key,
    p_current_bucket,p_baseline_bucket,p_event
  );
end $$;

create function public.begin_radar_delivery_with_worker_lease(p_event uuid,p_holder_id uuid)
returns bigint language plpgsql security definer set search_path='' as $$
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then return null; end if;
  return public.begin_radar_delivery(p_event);
end $$;

create function public.finish_radar_delivery_with_worker_lease(
  p_event uuid,p_status text,p_holder_id uuid
) returns void language plpgsql security definer set search_path='' as $$
begin
  if not public.worker_runtime_lease_is_current(p_holder_id) then
    raise exception 'Worker lease is not current' using errcode='55000';
  end if;
  perform public.finish_radar_delivery(p_event,p_status);
end $$;

alter function public.worker_runtime_lease_is_current(uuid) owner to postgres;
alter function public.claim_alert_delivery_with_worker_lease(uuid,bigint,uuid,numeric,text,uuid) owner to postgres;
alter function public.complete_alert_delivery_with_worker_lease(uuid,bigint,uuid,uuid) owner to postgres;
alter function public.claim_radar_event_with_worker_lease(uuid,bigint,text,text,timestamptz,timestamptz,uuid,uuid) owner to postgres;
alter function public.begin_radar_delivery_with_worker_lease(uuid,uuid) owner to postgres;
alter function public.finish_radar_delivery_with_worker_lease(uuid,text,uuid) owner to postgres;

revoke all on function public.worker_runtime_lease_is_current(uuid),
  public.claim_alert_delivery_with_worker_lease(uuid,bigint,uuid,numeric,text,uuid),
  public.complete_alert_delivery_with_worker_lease(uuid,bigint,uuid,uuid),
  public.claim_radar_event_with_worker_lease(uuid,bigint,text,text,timestamptz,timestamptz,uuid,uuid),
  public.begin_radar_delivery_with_worker_lease(uuid,uuid),
  public.finish_radar_delivery_with_worker_lease(uuid,text,uuid)
  from public,anon,authenticated;
grant execute on function public.claim_alert_delivery_with_worker_lease(uuid,bigint,uuid,numeric,text,uuid),
  public.complete_alert_delivery_with_worker_lease(uuid,bigint,uuid,uuid),
  public.claim_radar_event_with_worker_lease(uuid,bigint,text,text,timestamptz,timestamptz,uuid,uuid),
  public.begin_radar_delivery_with_worker_lease(uuid,uuid),
  public.finish_radar_delivery_with_worker_lease(uuid,text,uuid)
  to service_role;

revoke execute on function public.claim_alert_delivery_for_identity(uuid,bigint,uuid,numeric,text),
  public.complete_alert_delivery_for_generation(uuid,bigint,uuid),
  public.claim_radar_event_with_identity(uuid,bigint,text,text,timestamptz,timestamptz,uuid),
  public.begin_radar_delivery(uuid),public.finish_radar_delivery(uuid,text)
  from service_role;
