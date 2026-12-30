-- Restore the polling worker before running this script. Keep the applied
-- migration ledger intact. Record a corrective migration for a permanent reversal.
begin;
drop trigger if exists oddsup_alert_worker_delete on public.alerts;
drop trigger if exists oddsup_alert_worker_update on public.alerts;
drop trigger if exists oddsup_alert_worker_insert on public.alerts;
drop function if exists public.signal_alert_worker();
drop policy if exists oddsup_worker_signal_client_boundary on realtime.messages;
commit;
