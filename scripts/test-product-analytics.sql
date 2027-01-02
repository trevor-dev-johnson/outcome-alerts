-- Run against the disposable database after applying every migration.
\set ON_ERROR_STOP on
begin;
set local timezone = 'UTC';

insert into auth.users(id, email_confirmed_at) values
  ('10000000-0000-4000-8000-000000000001', null),
  ('10000000-0000-4000-8000-000000000002', now() - interval '20 days');

select oddsup_analytics.record_web_event('landing_viewed', '40000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001', null, 'x', null, null, null, null);

do $$
begin
  if exists (select 1 from oddsup_analytics.events) then raise exception 'Collection defaults off'; end if;
  if oddsup_analytics.collection_enabled() then raise exception 'Cookie opt-in must default off'; end if;
  if not (select bool_and(relrowsecurity) from pg_class where relnamespace = 'oddsup_analytics'::regnamespace
    and relkind = 'r') then raise exception 'Missing analytics RLS'; end if;
end $$;

set local role authenticated;
do $$
begin
  begin
    perform count(*) from oddsup_analytics.events;
    raise exception 'Unauthorized analytics read';
  exception when insufficient_privilege then null;
  end;
  begin
    perform oddsup_analytics.record_web_event('auth_completed', gen_random_uuid(), null,
      '10000000-0000-4000-8000-000000000001', null, null, null, null, null);
    raise exception 'Unauthorized analytics write';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$
begin
  if has_schema_privilege('anon', 'oddsup_analytics', 'USAGE')
    or has_schema_privilege('service_role', 'oddsup_analytics', 'USAGE')
    or has_function_privilege('anon',
      'oddsup_analytics.record_web_event(text,uuid,uuid,uuid,text,text,text,text,timestamptz)', 'EXECUTE')
    or has_function_privilege('authenticated', 'oddsup_analytics.collection_enabled()', 'EXECUTE')
    or has_function_privilege('service_role', 'oddsup_analytics.collection_enabled()', 'EXECUTE')
  then raise exception 'Unexpected analytics grant'; end if;
end $$;

update oddsup_analytics.collection set enabled = true;
set local role oddsup_analytics_ingest;
select oddsup_analytics.record_web_event('auth_started', '40000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001', null, null, null, null, null, null);
select oddsup_analytics.record_web_event('landing_viewed', '40000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000001', null, 'x', null, 'launch', null, null);
select oddsup_analytics.record_web_event('landing_viewed', '40000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000001', null, 'x', null, 'launch', null, null);
do $$
begin
  if not oddsup_analytics.collection_enabled() then raise exception 'Analytics login cannot check opt-in status'; end if;
  begin
    perform oddsup_analytics.record_web_event('markets_viewed', gen_random_uuid(),
      '20000000-0000-4000-8000-000000000001', null, 'x', null, 'person@example.com', null, null);
    raise exception 'Unapproved campaign survived';
  exception when check_violation then null;
  end;
  for n in 1..30 loop
    perform oddsup_analytics.record_web_event('share_action_selected', gen_random_uuid(),
      '20000000-0000-4000-8000-000000000002', null, null, null, null, 'copy_link', null);
  end loop;
end $$;
reset role;

update auth.users set email_confirmed_at = clock_timestamp()
where id = '10000000-0000-4000-8000-000000000001';
select email_confirmed_at as confirmation from auth.users where id = '10000000-0000-4000-8000-000000000001'
\gset
set local role oddsup_analytics_ingest;
select oddsup_analytics.record_web_event('auth_completed', gen_random_uuid(),
  '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
  null, null, null, null, :'confirmation');
select oddsup_analytics.record_web_event('auth_completed', gen_random_uuid(),
  '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
  null, null, null, null, :'confirmation');
select oddsup_analytics.record_web_event('auth_completed', gen_random_uuid(),
  '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002',
  null, null, null, null, now() - interval '20 days');
reset role;

insert into public.alerts(id, user_id, market_id, market_name, outcome, operator, threshold, status)
  values ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
    '1', 'Fixture', 'YES', 'above', .50, 'active');
update public.alerts set status = 'triggered', triggered_at = now()
  where id = '30000000-0000-4000-8000-000000000001';
update public.alerts set status = 'active', arm_generation = 0
  where id = '30000000-0000-4000-8000-000000000001';
delete from public.alerts where id = '30000000-0000-4000-8000-000000000001';
insert into public.telegram_connection_tokens (user_id, token_hash, expires_at)
  values ('10000000-0000-4000-8000-000000000001', 'fixture-connection', now() + interval '10 minutes');
do $$
begin
  if not public.consume_telegram_connection_token('fixture-connection', 900, 900, null)
  then raise exception 'Telegram token consumption failed'; end if;
  if not exists (select 1 from public.profiles where telegram_chat_id = 900)
  then raise exception 'Telegram connection failed'; end if;
end $$;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
set local role authenticated;
select public.disconnect_telegram();
reset role;

do $$
begin
  if (select count(*) from oddsup_analytics.events where event = 'landing_viewed') <> 1
    or (select count(*) from oddsup_analytics.events where event = 'share_action_selected') <> 24
    or (select count(*) from oddsup_analytics.events where event = 'auth_completed') <> 3
    or (select count(*) from oddsup_analytics.events where event = 'signup_linked') <> 1
    or not exists (select 1 from oddsup_analytics.events where event = 'signup_linked'
      and user_id = '10000000-0000-4000-8000-000000000001')
    or (select count(*) from oddsup_analytics.events where event = 'alert_created') <> 1
    or (select count(*) from oddsup_analytics.events where event = 'alert_rearmed') <> 1
    or (select count(*) from oddsup_analytics.events where event = 'telegram_connected') <> 1
  then raise exception 'Analytics deduplication, auth transition, or lifecycle assertion failed'; end if;
end $$;

-- Break the analytics insert deliberately. The product mutation must commit
-- within this transaction and retain its normal, independently verified state.
alter table oddsup_analytics.events add constraint fixture_write_failure
  check (event not in ('alert_created', 'alert_rearmed', 'telegram_connected')) not valid;
insert into public.alerts(id, user_id, market_id, market_name, outcome, operator, threshold, status)
  values ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
    '1', 'Fixture', 'YES', 'above', .50, 'active');
update public.alerts set arm_generation = 0 where id = '30000000-0000-4000-8000-000000000002';
insert into public.telegram_connection_tokens (user_id, token_hash, expires_at)
  values ('10000000-0000-4000-8000-000000000001', 'fixture-reconnection', now() + interval '10 minutes');
do $$
begin
  if not public.consume_telegram_connection_token('fixture-reconnection', 901, 901, null)
  then raise exception 'Telegram token consumption failed during analytics fault'; end if;
  if not exists (select 1 from public.profiles where telegram_chat_id = 901)
    or not exists (select 1 from public.alerts where id = '30000000-0000-4000-8000-000000000002' and arm_generation = 2)
    or (select count(*) from realtime.observed_sends where topic = 'oddsup:worker:alerts:v1' and private) <> 6
  then raise exception 'Analytics failure interrupted a product mutation or worker signal'; end if;
end $$;
alter table oddsup_analytics.events drop constraint fixture_write_failure;

insert into oddsup_analytics.events(event, occurred_at, visitor_id, source)
  values ('landing_viewed', now() - interval '2160 hours 1 second', gen_random_uuid(), 'other_referral'),
         ('landing_viewed', now() - interval '2159 hours 59 minutes', gen_random_uuid(), 'telegram');
insert into oddsup_analytics.excluded_accounts values ('10000000-0000-4000-8000-000000000001', 'test');
insert into public.analytics_events(source, event_name, user_id)
  values ('fixture', 'legacy_test', '10000000-0000-4000-8000-000000000001');
update oddsup_analytics.collection set enabled = false;
do $$
begin
  if oddsup_analytics.collection_enabled() then raise exception 'Disablement must block opt-in'; end if;
end $$;
select oddsup_analytics.prune();
delete from auth.users where id = '10000000-0000-4000-8000-000000000001';
do $$
begin
  if exists (select 1 from oddsup_analytics.events where occurred_at < now() - interval '2160 hours')
    or exists (select 1 from oddsup_analytics.events where user_id = '10000000-0000-4000-8000-000000000001')
    or exists (select 1 from oddsup_analytics.excluded_accounts where user_id = '10000000-0000-4000-8000-000000000001')
    or not exists (select 1 from public.analytics_events where event_name = 'legacy_test' and user_id is null)
    or not exists (select 1 from oddsup_analytics.events where event = 'landing_viewed' and source = 'telegram')
    or not exists (select 1 from oddsup_analytics.events where event = 'landing_viewed' and user_id is null)
  then raise exception 'Analytics retention or account deletion assertion failed'; end if;
end $$;
rollback;
