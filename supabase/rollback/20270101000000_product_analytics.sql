-- Destructive rollback. Use the collection switch to stop writes and retain data.
begin;
set local lock_timeout = '3s';
drop trigger product_analytics_alert on public.alerts;
drop trigger product_analytics_rearm on public.alerts;
drop trigger product_analytics_telegram on public.profiles;
drop function oddsup_analytics.record_web_event(text, uuid, uuid, uuid, text, text, text, text, timestamptz);
drop function oddsup_analytics.collection_enabled();
drop function oddsup_analytics.observe_alert();
drop function oddsup_analytics.observe_telegram();
drop function oddsup_analytics.prune();
drop table oddsup_analytics.web_budget;
drop table oddsup_analytics.events;
drop table oddsup_analytics.excluded_accounts;
drop table oddsup_analytics.collection;
drop schema oddsup_analytics;
drop role oddsup_analytics_ingest;
drop role oddsup_analytics_fn_owner;
commit;
