-- Approved rollout only. Run as postgres on the target Supabase database.
-- The analytics migration must already be applied and collection must still be off.
begin;
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
do $$
begin
  if current_user <> 'postgres' then raise exception 'Schedule retention as postgres'; end if;
  if current_setting('cron.timezone', true) is distinct from 'GMT'
    and current_setting('cron.timezone', true) is distinct from 'UTC' then
    raise exception 'Verify the target cron timezone before scheduling the UTC job';
  end if;
  if not has_function_privilege(current_user, 'oddsup_analytics.prune()', 'EXECUTE') then
    raise exception 'Scheduled role cannot prune product analytics';
  end if;
end;
$$;
select cron.schedule('oddsup-product-analytics-prune', '17 3 * * *',
  'set lock_timeout = ''5s''; set statement_timeout = ''2min''; select oddsup_analytics.prune();');
commit;

select jobid, jobname, database, username, schedule, active
from cron.job where jobname = 'oddsup-product-analytics-prune';

-- After its first scheduled execution, and during weekly operations:
-- select r.start_time, r.end_time, r.status, r.return_message
-- from cron.job_run_details r join cron.job j using (jobid)
-- where j.jobname = 'oddsup-product-analytics-prune'
-- order by r.start_time desc limit 7;
-- select count(*) as overdue_events from oddsup_analytics.events
-- where occurred_at < now() - interval '2184 hours';
--
-- Hard rollback only, before dropping the analytics schema:
-- select cron.unschedule('oddsup-product-analytics-prune');
