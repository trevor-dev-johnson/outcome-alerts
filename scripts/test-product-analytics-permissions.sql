-- Disposable database only. The caller's normal privileges are exercised with SET ROLE.
\set ON_ERROR_STOP on
begin;

do $$
begin
  if (select rolcanlogin from pg_roles where rolname = 'oddsup_analytics_ingest') then
    raise exception 'The migration must leave the login dormant';
  end if;
end;
$$;

set local session authorization oddsup_analytics_ingest;
do $$
declare website_query text;
begin
  if oddsup_analytics.collection_enabled() then raise exception 'Collection unexpectedly enabled'; end if;
  foreach website_query in array array[
    'select * from oddsup_analytics.events',
    'select * from oddsup_analytics.collection',
    'select * from oddsup_analytics.excluded_accounts',
    'select * from oddsup_analytics.web_budget',
    'select * from auth.users',
    'select * from public.analytics_events',
    'select * from public.alerts',
    'select * from public.profiles',
    'delete from oddsup_analytics.events',
    'update oddsup_analytics.collection set enabled = true',
    'select oddsup_analytics.prune()',
    'set role oddsup_analytics_fn_owner',
    'set role service_role'
  ] loop
    begin
      execute website_query;
      raise exception 'Unexpected capability: %', website_query;
    exception when insufficient_privilege then null;
    end;
  end loop;
end;
$$;
reset session authorization;

set local session authorization oddsup_analytics_fn_owner;
do $$
begin
  if has_table_privilege(current_user, (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'auth' and c.relname = 'users'), 'SELECT')
    or has_table_privilege(current_user, 'public.alerts', 'INSERT,UPDATE,DELETE')
    or has_table_privilege(current_user, 'oddsup_analytics.events', 'DELETE')
    or has_table_privilege(current_user, 'oddsup_analytics.collection', 'UPDATE')
    or has_function_privilege(current_user, 'oddsup_analytics.prune()', 'EXECUTE')
    or has_schema_privilege(current_user, 'oddsup_analytics', 'CREATE')
  then raise exception 'Unexpected function owner privilege'; end if;
end;
$$;
reset session authorization;
rollback;
