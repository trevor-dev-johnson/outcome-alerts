begin transaction read only;
set local timezone = 'UTC';
show server_version;
select name, default_version, installed_version from pg_available_extensions where name = 'pg_cron';
select current_setting('cron.timezone', true) as cron_timezone;

-- Resolve the legacy table independently of repository migrations.
select to_regclass('public.analytics_events') as legacy_table;
select column_name, data_type, is_nullable, column_default
from information_schema.columns where table_schema = 'public' and table_name = 'analytics_events'
order by ordinal_position;
select c.relrowsecurity as rls, c.relforcerowsecurity as force_rls, c.relacl as table_acl
from pg_class c where c.oid = to_regclass('public.analytics_events');
select policyname, permissive, roles, cmd, qual, with_check
from pg_policies where schemaname = 'public' and tablename = 'analytics_events';
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = to_regclass('public.analytics_events') order by conname;
select grantee, privilege_type from information_schema.table_privileges
where table_schema = 'public' and table_name = 'analytics_events' order by grantee, privilege_type;
select grantee, column_name, privilege_type from information_schema.column_privileges
where table_schema = 'public' and table_name = 'analytics_events' order by grantee, column_name, privilege_type;
select role_name, has_table_privilege(role_name, 'public.analytics_events', 'SELECT') as can_select,
  has_table_privilege(role_name, 'public.analytics_events', 'INSERT') as can_insert,
  has_table_privilege(role_name, 'public.analytics_events', 'UPDATE') as can_update,
  has_table_privilege(role_name, 'public.analytics_events', 'DELETE') as can_delete
from unnest(array['anon','authenticated','service_role']) role_name
where to_regclass('public.analytics_events') is not null;
-- Run only if the relation exists:
-- select count(*) as legacy_analytics_rows from public.analytics_events;
-- If the migration registry exists, inspect deployed versions:
-- select version from supabase_migrations.schema_migrations order by version;

-- Insert operator-confirmed owner/test UUIDs into this array before comparing with the historical audit.
with settings as (select array[]::uuid[] as excluded),
accounts as (
  select u.id, u.created_at, u.email_confirmed_at, u.last_sign_in_at, p.telegram_connected_at
  from auth.users u left join public.profiles p on p.id = u.id cross join settings
  where not (u.id = any(settings.excluded))
),
recent as (
  select * from accounts where created_at >= '2026-11-01' and created_at < '2027-01-01'
)
select cardinality((select excluded from settings)) as supplied_exclusion_count,
  (select count(*) from accounts) as accounts,
  (select count(*) from accounts where email_confirmed_at is not null) as confirmed_accounts,
  (select count(*) from accounts where telegram_connected_at is not null) as retained_connection_timestamps,
  (select count(*) from accounts x where exists (select 1 from public.alerts a where a.user_id = x.id)) as accounts_with_saved_alerts,
  (select count(*) from recent) as november_december_created_accounts,
  (select count(*) from recent where last_sign_in_at::date > email_confirmed_at::date) as later_utc_date_sign_in_proxy;
commit;
