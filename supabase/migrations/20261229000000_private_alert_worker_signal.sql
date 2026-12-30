begin;

-- Restrictive policies also protect the reserved topic if broader permissive
-- policies are added later. Existing topics and alert-table RLS are unchanged.
create policy oddsup_worker_signal_client_boundary on realtime.messages
as restrictive for all to anon, authenticated
using (
  topic is distinct from 'oddsup:worker:alerts:v1'
  and (select realtime.topic()) is distinct from 'oddsup:worker:alerts:v1'
)
with check (
  topic is distinct from 'oddsup:worker:alerts:v1'
  and (select realtime.topic()) is distinct from 'oddsup:worker:alerts:v1'
);

create function public.signal_alert_worker()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not exists (select 1 from new_alerts) then return null; end if;
  elsif tg_op = 'DELETE' then
    if not exists (select 1 from old_alerts) then return null; end if;
  elsif not exists (
    select 1 from old_alerts o full join new_alerts n using (id)
    where row(o.id, o.status, o.arm_generation, o.market_identity_key, o.market_id,
              o.market_name, o.yes_coin, o.no_coin, o.outcome, o.operator, o.threshold, o.user_id)
          is distinct from
          row(n.id, n.status, n.arm_generation, n.market_identity_key, n.market_id,
              n.market_name, n.yes_coin, n.no_coin, n.outcome, n.operator, n.threshold, n.user_id)
  ) then return null;
  end if;

  begin
    perform realtime.send('{}'::jsonb, 'changed', 'oddsup:worker:alerts:v1', true);
  exception when others then
    -- The notification is advisory. Preserve the alert transaction and let
    -- the existing polling path recover if Realtime is unavailable.
    raise warning 'oddsup alert change signal unavailable (SQLSTATE %)', sqlstate;
  end;
  return null;
end;
$$;

alter function public.signal_alert_worker() owner to postgres;
revoke all on function public.signal_alert_worker() from public, anon, authenticated, service_role;

create trigger oddsup_alert_worker_insert
after insert on public.alerts
referencing new table as new_alerts
for each statement execute function public.signal_alert_worker();

create trigger oddsup_alert_worker_update
after update on public.alerts
referencing old table as old_alerts new table as new_alerts
for each statement execute function public.signal_alert_worker();

create trigger oddsup_alert_worker_delete
after delete on public.alerts
referencing old table as old_alerts
for each statement execute function public.signal_alert_worker();

commit;
