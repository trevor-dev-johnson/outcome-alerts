create or replace function public.read_market_probability_sparklines_24h(
  p_market_ids text[],
  p_end_at timestamptz
) returns table (
  market_id text,
  samples jsonb
)
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '5s'
as $$
begin
  if p_market_ids is null or cardinality(p_market_ids) = 0 then
    raise exception 'At least one market ID is required.' using errcode = '22023';
  end if;

  if cardinality(p_market_ids) > 300 then
    raise exception 'At most 300 market IDs may be requested.' using errcode = '22023';
  end if;

  if exists (
    select 1
    from unnest(p_market_ids) as requested(id)
    where requested.id is null
      or length(requested.id) not between 1 and 120
      or requested.id <> btrim(requested.id)
  ) then
    raise exception 'Market IDs must contain between 1 and 120 non-padded characters.' using errcode = '22023';
  end if;

  if p_end_at is null or not isfinite(p_end_at) then
    raise exception 'A finite end timestamp is required.' using errcode = '22023';
  end if;

  if p_end_at < current_timestamp - interval '10 minutes'
     or p_end_at > current_timestamp + interval '1 minute' then
    raise exception 'End timestamp must describe the current observation window.' using errcode = '22023';
  end if;

  return query
  with requested_markets as materialized (
    select distinct requested.id as market_id
    from unnest(p_market_ids) as requested(id)
  ),
  targets as materialized (
    select
      slot,
      p_end_at - interval '24 hours' + slot * interval '1 hour' as target_at
    from generate_series(0, 24) as generated(slot)
  )
  select
    requested.market_id,
    jsonb_agg(
      case
        when observation.observed_at is null then 'null'::jsonb
        else jsonb_build_array(
          floor(extract(epoch from (
            observation.observed_at - (p_end_at - interval '24 hours')
          ))),
          observation.yes_probability
        )
      end
      order by target.slot
    ) as samples
  from requested_markets as requested
  cross join targets as target
  left join lateral (
    select
      stored.observed_at,
      stored.yes_probability
    from public.market_probability_observations as stored
    where stored.market_id = requested.market_id
      and stored.bucket_at between target.target_at - interval '15 minutes'
        and target.target_at + interval '10 minutes'
      and stored.observed_at between target.target_at - interval '10 minutes'
        and target.target_at + interval '10 minutes'
    order by
      abs(extract(epoch from stored.observed_at - target.target_at)),
      stored.observed_at desc
    limit 1
  ) as observation on true
  group by requested.market_id
  order by requested.market_id;
end;
$$;

alter function public.read_market_probability_sparklines_24h(text[], timestamptz)
  owner to postgres;
revoke all on function public.read_market_probability_sparklines_24h(text[], timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.read_market_probability_sparklines_24h(text[], timestamptz)
  to anon;
