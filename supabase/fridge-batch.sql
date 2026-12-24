begin;
set local lock_timeout = '5s';

alter table public.pallets add column if not exists current_cooler_id text references public.coolers(cooler_id);

create or replace function public.fridge_batch_inventory()
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if not public.business_can('garlic_fridge', 'viewer') then
    raise exception '冷蔵庫管理の閲覧権限がありません。' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'coolers', (select coalesce(jsonb_agg(jsonb_build_object('id', cooler_id, 'name', cooler_name, 'active', active) order by cooler_id), '[]') from public.coolers),
    'pallets', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'number', p.pallet_no, 'status', p.status, 'weight', p.weight,
        'cooler', coalesce(p.current_cooler_id, l.cooler_id), 'details', coalesce(d.details, '[]')
      ) order by p.pallet_no), '[]')
      from public.pallets p
      left join public.locations l on l.location_id = p.current_location_id
      left join (
        select pallet_no, jsonb_agg(jsonb_build_object('standard', standard, 'weight', weight) order by standard) as details
        from (select pallet_no, standard, sum(weight) as weight from public.pallet_details group by pallet_no, standard) grouped
        group by pallet_no
      ) d on d.pallet_no = p.pallet_no
    )
  );
end;
$$;

create or replace function public.fridge_batch_record(p_worker_id text, p_action text, p_pallet_nos text[], p_cooler_id text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  worker public.workers%rowtype;
  pallet public.pallets%rowtype;
  batch_number text;
  target_name text;
  source_cooler_id text;
  source_name text;
  source_location text;
begin
  perform business_private.require_app('garlic_fridge', 'operator', p_worker_id);
  worker := public.require_active_worker(p_worker_id);
  if p_action is null or p_action not in ('inbound', 'outbound', 'transfer') then
    raise exception '操作が不正です。';
  end if;
  if coalesce(cardinality(p_pallet_nos), 0) not between 1 and 100 then
    raise exception '一括処理は1〜100枚までです。';
  end if;
  if exists (select 1 from unnest(p_pallet_nos) as n(number) where number is null or btrim(number) = '')
    or (select count(distinct number) from unnest(p_pallet_nos) as n(number)) <> cardinality(p_pallet_nos) then
    raise exception 'パレット番号に空欄または重複があります。';
  end if;
  if p_action in ('inbound', 'transfer') then
    select cooler_name into target_name from public.coolers where cooler_id = p_cooler_id and active for share;
    if not found then raise exception '有効な冷蔵庫を選択してください。'; end if;
  end if;

  -- Use the same pallet locks as the original single-pallet RPCs.
  for batch_number in select number from unnest(p_pallet_nos) as n(number) order by number loop
    perform pg_advisory_xact_lock(hashtext(batch_number)::bigint);
  end loop;

  foreach batch_number in array p_pallet_nos loop
    select p.* into pallet from public.pallets p where p.pallet_no = batch_number for update;
    if not found then raise exception 'パレットが見つかりません: %', batch_number; end if;

    if p_action = 'inbound' then
      if pallet.status not in ('未配置', '出庫済', '仮移動中') then
        raise exception '入庫できません: %（%）', batch_number, pallet.status;
      end if;
      source_location := '';
      if pallet.status = '仮移動中' then
        delete from public.moving_pallets m where m.pallet_no = pallet.pallet_no returning m.from_location_id into source_location;
      end if;
      update public.pallets p set status = '保管中', current_cooler_id = p_cooler_id,
        current_location_id = null, updated_worker_id = p_worker_id where p.pallet_no = pallet.pallet_no;
      perform public.write_history(worker, '入庫', batch_number, source_location, '', '一括入庫先: ' || target_name, '');
    elsif p_action = 'transfer' then
      if pallet.status <> '保管中' then
        raise exception '移動できません: %（%）', batch_number, pallet.status;
      end if;
      source_cooler_id := coalesce(pallet.current_cooler_id,
        (select l.cooler_id from public.locations l where l.location_id = pallet.current_location_id));
      if source_cooler_id is null or source_cooler_id = p_cooler_id then
        raise exception '移動元と異なる冷蔵庫を選択してください: %', batch_number;
      end if;
      select c.cooler_name into source_name from public.coolers c where c.cooler_id = source_cooler_id;
      delete from public.placements l where l.pallet_no = pallet.pallet_no;
      update public.pallets p set current_cooler_id = p_cooler_id, current_location_id = null,
        updated_worker_id = p_worker_id where p.pallet_no = pallet.pallet_no;
      perform public.write_history(worker, '移動確定', batch_number, pallet.current_location_id, '',
        '冷蔵庫間移動: ' || source_name || ' → ' || target_name, '');
    else
      if pallet.status <> '保管中' then
        raise exception '出庫できません: %（%）', batch_number, pallet.status;
      end if;
      select c.cooler_name into source_name from public.coolers c
        where c.cooler_id = coalesce(pallet.current_cooler_id,
          (select l.cooler_id from public.locations l where l.location_id = pallet.current_location_id));
      delete from public.placements l where l.pallet_no = pallet.pallet_no;
      update public.pallets p set status = '出庫済', current_cooler_id = null, current_location_id = null,
        updated_worker_id = p_worker_id where p.pallet_no = pallet.pallet_no;
      perform public.write_history(worker, '出庫', batch_number, pallet.current_location_id, '', '一括出庫元: ' || coalesce(source_name, '未設定'), '');
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'count', cardinality(p_pallet_nos));
end;
$$;

revoke all on function public.fridge_batch_inventory(), public.fridge_batch_record(text, text, text[], text) from public, anon, authenticated;
grant execute on function public.fridge_batch_inventory(), public.fridge_batch_record(text, text, text[], text) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
