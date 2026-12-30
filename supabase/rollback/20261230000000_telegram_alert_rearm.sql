-- Restore the prior worker and verify its lease before running this reversal.
-- Existing alerts and generations remain intact. Old Telegram buttons become
-- unavailable. Keep the applied ledger intact and use a corrective migration
-- to record a permanent production rollback.
begin;

drop function public.worker_telegram_rearm_ready();
drop function public.rearm_telegram_alert_with_worker_lease(uuid,bigint,bigint,bigint,uuid);
drop function public.complete_telegram_alert_with_worker_lease(uuid,bigint,uuid,bigint,uuid);
drop table public.telegram_alert_rearm_receipts;

commit;
