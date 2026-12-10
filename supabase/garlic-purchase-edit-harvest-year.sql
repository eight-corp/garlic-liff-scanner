-- Apply after garlic-purchase-receipt-print-details.sql.
begin;

lock table garlic_purchase_private.receipts in share row exclusive mode;

-- Retain the last assigned No. even when a receipt moves to another harvest year.
create table if not exists garlic_purchase_private.receipt_year_numbers (
  harvest_year integer primary key check (harvest_year between 2019 and 2117),
  last_entry_no integer not null check (last_entry_no > 0)
);
alter table garlic_purchase_private.receipt_year_numbers enable row level security;
revoke all on garlic_purchase_private.receipt_year_numbers from public, anon, authenticated;

insert into garlic_purchase_private.receipt_year_numbers as annual (harvest_year, last_entry_no)
select harvest_year, max(entry_no) from garlic_purchase_private.receipts group by harvest_year
on conflict (harvest_year) do update
  set last_entry_no = greatest(annual.last_entry_no, excluded.last_entry_no);

create or replace function public.garlic_purchase_save_receipt(p_receipt jsonb, p_version timestamptz)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
declare
  item receipts := jsonb_populate_record(null::receipts, p_receipt);
  existing receipts;
  result receipts;
  supplier_name text;
  supplier_active boolean;
  supplier_source text;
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
    if p_version is null and existing.updated_by = actor_id and existing.harvest_year = target_year then
      return to_jsonb(existing);
    end if;
    if p_version is distinct from existing.updated_at then
      raise exception '仕入明細が更新されています。一覧を再表示してください。';
    end if;
  elsif p_version is not null then
    raise exception '対象の仕入明細がありません。';
  end if;
  if p_receipt ? 'marks' then
    if item.marks is null then raise exception '白・黒・むきの指定を確認してください。'; end if;
  elsif not (p_receipt ? 'mark') or (existing.id is not null and coalesce(item.mark, '') = existing.mark) then
    item.marks := coalesce(existing.marks, array[]::text[]);
  else
    item.marks := array_remove(array[nullif(item.mark, '')], null);
  end if;
  if not (item.marks <@ array['白', '黒', 'むき']) or array_position(item.marks, null) is not null then
    raise exception '白・黒・むきから選択してください。';
  end if;
  item.marks := array(
    select label from unnest(array['白', '黒', 'むき']) with ordinality as choice(label, position)
    where label = any(item.marks) order by position
  );
  item.mark := coalesce(item.marks[1], '');

  item.return_containers := case when p_receipt ? 'return_containers'
    then btrim(coalesce(item.return_containers, ''), ' 　')
    else coalesce(existing.return_containers, '')
  end;

  item.required_cards := coalesce(item.required_cards, existing.required_cards, 1);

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

  supplier_source := case item.supplier_kind when '農家' then 'A' when '業者' then 'D' end;
  select p.producer_name, p.active into supplier_name, supplier_active
  from public.producers p
  where p.producer_source = supplier_source and item.supplier_code between 1 and
    case when supplier_source = 'A' then 999 else 99 end and
    p.producer_no = lpad(item.supplier_code::text, case when supplier_source = 'A' then 3 else 2 end, '0')
  for share;
  if not found or (not supplier_active and
    (existing.supplier_kind, existing.supplier_code) is distinct from (item.supplier_kind, item.supplier_code)) then
    raise exception '利用可能な仕入先を選択してください。';
  end if;
  if (existing.supplier_kind, existing.supplier_code) = (item.supplier_kind, item.supplier_code) then
    item.supplier_name := existing.supplier_name;
  else
    item.supplier_name := supplier_name;
  end if;

  if existing.id is null or existing.harvest_year <> target_year then
    insert into receipt_year_numbers as annual (harvest_year, last_entry_no)
    select target_year, coalesce(max(entry_no), 0) + 1 from receipts where harvest_year = target_year
    on conflict (harvest_year) do update
      set last_entry_no = greatest(annual.last_entry_no + 1, excluded.last_entry_no)
    returning last_entry_no into item.entry_no;
  else
    item.entry_no := existing.entry_no;
  end if;

  if existing.id is null then
    insert into receipts (id, receipt_date, harvest_year, entry_no, supplier_kind, supplier_code, supplier_name,
      company, grade, quantity, quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, handler_worker_id, mark, marks, return_containers, required_cards, updated_by)
    values (item.id, item.receipt_date, target_year, item.entry_no, item.supplier_kind, item.supplier_code, item.supplier_name,
      btrim(item.company), btrim(item.grade), null, '', item.price_low, item.price_high, item.brix,
      null, '', item.handler, item.handler_worker_id, item.mark, item.marks, item.return_containers, item.required_cards, actor_id)
    returning * into result;
  else
    update receipts set receipt_date = item.receipt_date, harvest_year = target_year, entry_no = item.entry_no,
      supplier_kind = item.supplier_kind, supplier_code = item.supplier_code,
      supplier_name = item.supplier_name, company = btrim(item.company), grade = btrim(item.grade),
      price_low = item.price_low, price_high = item.price_high, brix = item.brix,
      handler = item.handler, handler_worker_id = item.handler_worker_id, mark = item.mark, marks = item.marks, return_containers = item.return_containers,
      required_cards = item.required_cards, updated_by = actor_id, updated_at = clock_timestamp()
    where id = existing.id returning * into result;
  end if;
  return to_jsonb(result);
end $$;

commit;
