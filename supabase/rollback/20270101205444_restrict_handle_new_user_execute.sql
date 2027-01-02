-- Disable the analytics login and drain its sessions before restoring this grant.
-- Run as postgres (the original function owner and grantor).
begin;
set local lock_timeout = '3s';
grant execute on function public.handle_new_user() to public;
commit;
