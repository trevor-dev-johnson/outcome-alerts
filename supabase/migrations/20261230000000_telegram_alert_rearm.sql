begin;

-- Keep one receipt per alert. It survives worker restarts and cascades on
-- alert deletion. A later completed delivery replaces it.
create table public.telegram_alert_rearm_receipts (
  alert_id uuid primary key references public.alerts(id) on delete cascade,
  claim_id uuid not null unique,
  arm_generation bigint not null check (arm_generation > 0),
  chat_id bigint not null check (chat_id > 0),
  message_id bigint not null check (message_id > 0),
  connected_at timestamptz not null,
  delivered_at timestamptz not null,
  rearmed_at timestamptz
);
alter table public.telegram_alert_rearm_receipts enable row level security;
revoke all on public.telegram_alert_rearm_receipts from public, anon, authenticated, service_role;

create function public.complete_telegram_alert_with_worker_lease(
  p_alert_id uuid, p_arm_generation bigint, p_claim_id uuid, p_message_id bigint, p_holder_id uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_message_id is null or p_message_id <= 0 then return false; end if;
  if not public.complete_alert_delivery_with_worker_lease(
    p_alert_id, p_arm_generation, p_claim_id, p_holder_id
  ) then return false; end if;

  -- The existing completion locks the lease, then the alert and claim. The
  -- profile must still match the private destination at the time of the claim.
  insert into public.telegram_alert_rearm_receipts as receipt
    (alert_id, claim_id, arm_generation, chat_id, message_id, connected_at, delivered_at)
  select a.id, d.claim_id, a.arm_generation, d.telegram_chat_id, p_message_id,
    p.telegram_connected_at, d.completed_at
  from public.alerts a
  join public.alert_delivery_claims d on d.alert_id = a.id
  join public.profiles p on p.id = a.user_id
  where a.id = p_alert_id and a.status = 'triggered' and a.arm_generation = p_arm_generation
    and d.claim_id = p_claim_id and d.arm_generation = a.arm_generation and d.completed_at is not null
    and d.telegram_chat_id > 0 and p.telegram_chat_id = d.telegram_chat_id
    and p.telegram_user_id = d.telegram_chat_id and p.telegram_connected_at <= d.claimed_at
  on conflict (alert_id) do update set
    claim_id = excluded.claim_id, arm_generation = excluded.arm_generation,
    chat_id = excluded.chat_id, message_id = excluded.message_id,
    connected_at = excluded.connected_at, delivered_at = excluded.delivered_at, rearmed_at = null
  where receipt.arm_generation < excluded.arm_generation;
  return true;
end $$;

create function public.rearm_telegram_alert_with_worker_lease(
  p_claim_id uuid, p_message_id bigint, p_chat_id bigint, p_sender_id bigint, p_holder_id uuid
) returns text language plpgsql security definer set search_path = '' as $$
declare
  target_id uuid;
  a public.alerts%rowtype;
  r public.telegram_alert_rearm_receipts%rowtype;
  now_at timestamptz;
begin
  if p_chat_id is null or p_chat_id <= 0 or p_sender_id is distinct from p_chat_id
    or p_message_id is null or p_message_id <= 0 or
    not public.worker_runtime_lease_is_current(p_holder_id) then return 'unavailable'; end if;

  select receipt.alert_id into target_id from public.telegram_alert_rearm_receipts receipt
    where receipt.claim_id = p_claim_id and receipt.chat_id = p_chat_id and receipt.message_id = p_message_id;
  if not found then return 'unavailable'; end if;

  select * into a from public.alerts where id = target_id for update;
  if not found then return 'unavailable'; end if;
  select * into r from public.telegram_alert_rearm_receipts
    where alert_id = target_id and claim_id = p_claim_id
      and chat_id = p_chat_id and message_id = p_message_id for update;
  if not found then return 'unavailable'; end if;

  perform 1 from public.profiles p
    where p.id = a.user_id and p.telegram_chat_id = p_chat_id and p.telegram_user_id = p_sender_id
      and p.telegram_connected_at = r.connected_at for update;
  if not found then return 'unavailable'; end if;
  now_at := clock_timestamp();
  if r.delivered_at not between now_at - interval '24 hours' and now_at
    or not public.worker_runtime_lease_is_current(p_holder_id) then return 'unavailable'; end if;

  -- Check the newest durable catalog, never an older matching snapshot.
  -- History and quote data stay read-only here.
  perform 1 from (
    select batch_id, observed_at from public.market_current_snapshot_batches
    order by observed_at desc limit 1
  ) b join public.market_current_snapshot_markets m using (batch_id)
  where b.observed_at between now_at - interval '60 seconds' and now_at
    and m.market_id = a.market_id and m.market_identity_key = a.market_identity_key
    and m.yes_coin = a.yes_coin and m.no_coin = a.no_coin and m.closes_at > clock_timestamp()
    and m.quality_status = 'qualified'
    and m.price_observed_at between now_at - interval '60 seconds' and now_at;
  if not found or not public.worker_runtime_lease_is_current(p_holder_id) then return 'unavailable'; end if;

  -- A repeated tap on the same message may repair an interrupted Telegram
  -- edit. It has no database side effects and cannot replay an older arm.
  if r.rearmed_at is not null then
    if a.status = 'active' and a.arm_generation = r.arm_generation + 1 then return 'already_rearmed'; end if;
    return 'unavailable';
  end if;
  if a.status <> 'triggered' or a.arm_generation <> r.arm_generation or a.market_identity_key is null then
    return 'unavailable';
  end if;
  perform 1 from public.alert_delivery_claims d
    where d.alert_id = a.id and d.claim_id = r.claim_id and d.arm_generation = a.arm_generation
      and d.telegram_chat_id = r.chat_id and d.completed_at = r.delivered_at for update;
  if not found then return 'unavailable'; end if;

  -- Reuse existing generation, baseline reset, claim cleanup and private
  -- Realtime triggers. The alert row stays locked throughout.
  -- The cleanup trigger is declared UPDATE OF arm_generation, so explicitly
  -- include that column in the update even though the BEFORE trigger owns it.
  update public.alerts set status = 'active', arm_generation = a.arm_generation + 1 where id = a.id;
  update public.telegram_alert_rearm_receipts set rearmed_at = clock_timestamp() where alert_id = a.id;
  return 'rearmed';
end $$;

create function public.worker_telegram_rearm_ready()
returns boolean language sql stable security definer set search_path = '' as $$
  select bool_and(
    pg_catalog.has_function_privilege('service_role', signature, 'EXECUTE')
    and not pg_catalog.has_function_privilege('anon', signature, 'EXECUTE')
    and not pg_catalog.has_function_privilege('authenticated', signature, 'EXECUTE')
  ) from (values
    ('public.complete_telegram_alert_with_worker_lease(uuid,bigint,uuid,bigint,uuid)'),
    ('public.rearm_telegram_alert_with_worker_lease(uuid,bigint,bigint,bigint,uuid)')
  ) as functions(signature);
$$;

alter function public.complete_telegram_alert_with_worker_lease(uuid,bigint,uuid,bigint,uuid) owner to postgres;
alter function public.rearm_telegram_alert_with_worker_lease(uuid,bigint,bigint,bigint,uuid) owner to postgres;
alter function public.worker_telegram_rearm_ready() owner to postgres;
revoke all on function public.complete_telegram_alert_with_worker_lease(uuid,bigint,uuid,bigint,uuid),
  public.rearm_telegram_alert_with_worker_lease(uuid,bigint,bigint,bigint,uuid),
  public.worker_telegram_rearm_ready() from public, anon, authenticated;
grant execute on function public.complete_telegram_alert_with_worker_lease(uuid,bigint,uuid,bigint,uuid),
  public.rearm_telegram_alert_with_worker_lease(uuid,bigint,bigint,bigint,uuid),
  public.worker_telegram_rearm_ready() to service_role;

commit;
