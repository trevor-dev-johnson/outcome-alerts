-- Run only on a fresh disposable PostgreSQL cluster before applying repo migrations.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin login noinherit;
  end if;
end;
$$;
create schema auth authorization supabase_auth_admin;
create schema extensions;
create extension if not exists pgcrypto with schema extensions;
create table auth.users (
  id uuid primary key,
  created_at timestamptz not null default now(),
  email_confirmed_at timestamptz,
  last_sign_in_at timestamptz
);
alter table auth.users owner to supabase_auth_admin;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

-- Minimal Supabase Realtime dependency for the existing worker-signal migration.
create schema realtime;
create table realtime.messages (topic text);
alter table realtime.messages enable row level security;
create function realtime.topic() returns text language sql as $$ select null::text $$;
create table realtime.observed_sends (payload jsonb, event text, topic text, private boolean);
create function realtime.send(jsonb, text, text, boolean) returns void language sql as $$
  insert into realtime.observed_sends values ($1, $2, $3, $4)
$$;

-- Supabase production has this platform function. Model its return type and
-- PUBLIC EXECUTE in the local permission audit without installing an event trigger.
create function public.rls_auto_enable() returns event_trigger
language plpgsql security definer set search_path = '' as $$ begin return; end; $$;
