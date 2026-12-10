-- Apply after garlic-purchase/schema.sql.
begin;

lock table public.producers, garlic_purchase_private.receipts, garlic_purchase_private.suppliers
  in share row exclusive mode;

alter table public.producers add column if not exists active boolean not null default true;

-- Preserve existing catalog entries and fail on an ambiguous merge.
do $$
begin
  if exists (
    select 1 from public.producers where producer_source = 'A' and producer_no !~ '^[0-9]{3}$'
  ) then raise exception '冷蔵庫の生産者番号に下3桁以外の値があります。'; end if;
  if exists (
    select 1 from garlic_purchase_private.suppliers s
    left join public.producers p on p.producer_source = 'A' and p.producer_no = lpad(s.code::text, 3, '0')
    where s.kind = '農家' and (
      s.contact <> '' or (p.producer_no is not null and (s.name, s.active) is distinct from (p.producer_name, p.active))
    )
  ) then raise exception '同じ番号で内容が異なる生産者、または担当情報のある生産者がいます。'; end if;
end $$;

insert into public.producers (producer_source, producer_no, producer_name, active)
select 'A', lpad(code::text, 3, '0'), name, active
from garlic_purchase_private.suppliers where kind = '農家'
on conflict (producer_source, producer_no) do nothing;

alter table garlic_purchase_private.receipts
  add column if not exists shared_producer_source text generated always as
    (case when supplier_kind = '農家' then 'A'::text end) stored,
  add column if not exists shared_producer_no text generated always as
    (case when supplier_kind = '農家' and supplier_code between 1 and 999 then lpad(supplier_code::text, 3, '0') end) stored,
  add column if not exists legacy_supplier_kind text generated always as
    (case when supplier_kind <> '農家' then supplier_kind end) stored;

alter table garlic_purchase_private.receipts
  drop constraint if exists receipts_supplier_kind_supplier_code_fkey,
  drop constraint if exists receipts_shared_producer_fkey,
  drop constraint if exists receipts_legacy_supplier_fkey,
  drop constraint if exists receipts_supplier_code_check,
  add constraint receipts_shared_producer_fkey foreign key (shared_producer_source, shared_producer_no)
    references public.producers (producer_source, producer_no) match full,
  add constraint receipts_legacy_supplier_fkey foreign key (legacy_supplier_kind, supplier_code)
    references garlic_purchase_private.suppliers (kind, code),
  add constraint receipts_supplier_code_check check (supplier_kind <> '農家' or supplier_code between 1 and 999);

delete from garlic_purchase_private.suppliers where kind = '農家';
alter table garlic_purchase_private.suppliers
  drop constraint if exists suppliers_legacy_only,
  add constraint suppliers_legacy_only check (kind = '業者');

create or replace view garlic_purchase_private.supplier_master as
select '農家'::text as kind, producer_no::integer as code, producer_name as name,
  ''::text as contact, active, updated_at
from public.producers where producer_source = 'A' and producer_no ~ '^[0-9]{3}$' and producer_no <> '000'
union all
select kind, code, name, contact, active, null::timestamptz as updated_at
from garlic_purchase_private.suppliers;

-- Existing fridge clients read the same relation using a signed business session.
drop policy if exists anon_read_producers on public.producers;
drop policy if exists business_read_producers on public.producers;
create policy business_read_producers on public.producers for select to anon, authenticated
  using (public.business_can('garlic_fridge', 'viewer'));
revoke insert, update, delete, truncate on public.producers from public, anon, authenticated;

-- A deployed Excel task can perform a delete/insert cycle. Keep its vendor rows working,
-- while excluding the shared catalog even if that task still uses the older script.
create or replace function business_private.exclude_excel_from_shared_producers()
returns trigger language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  api_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '');
begin
  if api_role = 'service_role' or current_setting('role', true) = 'service_role' then
    if TG_OP <> 'INSERT' and old.producer_source = 'A' then return null; end if;
    if TG_OP <> 'DELETE' and new.producer_source = 'A' then return null; end if;
  end if;
  return case when TG_OP = 'DELETE' then old else new end;
end $$;

revoke all on function business_private.exclude_excel_from_shared_producers() from public, anon, authenticated;
drop trigger if exists exclude_excel_from_shared_producers on public.producers;
create trigger exclude_excel_from_shared_producers before insert or update or delete on public.producers
  for each row execute function business_private.exclude_excel_from_shared_producers();

create or replace function public.save_shared_garlic_producer(
  p_code integer, p_name text, p_active boolean, p_create boolean, p_version timestamptz
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  item public.producers;
  producer_key text := lpad(p_code::text, 3, '0');
  clean_name text := btrim(p_name, ' 　');
begin
  if not (public.business_can('garlic_fridge', 'admin') or public.business_can('garlic_purchase', 'operator')) then
    raise exception '生産者マスタを編集する権限がありません。' using errcode = '42501';
  end if;
  if p_code is null or p_code not between 1 and 999 then raise exception '番号の下3桁は001～999で入力してください。'; end if;
  if clean_name is null or length(clean_name) not between 1 and 100 then raise exception '生産者名を入力してください。'; end if;

  if p_create then
    insert into public.producers (producer_source, producer_no, producer_name, active)
      values ('A', producer_key, clean_name, p_active) returning * into strict item;
  else
    update public.producers set producer_name = clean_name, active = p_active
    where producer_source = 'A' and producer_no = producer_key
      and (p_version is null or updated_at = p_version)
    returning * into item;
    if not found then raise exception '生産者が変更されています。最新版を読み込んでから編集してください。'; end if;
  end if;

  return jsonb_build_object('ok', true, 'producer', jsonb_build_object(
    'producer_source', item.producer_source, 'producer_no', item.producer_no,
    'producer_name', item.producer_name, 'active', item.active, 'updated_at', item.updated_at
  ));
exception when unique_violation then
  raise exception '同じ番号の生産者が登録済みです。';
end $$;
revoke all on function public.save_shared_garlic_producer(integer, text, boolean, boolean, timestamptz)
  from public, anon, authenticated;
grant execute on function public.save_shared_garlic_producer(integer, text, boolean, boolean, timestamptz)
  to anon, authenticated;

-- Keep already-open purchase screens compatible while the current client reloads.
create or replace function public.garlic_purchase_save_supplier(p_kind text, p_code integer, p_name text,
  p_contact text, p_active boolean, p_create boolean)
returns jsonb language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  perform business_private.require_app('garlic_purchase', 'operator', business_private.actor());
  if p_kind is distinct from '農家' then raise exception '生産者を指定してください。'; end if;
  perform public.save_shared_garlic_producer(p_code, p_name, p_active, p_create, null);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.garlic_purchase_list(p_year integer)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return jsonb_build_object(
    'masters', (select coalesce(jsonb_agg(to_jsonb(m) order by m.kind, m.name), '[]') from masters m),
    'suppliers', (select coalesce(jsonb_agg(to_jsonb(s) order by s.kind, s.code), '[]') from supplier_master s),
    'years', (select coalesce(jsonb_agg(y.harvest_year order by y.harvest_year desc), '[]')
      from (select distinct harvest_year from receipts) y),
    'receipts', (select coalesce(jsonb_agg(to_jsonb(r) order by r.entry_no desc), '[]')
      from receipts r where r.harvest_year = p_year)
  );
end $$;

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
  if item.supplier_kind is distinct from '農家' and
     (existing.supplier_kind, existing.supplier_code) is distinct from (item.supplier_kind, item.supplier_code) then
    raise exception '生産者を選択してください。';
  end if;
  if item.grade is distinct from existing.grade and not exists (
    select 1 from masters where kind = 'grade' and name = item.grade and active for share
  ) then raise exception '規格一覧から規格を選択してください。'; end if;
  if item.handler is distinct from existing.handler and not exists (
    select 1 from masters where kind = 'handler' and name = item.handler and active for share
  ) then raise exception '担当者一覧から担当者を選択してください。'; end if;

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
      company, grade, quantity, quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, mark, updated_by)
    values (item.id, item.receipt_date, target_year, item.entry_no, item.supplier_kind, item.supplier_code, item.supplier_name,
      btrim(item.company), btrim(item.grade), null, '', item.price_low, item.price_high, item.brix,
      null, '', item.handler, coalesce(item.mark, ''), actor_id)
    returning * into result;
  else
    update receipts set receipt_date = item.receipt_date, supplier_kind = item.supplier_kind, supplier_code = item.supplier_code,
      supplier_name = item.supplier_name, company = btrim(item.company), grade = btrim(item.grade),
      price_low = item.price_low, price_high = item.price_high, brix = item.brix,
      handler = item.handler, mark = coalesce(item.mark, ''),
      updated_by = actor_id, updated_at = clock_timestamp()
    where id = existing.id returning * into result;
  end if;
  return to_jsonb(result);
end $$;

commit;
