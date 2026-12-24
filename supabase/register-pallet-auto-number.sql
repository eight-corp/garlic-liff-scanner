begin;

create or replace function public.register_pallet_auto_number(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  worker_id text := btrim(coalesce(p_payload->>'workerId', ''));
  year_text text := btrim(coalesce(p_payload->>'cropYear', ''));
  next_serial bigint;
  serial_text text;
  new_number text;
begin
  perform business_private.require_app('garlic_fridge', 'operator', worker_id);
  if year_text !~ '^[1-9][0-9]{3}$' then
    raise exception '年産を4桁で入力してください。';
  end if;

  -- The lock covers both number allocation and registration.
  perform pg_advisory_xact_lock(hashtext('garlic_fridge_pallet_serial'), year_text::integer);
  select greatest(
    coalesce((select max(p.serial_no) from public.pallets p where p.crop_year = year_text::integer), 0)::bigint,
    coalesce((select max(substring(n.pallet_no from 6)::bigint)
      from (select pallet_no from public.pallets union all
            select pallet_no from public.operation_histories) n
      where n.pallet_no ~ ('^' || year_text || '-[0-9]{4,10}$')), 0)
  ) + 1 into next_serial;
  if next_serial > 2147483647 then raise exception 'この年産の連番が上限に達しました。'; end if;
  serial_text := next_serial::text;
  new_number := year_text || '-' || lpad(serial_text, greatest(4, length(serial_text)), '0');
  perform pg_advisory_xact_lock(hashtext(new_number)::bigint);
  if exists (select 1 from public.pallets p where p.pallet_no = new_number) then
    raise exception '同時に登録がありました。もう一度登録してください。';
  end if;

  return public.upsert_pallet(p_payload || jsonb_build_object(
    'workerId', worker_id, 'cropYear', year_text, 'serialNo', next_serial,
    'palletNo', new_number, 'status', '未配置'
  ));
end;
$$;

revoke all on function public.register_pallet_auto_number(jsonb) from public, anon, authenticated;
grant execute on function public.register_pallet_auto_number(jsonb) to anon, authenticated;
notify pgrst, 'reload schema';

commit;
