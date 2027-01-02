-- Edit this one row. Use UTC, an exclusive end, and a complete Monday-to-Monday week.
-- covered_from: first fully measured UTC day inside the retained, uninterrupted collection period.
-- covered_until: exclusive last verified boundary. Use NULL for either bound if coverage is unknown.
-- as_of: exclusive observation cutoff, including data after the cohort week when available.
-- confirmed_closures: operator-verified [{"identity_key":"...","closed_at":"...Z"}], or NULL if unavailable.
begin transaction read only;
set local timezone = 'UTC';
with
settings as (
  select date '2026-12-21' as week_start, date '2026-12-28' as week_end,
         now() as as_of, null::timestamptz as covered_from, null::timestamptz as covered_until,
         null::jsonb as confirmed_closures
),
events as (
  select e.* from oddsup_analytics.events e cross join settings s
  where e.occurred_at < least(s.as_of, s.covered_until)
    and e.occurred_at >= greatest(s.covered_from, now() - interval '90 days')
    and s.covered_from is not null and s.covered_until is not null
    and not exists (select 1 from oddsup_analytics.excluded_accounts x where x.user_id = e.user_id)
),
excluded_browsers as (
  select distinct e.visitor_id from oddsup_analytics.events e
  join oddsup_analytics.excluded_accounts x on x.user_id = e.user_id
  where e.visitor_id is not null
),
views as (
  select e.* from events e
  where e.event in ('landing_viewed', 'markets_viewed', 'movers_viewed', 'market_detail_viewed')
    and not exists (select 1 from excluded_browsers x where x.visitor_id = e.visitor_id)
),
periods as (
  select 'day' as grain, d::date as starts, d::date + 1 as ends
  from settings s cross join lateral generate_series(s.week_start::timestamp,
    (s.week_end - 1)::timestamp, interval '1 day') d
  union all select 'week', week_start, week_end from settings
),
period_counts as (
  select p.*, case when p.starts >= greatest(s.covered_from, now() - interval '90 days')
    and p.ends <= least(s.covered_until, s.as_of)
    and s.covered_from is not null and s.covered_until is not null
    then (select count(distinct v.visitor_id) from views v where v.occurred_at >= p.starts and v.occurred_at < p.ends)
  end as visitors
  from periods p cross join settings s
),
week_coverage as (
  select visitors is not null as measured from period_counts where grain = 'week'
),
activation_coverage as (
  select measured and s.as_of <= s.covered_until as complete from week_coverage cross join settings s
),
week_first_view as (
  select distinct on (v.visitor_id) v.* from views v cross join settings s
  where v.occurred_at >= s.week_start and v.occurred_at < s.week_end
  order by v.visitor_id, v.occurred_at, v.id
),
visitor_conversion as (
  select count(*) as eligible_browsers,
    count(*) filter (where exists (
      select 1 from events e where e.event = 'signup_linked' and e.visitor_id = v.visitor_id
      and e.occurred_at >= v.occurred_at and e.occurred_at < v.occurred_at + interval '7 days'
    )) as linked_signup_browsers
  from week_first_view v cross join settings s
  where v.user_id is null and v.occurred_at + interval '7 days' <= least(s.as_of, s.covered_until)
    and not exists (select 1 from events e where e.visitor_id = v.visitor_id and e.user_id is not null
      and e.occurred_at < v.occurred_at)
),
accounts as (
  select u.id, u.created_at as registered_at,
    case when u.email_confirmed_at < s.as_of then u.email_confirmed_at end as signup_at
  from auth.users u cross join settings s
  where u.created_at < s.as_of
    and not exists (select 1 from oddsup_analytics.excluded_accounts x where x.user_id = u.id)
),
users as (select id, signup_at from accounts where signup_at is not null),
account_counts as (
  select count(*) as registered_as_of, count(a.signup_at) as confirmed_as_of,
    count(*) filter (where a.registered_at >= s.week_start and a.registered_at < s.week_end) as registered_in_week,
    count(a.signup_at) filter (where a.registered_at >= s.week_start and a.registered_at < s.week_end)
      as week_registrations_confirmed_as_of,
    count(*) filter (where a.signup_at >= s.week_start and a.signup_at < s.week_end) as confirmed_in_week
  from accounts a cross join settings s
),
cohort as (
  select u.* from users u cross join settings s where u.signup_at >= s.week_start and u.signup_at < s.week_end
),
alert_facts as (
  select e.alert_id, e.user_id, e.occurred_at from events e where e.event = 'alert_created'
  union all
  select a.id, a.user_id, a.created_at from public.alerts a join users u on u.id = a.user_id cross join settings s
  where a.created_at < s.as_of and not exists (
    select 1 from events e where e.event = 'alert_created' and e.alert_id = a.id
  )
),
telegram_facts as (
  select e.user_id, e.occurred_at from events e where e.event = 'telegram_connected'
  union all
  select p.id, p.telegram_connected_at from public.profiles p join users u on u.id = p.id
  cross join settings s where p.telegram_connected_at < s.as_of
),
activation as (
  select c.*, a.first_alert, t.first_telegram
  from cohort c
  left join lateral (select min(occurred_at) as first_alert from alert_facts
    where user_id = c.id and occurred_at >= c.signup_at) a on true
  left join lateral (select min(occurred_at) as first_telegram from telegram_facts
    where user_id = c.id and occurred_at >= c.signup_at) t on true
),
activation_totals as (
  select count(*) as signups, count(first_telegram) as connected, count(first_alert) as alerted,
    count(*) filter (where first_alert >= first_telegram) as connected_then_alerted,
    count(*) filter (where first_alert - signup_at <= interval '5 minutes') as alerted_in_five_minutes,
    percentile_cont(0.5) within group (order by extract(epoch from first_alert - signup_at))
      filter (where first_alert is not null) as median_seconds
  from activation
),
five_minute_totals as (
  select count(*) as eligible,
    count(*) filter (where first_alert - signup_at <= interval '5 minutes') as alerted
  from activation cross join settings s
  where signup_at + interval '5 minutes' <= least(s.as_of, s.covered_until)
),
activity as (
  select distinct e.user_id, e.occurred_at::date as active_day
  from events e join users u on u.id = e.user_id
  where e.event in ('markets_viewed', 'movers_viewed', 'market_detail_viewed', 'account_page_viewed',
    'auth_completed', 'alert_creation_started', 'share_dialog_opened', 'share_action_selected',
    'alert_created', 'alert_rearmed', 'telegram_connected')
    and e.occurred_at >= u.signup_at
),
retention as (
  select offsets.days, count(c.id) as eligible, count(a.user_id) as returned
  from (values (1), (7)) offsets(days) cross join settings s
  left join cohort c on c.signup_at >= greatest(s.covered_from, now() - interval '90 days')
    and s.covered_from is not null and s.covered_until is not null
    and c.signup_at::date + offsets.days + 1 <= least(s.as_of, s.covered_until)
  left join activity a on a.user_id = c.id and a.active_day = c.signup_at::date + offsets.days
  group by offsets.days
),
weekly_alerts as (
  select a.user_id, count(*) as created,
    count(*) filter (where exists (
      select 1 from alert_facts previous where previous.user_id = a.user_id
        and (previous.occurred_at, previous.alert_id) < (a.occurred_at, a.alert_id)
    )) as additional
  from alert_facts a cross join settings s
  where a.occurred_at >= s.week_start and a.occurred_at < s.week_end group by a.user_id
),
excluded_filtered_events as (
  select e.* from events e
  where e.user_id is not null or not exists (select 1 from excluded_browsers x where x.visitor_id = e.visitor_id)
),
shares as (
  select e.event, e.method, count(*) as selections
  from excluded_filtered_events e cross join settings s
  where e.occurred_at >= s.week_start and e.occurred_at < s.week_end
    and e.event in ('share_dialog_opened', 'share_action_selected') group by e.event, e.method
),
delivery as (
  select count(*) as surviving_claims,
         count(*) filter (where d.completed_at < s.as_of) as completed
  from public.alert_delivery_claims d join public.alerts a on a.id = d.alert_id
  join users u on u.id = a.user_id cross join settings s
  where d.claimed_at >= s.week_start and d.claimed_at < least(s.week_end, s.as_of)
),
closed as (
  select count(distinct a.user_id) as users_with_alerts
  from settings s cross join lateral jsonb_to_recordset(s.confirmed_closures)
    as c(identity_key text, closed_at timestamptz)
  join public.alerts a on a.market_identity_key = c.identity_key and a.created_at <= c.closed_at
  join users u on u.id = a.user_id
  where c.closed_at < s.as_of
),
report as (
  select 0 as metric, 'account_denominators' as name, to_jsonb(account_counts) as result from account_counts
  union all select 1, grain || '_visitors', jsonb_build_object(
    'start', starts, 'end_exclusive', ends, 'distinct_browser_ids', visitors) as result from period_counts
  union all select 2, 'traffic_sources', case when measured then coalesce((
    select jsonb_agg(to_jsonb(g) order by g.source, g.medium, g.campaign) from (
      select source, medium, campaign, count(*) as browsers from week_first_view group by source, medium, campaign
    ) g), '[]'::jsonb) end from week_coverage
  union all select 3, 'visitor_to_signup', case when measured and s.week_end + 7 <= least(s.as_of, s.covered_until)
    then to_jsonb(v) || jsonb_build_object('rate', linked_signup_browsers::numeric / nullif(eligible_browsers, 0)) end
    from visitor_conversion v cross join week_coverage cross join settings s
  union all select 4, 'signup_to_telegram', jsonb_build_object('signups', signups,
    'observed_connected', case when complete then connected else nullif(connected, 0) end,
    'rate', case when complete then connected::numeric / nullif(signups, 0) end, 'complete_capture', complete)
    from activation_totals cross join activation_coverage
  union all select 5, 'signup_to_first_alert', jsonb_build_object('signups', signups,
    'observed_alerted', case when complete then alerted else nullif(alerted, 0) end,
    'rate', case when complete then alerted::numeric / nullif(signups, 0) end, 'complete_capture', complete)
    from activation_totals cross join activation_coverage
  union all select 6, 'telegram_to_first_alert', jsonb_build_object(
    'observed_connected', case when complete then connected else nullif(connected, 0) end,
    'observed_connected_then_alerted', case when complete then connected_then_alerted else nullif(connected_then_alerted, 0) end,
    'rate', case when complete then connected_then_alerted::numeric / nullif(connected, 0) end, 'complete_capture', complete)
    from activation_totals cross join activation_coverage
  union all select 7, 'time_to_first_alert', jsonb_build_object('observed_alerted', alerted,
    'median_seconds', median_seconds, 'full_week_capture', measured) from activation_totals cross join week_coverage
  union all select 8, 'first_alert_within_five_minutes', case when measured then jsonb_build_object(
    'eligible_signups', eligible, 'observed_within_five_minutes', alerted,
    'rate', alerted::numeric / nullif(eligible, 0)) end
    from five_minute_totals cross join week_coverage
  union all select 9, 'd' || days || '_retention', jsonb_build_object('eligible_signups', eligible,
    'observed_returned', case when eligible > 0 then returned end,
    'rate', returned::numeric / nullif(eligible, 0)) from retention
  union all select 10, 'weekly_active_users', case when measured then (
    select jsonb_build_object('authenticated_users', count(distinct user_id),
      'returning_authenticated_users', count(distinct user_id) filter (where active_day > signup_at::date))
    from activity join users on users.id = activity.user_id cross join settings s
    where active_day >= s.week_start and active_day < s.week_end) end from week_coverage
  union all select 11, 'repeat_alert_creation', jsonb_build_object(
    'observed_creators', case when measured then creators else nullif(creators, 0) end,
    'observed_repeat_creators', case when measured then repeat_creators else nullif(repeat_creators, 0) end,
    'observed_alerts', case when measured then coalesce(alerts, 0) else alerts end,
    'observed_additional_alerts', case when measured then coalesce(additional, 0) else nullif(additional, 0) end,
    'full_week_capture', measured) from week_coverage cross join (
      select count(*) as creators, count(*) filter (where additional > 0) as repeat_creators,
        sum(created) as alerts, sum(additional) as additional from weekly_alerts
    ) totals
  union all select 12, 'share_interactions', case when measured then coalesce((
    select jsonb_agg(to_jsonb(shares) order by event, method) from shares), '[]'::jsonb) end from week_coverage
  union all select 13, 'alert_delivery_success', to_jsonb(d) || jsonb_build_object(
    'not_recorded_complete', surviving_claims - completed,
    'completion_rate', completed::numeric / nullif(surviving_claims, 0)) from delivery d
  union all select 14, 'users_with_alerts_on_confirmed_closed_markets', case when confirmed_closures is not null
    then jsonb_build_object('users_with_alerts', users_with_alerts,
      'verified_identities_supplied', jsonb_array_length(confirmed_closures)) end from closed cross join settings
)
select metric, name, result from report order by metric, name, result->>'start';
commit;
