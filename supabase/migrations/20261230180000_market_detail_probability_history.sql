-- Rollback after reverting the frontend:
-- drop function public.read_market_detail_probability_history(text,timestamptz,timestamptz);
create function public.read_market_detail_probability_history(
  p_market_identity_key text,
  p_start_at timestamptz,
  p_end_at timestamptz
)
returns table (
  market_id text, market_identity_key text, bucket_at timestamptz,
  observed_at timestamptz, ingested_at timestamptz,
  continuity_started_at timestamptz, yes_probability numeric
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_market_identity_key is null or length(p_market_identity_key) > 190
    or p_market_identity_key !~ '^hip4:[0-9]+:[0-9a-f]{64}$'
    or p_start_at is null or p_end_at is null
    or not isfinite(p_start_at) or not isfinite(p_end_at)
    or p_end_at <= p_start_at or p_end_at - p_start_at > interval '24 hours' then
    raise exception 'Invalid market detail history request' using errcode = '22023';
  end if;

  return query
  select o.market_id, o.market_identity_key, o.bucket_at, o.observed_at,
    o.ingested_at, o.continuity_started_at, o.yes_probability
  from public.market_probability_observations o
  where o.market_identity_key = p_market_identity_key
    and o.market_id = split_part(p_market_identity_key, ':', 2)
    and o.quality_status = 'qualified'
    and o.observed_at between p_start_at and p_end_at
    and o.ingested_at <= p_end_at
    and o.ingested_at - o.observed_at between interval '0 seconds' and interval '15 seconds'
    and o.bucket_at = date_bin(interval '5 minutes', o.observed_at, '1970-01-01'::timestamptz)
    and isfinite(o.continuity_started_at)
    and o.continuity_started_at <= o.observed_at
    and o.yes_probability between 0 and 1
  order by o.observed_at
  limit 290;
end;
$$;

alter function public.read_market_detail_probability_history(text,timestamptz,timestamptz) owner to postgres;
revoke all on function public.read_market_detail_probability_history(text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.read_market_detail_probability_history(text,timestamptz,timestamptz) to anon,authenticated,service_role;
