-- Disposable PostgreSQL 17.6 only. Apply after the existing app and analytics migrations.
\set ON_ERROR_STOP on

-- Reproduce the observed production ACL, including each explicit grant.
grant execute on function public.handle_new_user() to public, anon, authenticated, service_role;

create function pg_temp.handle_new_user_fingerprint() returns jsonb language sql as $$
  select jsonb_build_object(
    'function_id', p.oid, 'owner', p.proowner, 'definition', pg_get_functiondef(p.oid),
    'acl', (select jsonb_agg(to_jsonb(a) order by a.grantor,a.grantee,a.privilege_type)
      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a),
    'trigger', (select jsonb_agg(to_jsonb(t) order by t.oid) from pg_trigger t where t.tgfoid=p.oid),
    'auth_table_owner', (select relowner from pg_class where oid='auth.users'::regclass),
    'database_acl', (select datacl from pg_database where datname=current_database()),
    'schema_acl', (select nspacl from pg_namespace where nspname='public'),
    'other_trigger_acls', (select jsonb_agg(jsonb_build_array(f.oid, f.proacl) order by f.oid)
      from pg_proc f where f.oid in ('public.rls_auto_enable()'::regprocedure,'public.set_updated_at()'::regprocedure)),
    'worker_triggers', (select jsonb_agg(to_jsonb(t) order by t.oid) from pg_trigger t
      where t.tgrelid='public.alerts'::regclass and t.tgname like 'oddsup_alert_worker_%'),
    'delivery_functions', (select jsonb_agg(jsonb_build_array(f.oid, f.proacl, pg_get_functiondef(f.oid)) order by f.oid)
      from pg_proc f join pg_namespace n on n.oid=f.pronamespace where n.nspname='public'
        and f.proname ~ '^(claim_alert_delivery|complete_alert_delivery|complete_telegram_alert|rearm_telegram_alert|signal_alert_worker)'),
    'product_acl_rls', (select jsonb_agg(jsonb_build_array(c.oid,c.relacl,c.relrowsecurity,c.relforcerowsecurity,
      (select jsonb_agg(to_jsonb(pol) order by pol.oid) from pg_policy pol where pol.polrelid=c.oid)) order by c.oid)
      from pg_class c where c.oid in ('public.alerts'::regclass,'public.profiles'::regclass,
        'public.alert_delivery_claims'::regclass,'public.telegram_connection_tokens'::regclass))
  ) from pg_proc p where p.oid='public.handle_new_user()'::regprocedure;
$$;
create temporary table handle_new_user_before as select pg_temp.handle_new_user_fingerprint() as fingerprint;
do $$
begin
  if (select proacl::text from pg_proc where oid='public.handle_new_user()'::regprocedure)
       <> '{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
    or not has_function_privilege('supabase_auth_admin','public.handle_new_user()','EXECUTE')
    or not has_database_privilege('oddsup_analytics_ingest',current_database(),'TEMPORARY')
    or not has_schema_privilege('oddsup_analytics_ingest','public','USAGE')
  then raise exception 'The fixture does not match the observed production permissions'; end if;
end $$;

set session authorization supabase_auth_admin;
insert into auth.users(id, email_confirmed_at)
  values ('90000000-0000-4000-8000-000000000001', now() - interval '2 days');
reset session authorization;

\ir ../supabase/migrations/20270101205444_restrict_handle_new_user_execute.sql

do $$
declare
  before jsonb := (select fingerprint from handle_new_user_before);
  after jsonb := pg_temp.handle_new_user_fingerprint();
begin
  if before - 'acl' is distinct from after - 'acl'
    or after->'acl' is distinct from (
      select jsonb_agg(item order by position) from jsonb_array_elements(before->'acl')
        with ordinality as grants(item, position) where item->>'grantee' <> '0'
    )
    or has_function_privilege('supabase_auth_admin','public.handle_new_user()','EXECUTE')
    or has_function_privilege('oddsup_analytics_ingest','public.handle_new_user()','EXECUTE')
  then raise exception 'The migration changed more than PUBLIC execution'; end if;
end $$;

-- The existing AFTER INSERT trigger must still run as part of the Auth writer's
-- transaction even though that role can no longer execute the function directly.
set session authorization supabase_auth_admin;
insert into auth.users(id) values ('90000000-0000-4000-8000-000000000002');
update auth.users set email_confirmed_at=now(), last_sign_in_at=now()
  where id='90000000-0000-4000-8000-000000000002';
update auth.users set last_sign_in_at=now() where id='90000000-0000-4000-8000-000000000001';
reset session authorization;
do $$
begin
  if (select count(*) from public.profiles
      where id in ('90000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000002')) <> 2
    or (select count(*) from auth.users where last_sign_in_at is not null and email_confirmed_at is not null
      and id in ('90000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000002')) <> 2
  then raise exception 'Profile creation or Auth account updates failed'; end if;
end $$;

\ir ../supabase/rollback/20270101205444_restrict_handle_new_user_execute.sql
do $$
begin
  if pg_temp.handle_new_user_fingerprint() is distinct from (select fingerprint from handle_new_user_before)
    or not has_function_privilege('oddsup_analytics_ingest','public.handle_new_user()','EXECUTE')
  then raise exception 'Rollback did not restore the exact normalized ACL and trigger state'; end if;
end $$;
\ir ../supabase/migrations/20270101205444_restrict_handle_new_user_execute.sql

-- Keep the analytics reporting fixture unpolluted.
delete from auth.users where id in ('90000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000002');
