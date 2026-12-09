
begin;

insert into business_private.apps (app_id, app_name, migrated, display_order)
values ('garlic_purchase', 'にんにく仕入管理', true, 9)
on conflict (app_id) do update set app_name = excluded.app_name, migrated = true;

create schema if not exists garlic_purchase_private;
revoke all on schema garlic_purchase_private from public, anon, authenticated;

create table if not exists garlic_purchase_private.suppliers (
  kind text not null check (kind in ('農家', '業者')),
  code integer not null check (code between 1 and case when kind = '農家' then 999 else 99 end),
  name text not null check (length(btrim(name)) between 1 and 100),
  contact text not null default '',
  active boolean not null default true,
  primary key (kind, code)
);

create table if not exists garlic_purchase_private.receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_date date not null check (receipt_date between date '2019-05-01' and date '2117-12-31'),
  receipt_year int generated always as (extract(year from receipt_date)::int) stored,
  entry_no int not null check (entry_no > 0),
  supplier_kind text not null,
  supplier_code int not null,
  supplier_name text not null,
  company text not null check (length(btrim(company)) between 1 and 40),
  grade text not null check (length(btrim(grade)) between 1 and 100),
  quantity numeric not null check (quantity > 0 and quantity < 1000000000),
  quantity_unit text not null default '',
  price_low numeric check (price_low >= 0 and price_low < 1000000000),
  price_high numeric check (price_high is null or (price_low is not null and price_high >= price_low and price_high < 1000000000)),
  brix numeric check (brix >= 0 and brix <= 100),
  purchase_value numeric check (purchase_value >= 0 and purchase_value < 1000000000),
  statement_no text not null default '',
  handler text not null default '',
  updated_at timestamptz not null default clock_timestamp(),
  updated_by text,
  foreign key (supplier_kind, supplier_code) references garlic_purchase_private.suppliers (kind, code),
  unique (receipt_year, entry_no)
);

revoke all on all tables in schema garlic_purchase_private from public, anon, authenticated;

create or replace function public.garlic_purchase_list(p_year integer)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return jsonb_build_object(
    'suppliers', (select coalesce(jsonb_agg(to_jsonb(s) order by s.kind, s.code), '[]') from suppliers s),
    'years', (select coalesce(jsonb_agg(y.receipt_year order by y.receipt_year desc), '[]')
      from (select distinct receipt_year from receipts) y),
    'receipts', (select coalesce(jsonb_agg(to_jsonb(r) order by r.entry_no desc), '[]')
      from receipts r where r.receipt_year = p_year)
  );
end $$;

create or replace function public.garlic_purchase_save_supplier(p_kind text, p_code integer, p_name text,
  p_contact text, p_active boolean, p_create boolean)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'operator', business_private.actor());
  if p_create then
    insert into suppliers (kind, code, name, contact, active)
    values (p_kind, p_code, btrim(p_name), btrim(p_contact), p_active);
  else
    update suppliers set name = btrim(p_name), contact = btrim(p_contact), active = p_active
      where kind = p_kind and code = p_code;
    if not found then raise exception '対象の仕入先がありません。'; end if;
  end if;
  return jsonb_build_object('ok', true);
exception when unique_violation then
  raise exception '同じ区分・番号の仕入先が登録済みです。';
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
  target_year integer := extract(year from item.receipt_date)::int;
begin
  perform business_private.require_app('garlic_purchase', 'operator', actor_id);
  if item.id is null or target_year is null then raise exception '仕入日を指定してください。'; end if;

  -- Serialize serial-number allocation and retries for the same receipt year.
  perform pg_advisory_xact_lock(1095762503, target_year);
  select * into existing from receipts where id = item.id for update;
  if found then
    if existing.receipt_year <> target_year then
      raise exception '登録済み明細の仕入年は変更できません。';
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
  select * into supplier from suppliers where kind = item.supplier_kind and code = item.supplier_code for share;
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
    select coalesce(max(entry_no), 0) + 1 into item.entry_no from receipts where receipt_year = target_year;
    insert into receipts (id, receipt_date, entry_no, supplier_kind, supplier_code, supplier_name,
      company, grade, quantity, quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, updated_by)
    values (item.id, item.receipt_date, item.entry_no, item.supplier_kind, item.supplier_code, item.supplier_name,
      btrim(item.company), btrim(item.grade), item.quantity, item.quantity_unit, item.price_low, item.price_high, item.brix,
      item.purchase_value, item.statement_no, item.handler, actor_id)
    returning * into result;
  else
    update receipts set receipt_date = item.receipt_date, supplier_kind = item.supplier_kind, supplier_code = item.supplier_code,
      supplier_name = item.supplier_name, company = btrim(item.company), grade = btrim(item.grade), quantity = item.quantity,
      quantity_unit = item.quantity_unit, price_low = item.price_low, price_high = item.price_high, brix = item.brix,
      purchase_value = item.purchase_value, statement_no = item.statement_no, handler = item.handler,
      updated_by = actor_id, updated_at = clock_timestamp()
    where id = existing.id returning * into result;
  end if;
  return to_jsonb(result);
end $$;

revoke all on function public.garlic_purchase_list(integer),
  public.garlic_purchase_save_supplier(text, integer, text, text, boolean, boolean),
  public.garlic_purchase_save_receipt(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.garlic_purchase_list(integer),
  public.garlic_purchase_save_supplier(text, integer, text, text, boolean, boolean),
  public.garlic_purchase_save_receipt(jsonb, timestamptz) to anon, authenticated;

commit;
