-- Run with psql -v ON_ERROR_STOP=1 against disposable Supabase only.
begin;
do $$
declare
  owner_id uuid := '01000000-0000-4000-8000-000000000001';
  alert_id uuid := '02000000-0000-4000-8000-000000000001';
  legacy_id uuid := '02000000-0000-4000-8000-000000000002';
  claim uuid := '03000000-0000-4000-8000-000000000001';
  next_claim uuid := '03000000-0000-4000-8000-000000000002';
  old_claim uuid := '03000000-0000-4000-8000-000000000003';
  holder uuid := '04000000-0000-4000-8000-000000000001';
  replacement uuid := '04000000-0000-4000-8000-000000000002';
  identity_key text := 'hip4:100:' || repeat('a',64);
  original_binding timestamptz := now() - interval '1 hour';
  book jsonb;
begin
  if not public.worker_telegram_rearm_ready()
    or has_table_privilege('service_role','public.alerts','UPDATE')
    or has_any_column_privilege('service_role','public.alerts','UPDATE')
    or has_table_privilege('service_role','public.alert_delivery_claims','UPDATE')
    or has_table_privilege('service_role','public.telegram_alert_rearm_receipts','SELECT')
    or has_table_privilege('service_role','public.telegram_alert_rearm_receipts','INSERT')
    or has_function_privilege('authenticated','public.rearm_telegram_alert_with_worker_lease(uuid,bigint,bigint,bigint,uuid)','EXECUTE')
  then raise exception 'Worker access contract regressed'; end if;

  insert into auth.users(id,email) values (owner_id,'telegram-rearm-lab@example.invalid');
  update public.profiles set telegram_user_id=901, telegram_chat_id=901, telegram_connected_at=original_binding
    where id=owner_id;
  insert into public.alerts (id,user_id,market_id,market_name,outcome,operator,threshold,market_identity_key,yes_coin,no_coin)
    values (alert_id,owner_id,'100','Re-arm fixture','NO','below',0.5,identity_key,'#1000','#1001'),
      (legacy_id,owner_id,'100','Existing alert','YES','above',0.5,identity_key,'#1000','#1001');
  if not public.acquire_worker_runtime_lease(holder,60) then raise exception 'Lease acquisition failed'; end if;
  book := jsonb_build_array(jsonb_build_object(
    'market_id','100','market_identity_key',identity_key,'market_name','Re-arm fixture',
    'yes_coin','#1000','no_coin','#1001','protocol_native',false,'closes_at',clock_timestamp()+interval '1 day',
    'quality_status','qualified','provenance','hyperliquid-bbo-dual',
    'price_observed_at',clock_timestamp(),'continuity_started_at',clock_timestamp()-interval '5 minutes',
    'yes_probability',0.6,'no_probability',0.4,'yes_best_bid',0.59,'yes_best_ask',0.61,
    'no_best_bid',0.39,'no_best_ask',0.41,'max_spread',0.02
  ));
  perform public.publish_worker_market_snapshot_with_worker_lease(holder,clock_timestamp(),book);
  if public.claim_alert_delivery_with_worker_lease(alert_id,1,claim,0.4,identity_key,holder) is distinct from 901::bigint
    then raise exception 'Initial claim not granted'; end if;
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,holder) <> 'unavailable'
    then raise exception 'Unresolved claim was re-armed'; end if;
  if not public.complete_telegram_alert_with_worker_lease(alert_id,1,claim,10,holder)
    or not public.complete_telegram_alert_with_worker_lease(alert_id,1,claim,11,holder)
    then raise exception 'Completion or idempotent retry failed'; end if;

  if public.rearm_telegram_alert_with_worker_lease(claim,11,901,901,holder) <> 'unavailable'
    or public.rearm_telegram_alert_with_worker_lease(claim,10,901,902,holder) <> 'unavailable'
    or public.rearm_telegram_alert_with_worker_lease(claim,10,902,902,holder) <> 'unavailable'
    or public.rearm_telegram_alert_with_worker_lease(old_claim,10,901,901,holder) <> 'unavailable'
    or public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,replacement) <> 'unavailable'
    then raise exception 'Unauthorized callback was accepted'; end if;

  update public.profiles set telegram_connected_at=clock_timestamp() where id=owner_id;
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,holder) <> 'unavailable'
    then raise exception 'Reconnected profile accepted the original message'; end if;
  update public.profiles set telegram_connected_at=original_binding where id=owner_id;

  update public.telegram_alert_rearm_receipts set delivered_at=delivered_at-interval '25 hours' where claim_id=claim;
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,holder) <> 'unavailable'
    then raise exception 'Expired callback accepted'; end if;
  update public.telegram_alert_rearm_receipts set delivered_at=delivered_at+interval '25 hours' where claim_id=claim;

  update public.alert_delivery_claims set completed_at=null where claim_id=claim;
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,holder) <> 'unavailable'
    or not exists(select 1 from public.alert_delivery_claims where claim_id=claim and completed_at is null)
    then raise exception 'Unresolved delivery claim was modified'; end if;
  update public.alert_delivery_claims d set completed_at=r.delivered_at
    from public.telegram_alert_rearm_receipts r where d.claim_id=claim and r.claim_id=claim;

  update public.market_current_snapshot_markets set closes_at=clock_timestamp()-interval '1 second';
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,holder) <> 'unavailable'
    then raise exception 'Closed market callback accepted'; end if;
  update public.market_current_snapshot_markets set closes_at=clock_timestamp()+interval '1 day',
    market_identity_key='hip4:100:' || repeat('b',64);
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,holder) <> 'unavailable'
    then raise exception 'Replaced market callback accepted'; end if;
  perform public.publish_worker_market_snapshot_with_worker_lease(holder,clock_timestamp(),book);

  update public.worker_runtime_leases set heartbeat_at=now()-interval '2 minutes',expires_at=clock_timestamp()-interval '1 second';
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,holder) <> 'unavailable'
    or not public.acquire_worker_runtime_lease(replacement,60)
    then raise exception 'Expired-worker fencing failed'; end if;
  if public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,replacement) <> 'rearmed'
    or public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,replacement) <> 'already_rearmed'
    then raise exception 'Replacement worker could not apply or acknowledge the arm'; end if;
  if not exists(select 1 from public.alerts a where a.id=alert_id and a.status='active'
      and a.arm_generation=2 and a.last_observed_price is null and a.triggered_at is null
      and a.market_identity_key=identity_key and a.outcome='NO' and a.operator='below' and a.threshold=0.5)
    or exists (select 1 from public.alert_delivery_claims where claim_id=claim)
    then raise exception 'Re-arm changed alert configuration or retained completed claim'; end if;

  if public.claim_alert_delivery_with_worker_lease(alert_id,2,next_claim,0.4,identity_key,replacement) is distinct from 901::bigint
    or not public.complete_telegram_alert_with_worker_lease(alert_id,2,next_claim,12,replacement)
    or public.rearm_telegram_alert_with_worker_lease(claim,10,901,901,replacement) <> 'unavailable'
    then raise exception 'Previous-generation callback accepted after new delivery'; end if;
  update public.alerts set status='disabled' where id=alert_id;
  if public.rearm_telegram_alert_with_worker_lease(next_claim,12,901,901,replacement) <> 'unavailable'
    then raise exception 'Disabled alert was re-armed'; end if;
  delete from public.alerts where id=alert_id;
  if public.rearm_telegram_alert_with_worker_lease(next_claim,12,901,901,replacement) <> 'unavailable'
    or exists(select 1 from public.telegram_alert_rearm_receipts where claim_id=next_claim)
    then raise exception 'Deleted alert retained an actionable receipt'; end if;

  if public.claim_alert_delivery_with_worker_lease(legacy_id,1,old_claim,0.6,identity_key,replacement) is distinct from 901::bigint
    or not public.complete_alert_delivery_with_worker_lease(legacy_id,1,old_claim,replacement)
    or public.rearm_telegram_alert_with_worker_lease(old_claim,13,901,901,replacement) <> 'unavailable'
    then raise exception 'Prior worker or legacy alert compatibility regressed'; end if;
end $$;
rollback;
