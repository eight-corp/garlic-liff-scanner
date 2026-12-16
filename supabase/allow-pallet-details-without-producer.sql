begin;
set local lock_timeout = '5s';

-- Keep the installed registration function and its public authorization wrapper.
do $$
declare
  definition text := pg_get_functiondef('business_private.upsert_pallet(jsonb)'::regprocedure);
  producer_check text := $check$if v_producer_no = '' then\s+raise exception '明細%行目の生産者番号を入力してください。', v_detail_no;\s+end if;\s+$check$;
begin
  if definition ~ producer_check then
    execute regexp_replace(definition, producer_check, '');
  elsif strpos(definition, 'if v_producer_no') > 0 then
    raise exception 'Unexpected producer validation in upsert_pallet.';
  end if;
end;
$$;

commit;
