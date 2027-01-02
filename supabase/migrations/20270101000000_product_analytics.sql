begin;
set local lock_timeout = '3s';

-- Provision a password and enable login only after the effective-privilege audit.
create role oddsup_analytics_ingest nologin noinherit nosuperuser nocreatedb nocreaterole
  noreplication nobypassrls connection limit 4;
create role oddsup_analytics_fn_owner nologin noinherit nosuperuser nocreatedb nocreaterole
  noreplication nobypassrls;
alter role oddsup_analytics_ingest set statement_timeout = '1200ms';
alter role oddsup_analytics_ingest set lock_timeout = '400ms';
alter role oddsup_analytics_ingest set idle_in_transaction_session_timeout = '2s';
-- PostgreSQL 17 requires SET capability to transfer function ownership.
grant oddsup_analytics_fn_owner to current_user with inherit false, set true;

create schema oddsup_analytics;
revoke all on schema oddsup_analytics from public, anon, authenticated, service_role;

create table oddsup_analytics.collection (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into oddsup_analytics.collection default values;

create table oddsup_analytics.excluded_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reason text not null check (reason in ('owner', 'test'))
);

create table oddsup_analytics.events (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default clock_timestamp(),
  event text not null check (event in (
    'landing_viewed', 'markets_viewed', 'movers_viewed', 'market_detail_viewed', 'account_page_viewed',
    'auth_started', 'auth_completed', 'signup_linked', 'alert_creation_started',
    'share_dialog_opened', 'share_action_selected', 'telegram_connected', 'alert_created', 'alert_rearmed'
  )),
  user_id uuid references auth.users(id) on delete cascade,
  visitor_id uuid,
  alert_id uuid,
  source text check (source in ('x', 'telegram', 'direct_or_unattributed', 'other_referral')),
  medium text check (medium in ('social', 'organic', 'referral', 'email')),
  campaign text check (campaign in ('launch', 'market_share', 'movers_share')),
  method text check (method in ('copy_image', 'download_png', 'native_file', 'copy_link', 'x', 'telegram', 'copy_post')),
  check ((source is not null) = (event in (
    'landing_viewed', 'markets_viewed', 'movers_viewed', 'market_detail_viewed', 'account_page_viewed'
  ))),
  check (source is not null or (medium is null and campaign is null)),
  check ((method is not null) = (event = 'share_action_selected')),
  check ((alert_id is not null) = (event in ('alert_created', 'alert_rearmed'))),
  check (user_id is not null or visitor_id is not null),
  check (event not in ('auth_completed', 'signup_linked', 'alert_creation_started',
    'account_page_viewed', 'telegram_connected', 'alert_created', 'alert_rearmed') or user_id is not null),
  check (event in ('telegram_connected', 'alert_created', 'alert_rearmed') or visitor_id is not null)
);
create unique index product_signup_once on oddsup_analytics.events(user_id) where event = 'signup_linked';
create unique index product_alert_once on oddsup_analytics.events(alert_id) where event = 'alert_created';
create index product_events_time on oddsup_analytics.events(occurred_at);
create index product_events_user_time on oddsup_analytics.events(user_id, occurred_at) where user_id is not null;
create index product_events_browser_time on oddsup_analytics.events(visitor_id, occurred_at) where visitor_id is not null;

create table oddsup_analytics.web_budget (
  minute timestamptz primary key,
  used integer not null check (used between 1 and 600)
);

alter table oddsup_analytics.collection enable row level security;
alter table oddsup_analytics.excluded_accounts enable row level security;
alter table oddsup_analytics.events enable row level security;
alter table oddsup_analytics.web_budget enable row level security;
revoke all on all tables in schema oddsup_analytics from public, anon, authenticated, service_role;

grant usage on schema oddsup_analytics to oddsup_analytics_ingest, oddsup_analytics_fn_owner;
grant select (enabled) on oddsup_analytics.collection to oddsup_analytics_fn_owner;
grant select (id, event, visitor_id, occurred_at) on oddsup_analytics.events to oddsup_analytics_fn_owner;
grant insert (id, occurred_at, event, user_id, visitor_id, source, medium, campaign, method)
  on oddsup_analytics.events to oddsup_analytics_fn_owner;
grant select (minute, used), insert (minute, used), update (used)
  on oddsup_analytics.web_budget to oddsup_analytics_fn_owner;

create policy analytics_function_read_switch on oddsup_analytics.collection
  for select to oddsup_analytics_fn_owner using (true);
create policy analytics_function_read_events on oddsup_analytics.events
  for select to oddsup_analytics_fn_owner using (true);
create policy analytics_function_insert_events on oddsup_analytics.events
  for insert to oddsup_analytics_fn_owner with check (
    event not in ('telegram_connected', 'alert_created', 'alert_rearmed')
  );
create policy analytics_function_read_budget on oddsup_analytics.web_budget
  for select to oddsup_analytics_fn_owner using (true);
create policy analytics_function_insert_budget on oddsup_analytics.web_budget
  for insert to oddsup_analytics_fn_owner with check (true);
create policy analytics_function_update_budget on oddsup_analytics.web_budget
  for update to oddsup_analytics_fn_owner using (true) with check (true);

create function oddsup_analytics.collection_enabled()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from oddsup_analytics.collection where enabled);
$$;
revoke all on function oddsup_analytics.collection_enabled() from public, anon, authenticated, service_role;
grant execute on function oddsup_analytics.collection_enabled() to oddsup_analytics_ingest;

create function oddsup_analytics.record_web_event(
  p_event text, p_id uuid, p_visitor uuid, p_user uuid, p_source text,
  p_medium text, p_campaign text, p_method text, p_confirmed_at timestamptz
) returns void language plpgsql security definer set search_path = '' as $$
declare
  measured_at timestamptz := clock_timestamp();
begin
  if p_event is null or p_event not in (
    'landing_viewed', 'markets_viewed', 'movers_viewed', 'market_detail_viewed', 'account_page_viewed',
    'auth_started', 'auth_completed', 'alert_creation_started', 'share_dialog_opened', 'share_action_selected'
  ) or p_id is null or p_visitor is null then return; end if;
  if not exists (select 1 from oddsup_analytics.collection where enabled) then return; end if;
  if p_user is null and p_event in ('auth_completed', 'account_page_viewed', 'alert_creation_started') then return; end if;
  if p_confirmed_at is not null and p_event <> 'auth_completed' then return; end if;
  if exists (select 1 from oddsup_analytics.events where id = p_id) then return; end if;

  -- Protect storage even if scripted requests continually discard their cookies.
  if (select count(*) from oddsup_analytics.events
       where visitor_id = p_visitor and occurred_at >= measured_at - interval '1 minute') >= 24 then return; end if;
  insert into oddsup_analytics.web_budget as budget (minute, used)
    values (date_trunc('minute', measured_at), 1)
    on conflict (minute) do update set used = budget.used + 1 where budget.used < 600;
  if not found then return; end if;
  -- Recheck after acquiring the shared minute counter lock.
  if (select count(*) from oddsup_analytics.events
       where visitor_id = p_visitor and occurred_at >= measured_at - interval '1 minute') >= 24 then return; end if;

  insert into oddsup_analytics.events(id, event, occurred_at, visitor_id, user_id, source, medium, campaign, method)
    values (p_id, p_event, measured_at, p_visitor, p_user, p_source, p_medium, p_campaign, p_method)
    on conflict (id) do nothing;

  if p_event = 'auth_completed' then
    -- The server obtains confirmation from the verified Supabase Auth exchange.
    -- The function owner does not have access to auth.users.
    if p_confirmed_at between measured_at - interval '5 minutes' and measured_at
      and exists (
        select 1 from oddsup_analytics.events
        where visitor_id = p_visitor and event = 'auth_started'
          and occurred_at between p_confirmed_at - interval '1 hour' and p_confirmed_at
      ) then
      insert into oddsup_analytics.events(event, occurred_at, visitor_id, user_id)
        values ('signup_linked', p_confirmed_at, p_visitor, p_user) on conflict do nothing;
    end if;
  end if;
end;
$$;

revoke all on function oddsup_analytics.record_web_event(text, uuid, uuid, uuid, text, text, text, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function oddsup_analytics.record_web_event(text, uuid, uuid, uuid, text, text, text, text, timestamptz)
  to oddsup_analytics_ingest;

grant create on schema oddsup_analytics to oddsup_analytics_fn_owner;
alter function oddsup_analytics.collection_enabled() owner to oddsup_analytics_fn_owner;
alter function oddsup_analytics.record_web_event(text, uuid, uuid, uuid, text, text, text, text, timestamptz)
  owner to oddsup_analytics_fn_owner;
revoke create on schema oddsup_analytics from oddsup_analytics_fn_owner;
grant oddsup_analytics_fn_owner to current_user with inherit false, set false;

-- Keep only facts that are otherwise lost when an alert is deleted, re-armed
-- again, or a Telegram binding is cleared. All writes roll back with their source.
create function oddsup_analytics.observe_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  lock table oddsup_analytics.collection in access share mode nowait;
  if not exists (select 1 from oddsup_analytics.collection where enabled) then return new; end if;
  lock table oddsup_analytics.events in row exclusive mode nowait;
  if tg_op = 'INSERT' then
    insert into oddsup_analytics.events(event, user_id, alert_id)
      values ('alert_created', new.user_id, new.id) on conflict do nothing;
  elsif new.status = 'active' and new.arm_generation > old.arm_generation then
    insert into oddsup_analytics.events(event, user_id, alert_id)
      values ('alert_rearmed', new.user_id, new.id);
  end if;
  return new;
exception when others then
  raise warning 'oddsup_analytics_lifecycle_write_failed';
  return new;
end;
$$;

create function oddsup_analytics.observe_telegram() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  lock table oddsup_analytics.collection in access share mode nowait;
  if not exists (select 1 from oddsup_analytics.collection where enabled) then return new; end if;
  lock table oddsup_analytics.events in row exclusive mode nowait;
  insert into oddsup_analytics.events(event, occurred_at, user_id)
    values ('telegram_connected', new.telegram_connected_at, new.id);
  return new;
exception when others then
  raise warning 'oddsup_analytics_lifecycle_write_failed';
  return new;
end;
$$;

revoke all on function oddsup_analytics.observe_alert(), oddsup_analytics.observe_telegram()
  from public, anon, authenticated, service_role;
create trigger product_analytics_alert after insert on public.alerts
  for each row execute function oddsup_analytics.observe_alert();
create trigger product_analytics_rearm after update on public.alerts
  for each row when (new.status = 'active' and new.arm_generation > old.arm_generation)
  execute function oddsup_analytics.observe_alert();
create trigger product_analytics_telegram after update of telegram_connected_at on public.profiles
  for each row when (new.telegram_connected_at is not null
    and new.telegram_connected_at is distinct from old.telegram_connected_at
    and new.telegram_chat_id is not null)
  execute function oddsup_analytics.observe_telegram();

create function oddsup_analytics.prune() returns void
language sql set search_path = '' as $$
  delete from oddsup_analytics.events where occurred_at < now() - interval '2160 hours';
  delete from oddsup_analytics.web_budget where minute < now() - interval '24 hours';
$$;
revoke all on function oddsup_analytics.prune() from public, anon, authenticated, service_role;

commit;
