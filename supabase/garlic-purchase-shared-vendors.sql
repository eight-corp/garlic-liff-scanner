-- Apply after garlic-purchase-fixed-company.sql.
begin;

lock table public.producers, garlic_purchase_private.receipts, garlic_purchase_private.suppliers in share row exclusive mode;

-- Preserve historical vendor references when enabling the shared seven-digit catalog.
do $$
begin
  if exists (
    select 1 from garlic_purchase_private.suppliers s
    left join public.producers p on p.producer_source = 'D' and p.producer_no = lpad(s.code::text, 2, '0')
    where s.kind = '業者' and (
      s.contact <> '' or (p.producer_no is not null and (s.name, s.active) is distinct from (p.producer_name, p.active))
    )
  ) then raise exception '同じ番号で内容が異なる業者、または担当情報のある業者がいます。'; end if;
end $$;

insert into public.producers (producer_source, producer_no, producer_name, active)
select 'D', lpad(code::text, 2, '0'), name, active from garlic_purchase_private.suppliers where kind = '業者'
on conflict (producer_source, producer_no) do nothing;

alter table garlic_purchase_private.receipts
  drop constraint if exists receipts_shared_producer_fkey,
  drop constraint if exists receipts_legacy_supplier_fkey,
  drop constraint if exists receipts_supplier_code_check,
  drop column if exists legacy_supplier_kind,
  drop column shared_producer_source,
  drop column shared_producer_no;

alter table garlic_purchase_private.receipts
  add column shared_producer_source text generated always as
    (case supplier_kind when '農家' then 'A'::text when '業者' then 'D'::text end) stored,
  add column shared_producer_no text generated always as
    (case supplier_kind when '農家' then lpad(supplier_code::text, 3, '0')
                        when '業者' then lpad(supplier_code::text, 2, '0') end) stored,
  add constraint receipts_shared_producer_fkey foreign key (shared_producer_source, shared_producer_no)
    references public.producers (producer_source, producer_no) match full,
  add constraint receipts_supplier_code_check
    check ((supplier_kind = '農家' and supplier_code between 1 and 999) or
           (supplier_kind = '業者' and supplier_code between 1 and 99));

delete from garlic_purchase_private.suppliers where kind = '業者';

create or replace view garlic_purchase_private.supplier_master as
select case p.producer_source when 'A' then '農家' else '業者' end as kind,
  p.producer_no::integer as code, p.producer_name as name,
  ''::text as contact, p.active, p.updated_at
from public.producers p
where (p.producer_source = 'A' and p.producer_no ~ '^[0-9]{3}$' and p.producer_no <> '000')
   or (p.producer_source = 'D' and p.producer_no ~ '^[0-9]{2}$' and p.producer_no <> '00');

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

  if existing.id is null then
    select coalesce(max(entry_no), 0) + 1 into item.entry_no from receipts where harvest_year = target_year;
    insert into receipts (id, receipt_date, harvest_year, entry_no, supplier_kind, supplier_code, supplier_name,
      company, grade, quantity, quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, handler_worker_id, mark, marks, return_containers, updated_by)
    values (item.id, item.receipt_date, target_year, item.entry_no, item.supplier_kind, item.supplier_code, item.supplier_name,
      btrim(item.company), btrim(item.grade), null, '', item.price_low, item.price_high, item.brix,
      null, '', item.handler, item.handler_worker_id, item.mark, item.marks, item.return_containers, actor_id)
    returning * into result;
  else
    update receipts set receipt_date = item.receipt_date, supplier_kind = item.supplier_kind, supplier_code = item.supplier_code,
      supplier_name = item.supplier_name, company = btrim(item.company), grade = btrim(item.grade),
      price_low = item.price_low, price_high = item.price_high, brix = item.brix,
      handler = item.handler, handler_worker_id = item.handler_worker_id, mark = item.mark, marks = item.marks, return_containers = item.return_containers,
      updated_by = actor_id, updated_at = clock_timestamp()
    where id = existing.id returning * into result;
  end if;
  return to_jsonb(result);
end $$;

commit;
