begin;
set local lock_timeout = '3s';
-- Keep explicit grants and the pre-existing Auth trigger intact.
revoke execute on function public.handle_new_user() from public;
commit;
