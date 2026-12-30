-- Run with psql -v ON_ERROR_STOP=1 on a disposable Supabase database.
begin;
do $$
declare
  ref timestamptz := date_trunc('milliseconds',now()-interval '90 seconds');
  short_ref timestamptz := ref - interval '20 seconds';
  holder uuid := gen_random_uuid();
  selected integer;
  matches integer;
begin
  if not public.acquire_worker_runtime_lease(holder,60) then raise exception 'Fixture lease unavailable'; end if;
  perform public.publish_worker_market_snapshot_with_worker_lease(holder,short_ref,jsonb_build_array(jsonb_build_object(
    'market_id','6101','market_identity_key','hip4:6101:'||repeat('a',64),'market_name','Qualified short snapshot',
    'yes_coin','#61010','no_coin','#61011','protocol_native',false,'closes_at',now()+interval '1 day',
    'quality_status','qualified','provenance','hyperliquid-bbo-yes','price_observed_at',short_ref,
    'continuity_started_at',short_ref-interval '3 hours','yes_probability',.60,'no_probability',.40,
    'yes_best_bid',.59,'yes_best_ask',.61,'max_spread',.02
  )));
  perform public.publish_worker_market_snapshot_with_worker_lease(holder,ref,(
    select jsonb_agg(jsonb_build_object(
      'market_id',id,'market_identity_key','hip4:'||id||':'||repeat('a',64),'market_name','Mixed snapshot '||id,
      'yes_coin','#'||id||'0','no_coin','#'||id||'1','protocol_native',false,'closes_at',now()+interval '1 day',
      'quality_status',case when yes_price is null then 'unavailable' else 'qualified' end,
      'provenance',case when yes_price is null then 'legacy-unverified' else 'hyperliquid-bbo-yes' end,
      'price_observed_at',case when yes_price is not null then ref end,
      'continuity_started_at',case when yes_price is not null then ref-interval '30 seconds' end,
      'yes_probability',yes_price,'no_probability',1-yes_price,
      'yes_best_bid',yes_price-.01,'yes_best_ask',yes_price+.01,
      'max_spread',case when yes_price is not null then .02 end
    )) from (values ('6101',.60),('6102',.70),('6103',null),('6104',.50),('6105',.55)) fixture(id,yes_price)
  ));

  perform public.insert_history_with_worker_lease(holder,(
    select jsonb_agg(jsonb_build_object(
      'market_id',id,'market_identity_key','hip4:'||id||':'||repeat(fingerprint,64),
      'bucket_at',date_bin(interval '5 minutes',sample_at,'1970-01-01Z'::timestamptz),
      'observed_at',sample_at,'ingested_at',sample_at+interval '1 second',
      'continuity_started_at',segment,'yes_probability',yes_price,
      'quality_status','qualified','provenance','hyperliquid-bbo-yes',
      'yes_best_bid',yes_price-.01,'yes_best_ask',yes_price+.01,'max_spread',.02
    )) from (values
      ('6101','a',ref-interval '24 hours',ref-interval '25 hours',.48),
      ('6102','a',ref-interval '24 hours',ref-interval '25 hours',.70),
      ('6103','a',ref-interval '24 hours',ref-interval '25 hours',.25),
      ('6104','b',ref-interval '24 hours',ref-interval '25 hours',.30),
      ('6105','a',ref-interval '24 hours 10 minutes 1 second',ref-interval '25 hours',.40),
      ('6101','a',short_ref-interval '5 minutes',short_ref-interval '3 hours',.58),
      ('6101','a',short_ref-interval '1 hour',short_ref-interval '3 hours',.54)
    ) samples(id,fingerprint,sample_at,segment,yes_price)
  ));

  select count(*),count(*) filter (where (market_id='6101' and yes_probability-historical_yes_probability=.12)
    or (market_id='6102' and yes_probability=historical_yes_probability))
  into selected,matches from public.read_history_integrity_movers_fallback('24h',600)
  where snapshot_market_count=4 and snapshot_observed_at=ref and market_id<>'6103';
  if selected<>4 or matches<>2 then raise exception '24h mixed-batch, gap or zero movement mismatch'; end if;
  if exists(select 1 from public.read_history_integrity_movers_fallback('24h',600)
    where market_id in ('6104','6105') and historical_yes_probability is not null)
    then raise exception 'Replaced or out-of-tolerance identity produced movement'; end if;
  if exists(select 1 from public.read_history_integrity_movers_fallback('24h',60))
    then raise exception 'Expired 24h snapshot produced movement'; end if;
  if not exists(select 1 from public.read_history_integrity_movers_fallback('5m',600)
      where snapshot_observed_at=short_ref and historical_yes_probability=.58)
    or not exists(select 1 from public.read_history_integrity_movers_fallback('1h',600)
      where snapshot_observed_at=short_ref and historical_yes_probability=.54)
    then raise exception 'Short-window fallback behavior changed'; end if;
end $$;
rollback;
