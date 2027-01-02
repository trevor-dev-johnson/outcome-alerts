-- Disposable database only. Reconstructs the production contract from the
-- verified column names, access boundary and foreign key. Types/defaults not
-- supplied by the audit are representative fixtures.
\set ON_ERROR_STOP on
create table public.analytics_events (
  source text,
  id uuid primary key default gen_random_uuid(),
  event_name text not null,
  user_id uuid references auth.users(id) on delete set null,
  market_id text,
  outcome text,
  created_at timestamptz not null default now()
);
alter table public.analytics_events enable row level security;
revoke all on public.analytics_events from public, anon, authenticated;
grant all on public.analytics_events to postgres, service_role;

create function pg_temp.legacy_analytics_fingerprint() returns jsonb language sql as $$
  select jsonb_build_object(
    'oid', c.oid, 'owner', c.relowner, 'acl', c.relacl, 'rls', c.relrowsecurity, 'force_rls', c.relforcerowsecurity,
    'columns', (select jsonb_agg(to_jsonb(i) order by ordinal_position) from information_schema.columns i
      where i.table_schema = 'public' and i.table_name = 'analytics_events'),
    'constraints', (select jsonb_agg(pg_get_constraintdef(k.oid) order by k.conname)
      from pg_constraint k where k.conrelid = c.oid),
    'policies', (select jsonb_agg(to_jsonb(p) order by p.policyname)
      from pg_policies p where p.schemaname = 'public' and p.tablename = 'analytics_events')
  ) from pg_class c where c.oid = 'public.analytics_events'::regclass;
$$;
create temporary table legacy_analytics_before as select pg_temp.legacy_analytics_fingerprint() as fingerprint;
\ir ../supabase/migrations/20270101000000_product_analytics.sql

do $$
begin
  if pg_temp.legacy_analytics_fingerprint() is distinct from (select fingerprint from legacy_analytics_before)
    or exists (select 1 from public.analytics_events)
    or has_table_privilege('anon', 'public.analytics_events', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'public.analytics_events', 'SELECT,INSERT,UPDATE,DELETE')
    or not has_table_privilege('service_role', 'public.analytics_events', 'SELECT')
  then raise exception 'Legacy table or permissions changed after apply'; end if;
end $$;

\ir ../supabase/rollback/20270101000000_product_analytics.sql
do $$
begin
  if pg_temp.legacy_analytics_fingerprint() is distinct from (select fingerprint from legacy_analytics_before)
    or exists (select 1 from public.analytics_events)
    or to_regnamespace('oddsup_analytics') is not null
    or exists (select 1 from pg_roles where rolname in ('oddsup_analytics_ingest', 'oddsup_analytics_fn_owner'))
    or (select count(*) from pg_trigger where tgrelid = 'public.alerts'::regclass
      and tgname in ('oddsup_alert_worker_insert', 'oddsup_alert_worker_update', 'oddsup_alert_worker_delete')) <> 3
  then raise exception 'Rollback changed legacy analytics or worker triggers'; end if;
end $$;
\ir ../supabase/migrations/20270101000000_product_analytics.sql
