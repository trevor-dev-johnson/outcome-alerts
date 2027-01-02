-- Use only in a disposable database. Fixtures occupy the week two Mondays ago.
begin;
set local timezone = 'UTC';
create temporary table fixture_clock as select date_trunc('week', now()) - interval '14 days' as start_at;
insert into auth.users(id, created_at, email_confirmed_at)
select format('10000000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid,
  start_at + gap - interval '1 minute', start_at + gap
from fixture_clock cross join (values
  (1, interval '1 hour'), (2, interval '1 day 1 hour'), (3, interval '6 days 1 hour'),
  (4, interval '2 hours'), (5, interval '3 hours')
) u(n, gap);
insert into auth.users(id, created_at, email_confirmed_at)
select '10000000-0000-4000-8000-000000000006', start_at + interval '3 days', null from fixture_clock;
insert into oddsup_analytics.excluded_accounts(user_id, reason) values
  ('10000000-0000-4000-8000-000000000004', 'owner'),
  ('10000000-0000-4000-8000-000000000005', 'test');

insert into oddsup_analytics.events(event, occurred_at, visitor_id, source)
select 'landing_viewed', start_at + gap,
  format('20000000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid, source
from fixture_clock cross join (values
  (1, interval '30 minutes', 'x'), (2, interval '1 day', 'telegram'),
  (3, interval '6 days', 'other_referral'), (4, interval '1 hour', 'x'),
  (5, interval '1 hour', 'x'), (6, interval '5 days', 'direct_or_unattributed')
) v(n, gap, source);

insert into oddsup_analytics.events(event, occurred_at, user_id, visitor_id)
select event, start_at + gap,
  format('10000000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid,
  format('20000000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid
from fixture_clock cross join (values
  ('signup_linked', 1, interval '1 hour'), ('signup_linked', 2, interval '1 day 1 hour'),
  ('signup_linked', 4, interval '2 hours'), ('signup_linked', 5, interval '3 hours'),
  ('auth_completed', 2, interval '2 days 1 hour'), ('auth_completed', 4, interval '1 day 3 hours'),
  ('auth_completed', 5, interval '1 day 4 hours')
) a(event, n, gap);

insert into oddsup_analytics.events(event, occurred_at, user_id, visitor_id, method)
select 'share_action_selected', start_at + interval '4 days',
  '10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001', 'x' from fixture_clock;
insert into oddsup_analytics.events(event, occurred_at, visitor_id)
select 'share_dialog_opened', start_at + interval '5 days',
  '20000000-0000-4000-8000-000000000006' from fixture_clock;

-- User 1's original alert was deleted and the Telegram profile was disconnected.
insert into oddsup_analytics.events(event, occurred_at, user_id, alert_id)
select 'alert_created', start_at + gap,
  '10000000-0000-4000-8000-000000000001', alert_id::uuid
from fixture_clock cross join (values
  (interval '1 hour 4 minutes', '30000000-0000-4000-8000-000000000001'),
  (interval '1 day 1 hour', '30000000-0000-4000-8000-000000000004')
) a(gap, alert_id);
insert into oddsup_analytics.events(event, occurred_at, user_id)
select 'telegram_connected', start_at + gap, '10000000-0000-4000-8000-000000000001'
from fixture_clock cross join (values (interval '2 hours'), (interval '7 days 1 hour')) t(gap);
update public.profiles set telegram_connected_at = start_at + interval '1 day 1 hour 1 minute'
from fixture_clock where id = '10000000-0000-4000-8000-000000000002';

insert into public.alerts(id, user_id, market_id, market_name, outcome, operator, threshold, created_at,
  market_identity_key, yes_coin, no_coin)
select id::uuid, user_id::uuid, '42', 'Fixture closed market', 'YES', 'above', .6, start_at + gap,
  'hip4:42:' || repeat('a', 64), '#421', '#420'
from fixture_clock cross join (values
  ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', interval '1 day 1 hour 8 minutes'),
  ('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000002', interval '1 day 2 hours')
) a(id, user_id, gap);
insert into public.alert_delivery_claims (alert_id, claim_id, telegram_chat_id, crossing_price, claimed_at, completed_at, arm_generation)
select id, gen_random_uuid(), 901, .6, start_at + interval '3 days',
  case when id = '30000000-0000-4000-8000-000000000002' then start_at + interval '3 days 1 minute' end, 1
from public.alerts cross join fixture_clock;
commit;
