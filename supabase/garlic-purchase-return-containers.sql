-- Apply after garlic-purchase-grade-order.sql.
begin;

alter table garlic_purchase_private.receipts
  add column if not exists return_containers text not null default ''
    check (char_length(return_containers) <= 32);

create or replace function public.garlic_purchase_save_receipt(p_receipt jsonb, p_version timestamptz)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
declare
  item receipts := jsonb_populate_record(null::receipts, p_receipt);
  existing receipts;
  result receipts;
  supplier suppliers;
  actor_id text := business_private.actor();
  target_year integer := item.harvest_year;
begin
  perform business_private.require_app('garlic_purchase', 'operator', actor_id);
  if item.id is null or item.receipt_date is null or target_year is null then
    raise exception '産年と仕入日を指定してください。';
  end if;

  -- Serialize serial-number allocation and retries for the same harvest year.
  perform pg_advisory_xact_lock(1095762503, target_year);
  select * into existing from receipts where id = item.id for update;
  if found then
    if existing.harvest_year <> target_year then
      raise exception '登録済みカードの産年は変更できません。';
    end if;
    if p_version is null and existing.updated_by = actor_id then
      return to_jsonb(existing);
    end if;
    if p_version is distinct from existing.updated_at then
      raise exception '仕入明細が更新されています。一覧を再表示してください。';
    end if;
  elsif p_version is not null then
    raise exception '対象の仕入明細がありません。';
  end if;
  item.return_containers := case when p_receipt ? 'return_containers'
    then btrim(coalesce(item.return_containers, ''), ' 　')
    else coalesce(existing.return_containers, '')
  end;

  if item.supplier_kind is distinct from '農家' and
     (existing.supplier_kind, existing.supplier_code) is distinct from (item.supplier_kind, item.supplier_code) then
    raise exception '生産者を選択してください。';
  end if;
  if item.grade is distinct from existing.grade and not exists (
    select 1 from masters where kind = 'grade' and name = item.grade and active for share
  ) then raise exception '規格一覧から規格を選択してください。'; end if;
  if existing.id is not null and nullif(item.handler_worker_id, '') is null then
    item.handler_worker_id := existing.handler_worker_id;
    item.handler := existing.handler;
  else
    select u.worker_name into item.handler from menu_login_handlers u where u.worker_id = item.handler_worker_id;
    if not found then raise exception '業務メニューのログインユーザーから担当者を選択してください。'; end if;
  end if;

  if item.supplier_kind = '農家' then
    select '農家', item.supplier_code, producer_name, '', active into supplier
    from public.producers where producer_source = 'A' and producer_no = lpad(item.supplier_code::text, 3, '0')
      and item.supplier_code between 1 and 999 for share;
  else
    select * into supplier from suppliers where kind = item.supplier_kind and code = item.supplier_code for share;
  end if;
  if not found or (not supplier.active and
    (existing.supplier_kind, existing.supplier_code) is distinct from (item.supplier_kind, item.supplier_code)) then
    raise exception '利用可能な仕入先を選択してください。';
  end if;
  if (existing.supplier_kind, existing.supplier_code) = (item.supplier_kind, item.supplier_code) then
    item.supplier_name := existing.supplier_name;
  else
    item.supplier_name := supplier.name;
  end if;

  if existing.id is null then
    select coalesce(max(entry_no), 0) + 1 into item.entry_no from receipts where harvest_year = target_year;
    insert into receipts (id, receipt_date, harvest_year, entry_no, supplier_kind, supplier_code, supplier_name,
      company, grade, quantity, quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, handler_worker_id, mark, return_containers, updated_by)
    values (item.id, item.receipt_date, target_year, item.entry_no, item.supplier_kind, item.supplier_code, item.supplier_name,
      btrim(item.company), btrim(item.grade), null, '', item.price_low, item.price_high, item.brix,
      null, '', item.handler, item.handler_worker_id, coalesce(item.mark, ''), item.return_containers, actor_id)
    returning * into result;
  else
    update receipts set receipt_date = item.receipt_date, supplier_kind = item.supplier_kind, supplier_code = item.supplier_code,
      supplier_name = item.supplier_name, company = btrim(item.company), grade = btrim(item.grade),
      price_low = item.price_low, price_high = item.price_high, brix = item.brix,
      handler = item.handler, handler_worker_id = item.handler_worker_id, mark = coalesce(item.mark, ''), return_containers = item.return_containers,
      updated_by = actor_id, updated_at = clock_timestamp()
    where id = existing.id returning * into result;
  end if;
  return to_jsonb(result);
end $$;

create or replace function public.garlic_purchase_save_grade(
  p_previous text, p_name text, p_active boolean, p_position integer
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
declare
  old_position integer;
  new_position integer;
  last_position integer;
  clean_name text := case when p_name = p_previous then p_previous else btrim(normalize(p_name, NFKC), ' ' || chr(9) || chr(10) || chr(13)) end;
begin
  perform business_private.require_app('garlic_purchase', 'admin', business_private.actor());
  if clean_name is null or length(clean_name) not between 1 and 100 then raise exception '規格名を入力してください。'; end if;
  perform pg_advisory_xact_lock(811247903, 1);

  if p_previous is not null then
    select display_order into old_position from masters where kind = 'grade' and name = p_previous;
    if not found then raise exception '対象の規格がありません。一覧を更新してください。'; end if;
  end if;
  select count(*)::int + case when p_previous is null then 1 else 0 end into last_position
    from masters where kind = 'grade';
  new_position := coalesce(p_position, old_position, last_position);
  if new_position not between 1 and last_position then
    raise exception '表示順は1から%の間で指定してください。', last_position;
  end if;

  if p_previous is null then
    update masters set display_order = display_order + 1 where kind = 'grade' and display_order >= new_position;
    insert into masters (kind, name, active, display_order) values ('grade', clean_name, p_active, new_position);
  else
    update masters set display_order = display_order + case when new_position < old_position then 1 else -1 end
    where kind = 'grade' and (
      (new_position <= display_order and display_order < old_position) or
      (old_position < display_order and display_order <= new_position)
    );
    update masters set name = clean_name, active = p_active, display_order = new_position
    where kind = 'grade' and name = p_previous;
  end if;
  return jsonb_build_object('ok', true);
exception when unique_violation then
  raise exception '同じ名前の規格が登録済みです。';
end $$;

commit;
