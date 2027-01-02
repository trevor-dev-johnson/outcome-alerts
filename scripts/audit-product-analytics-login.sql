-- Run as the operator after the migration and before enabling the login.
-- This returns a single JSON value. Do not provision when ready is false.
begin transaction read only;
with settings as (
  select 'oddsup_analytics_ingest'::name as login_name, 'oddsup_analytics_fn_owner'::name as owner_name
), roles as (
  select l.*, o.oid as function_owner, o.rolcanlogin as owner_login, o.rolsuper as owner_super,
    o.rolbypassrls as owner_bypass_rls
  from settings s join pg_roles l on l.rolname = s.login_name
  join pg_roles o on o.rolname = s.owner_name
), unexpected_membership as (
  select member.rolname as member, inherited.rolname as reachable
  from roles r cross join pg_roles member cross join pg_roles inherited
  where member.oid in (r.oid, r.function_owner) and inherited.oid <> member.oid
    and pg_has_role(member.oid, inherited.oid, 'MEMBER')
), namespace_rights as (
  select n.nspname
  from roles r cross join pg_namespace n where has_schema_privilege(r.oid, n.oid, 'CREATE')
), relation_rights as (
  select format('%I.%I', n.nspname, c.relname) as relation
  from roles r cross join pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname not in ('pg_catalog', 'information_schema') and has_schema_privilege(r.oid, n.oid, 'USAGE')
    and case
      when c.relkind in ('r','p','v','m','f') then has_table_privilege(r.oid, c.oid,
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        or has_any_column_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
      when c.relkind = 'S' then has_sequence_privilege(r.oid, c.oid, 'USAGE,SELECT,UPDATE')
      else false end
), callable as (
  select n.nspname, p.oid, p.oid::regprocedure::text as routine, p.prorettype, p.prosecdef,
    p.proowner = r.function_owner as approved_owner
  from roles r cross join pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where (n.nspname not in ('pg_catalog', 'information_schema') or p.oid >= 16384)
    and has_schema_privilege(r.oid, n.oid, 'USAGE') and has_function_privilege(r.oid, p.oid, 'EXECUTE')
), approved as (
  select count(*) as count from callable
  where oid in (to_regprocedure('oddsup_analytics.collection_enabled()'),
    to_regprocedure('oddsup_analytics.record_web_event(text,uuid,uuid,uuid,text,text,text,text,timestamptz)'))
    and approved_owner and prosecdef
), unexpected_routines as (
  select routine from callable where prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
    and oid not in (to_regprocedure('oddsup_analytics.collection_enabled()'),
      to_regprocedure('oddsup_analytics.record_web_event(text,uuid,uuid,uuid,text,text,text,text,timestamptz)'))
), trigger_routines as (
  select routine, prorettype::regtype::text as kind, prosecdef as security_definer
  from callable where prorettype in ('trigger'::regtype, 'event_trigger'::regtype)
), summary as (
  select
    (select count(*) = 1 and bool_and(not rolsuper and not rolinherit and not rolcreaterole
      and not rolcreatedb and not rolreplication and not rolbypassrls and rolconnlimit = 4
      and not owner_login and not owner_super and not owner_bypass_rls) from roles) as roles_restricted,
    (select rolcanlogin from roles) as login_enabled,
    (select has_database_privilege(oid, current_database(), 'CONNECT') from roles) as can_connect,
    (select has_database_privilege(oid, current_database(), 'CREATE') from roles) as can_create_schema,
    (select has_database_privilege(oid, current_database(), 'TEMP') from roles) as can_create_temp,
    (select count from approved) as approved_execute_count,
    coalesce((select jsonb_agg(to_jsonb(x)) from unexpected_membership x), '[]') as membership,
    coalesce((select jsonb_agg(nspname order by nspname) from namespace_rights), '[]') as writable_schemas,
    coalesce((select jsonb_agg(relation order by relation) from relation_rights), '[]') as accessible_relations,
    coalesce((select jsonb_agg(routine order by routine) from unexpected_routines), '[]') as unexpected_execute,
    coalesce((select jsonb_agg(to_jsonb(t) order by routine) from trigger_routines t), '[]') as trigger_execute_grants,
    exists (select 1 from trigger_routines where kind = 'trigger' and security_definer) as definer_row_trigger
)
select to_jsonb(s) || jsonb_build_object('ready', coalesce(
  roles_restricted and can_connect and not can_create_schema and approved_execute_count = 2
  and membership = '[]' and writable_schemas = '[]' and accessible_relations = '[]'
  and unexpected_execute = '[]' and not (can_create_temp and definer_row_trigger), false
)) from summary s;
commit;
