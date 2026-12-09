
begin;

with new_app as (
  insert into business_private.apps (app_id, app_name, migrated, display_order)
  values ('garlic_purchase', 'にんにく仕入管理', true, 9)
  on conflict (app_id) do nothing
  returning app_id
)
insert into business_private.permissions (worker_id, app_id, role)
select u.worker_id, a.app_id, 'admin'
from new_app a cross join business_private.users u
where u.enabled and u.system_admin and u.pin_hash is not null
on conflict (worker_id, app_id) do nothing;

create schema if not exists garlic_purchase_private;
revoke all on schema garlic_purchase_private from public, anon, authenticated;

create table if not exists garlic_purchase_private.suppliers (
  kind text not null check (kind in ('農家', '業者')),
  code integer not null check (code between 1 and case when kind = '農家' then 999 else 99 end),
  name text not null check (length(btrim(name, ' 　')) between 1 and 100),
  contact text not null default '',
  active boolean not null default true,
  primary key (kind, code)
);

create table if not exists garlic_purchase_private.receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_date date not null check (receipt_date between date '2019-05-01' and date '2117-12-31'),
  harvest_year int not null check (harvest_year between 2019 and 2117),
  entry_no int not null check (entry_no > 0),
  supplier_kind text not null,
  supplier_code int not null,
  supplier_name text not null,
  management_no text generated always as (
    case when supplier_kind = '農家' then
      ((harvest_year - 2018) % 10)::text || lpad(supplier_code::text, 3, '0')
    else
      ((harvest_year - 2018) % 10)::text ||
      lpad(extract(month from receipt_date)::int::text, 2, '0') ||
      lpad(extract(day from receipt_date)::int::text, 2, '0') ||
      lpad(supplier_code::text, 2, '0')
    end
  ) stored,
  company text not null check (length(btrim(company)) between 1 and 40),
  grade text not null check (length(btrim(grade)) between 1 and 100),
  quantity numeric check (quantity > 0 and quantity < 1000000000),
  quantity_unit text not null default '',
  price_low numeric check (price_low >= 0 and price_low < 1000000000),
  price_high numeric check (price_high is null or (price_low is not null and price_high >= price_low and price_high < 1000000000)),
  brix numeric check (brix >= 0 and brix <= 100),
  purchase_value numeric check (purchase_value >= 0 and purchase_value < 1000000000),
  statement_no text not null default '',
  handler text not null default '',
  mark text not null default '' check (mark in ('', '白', '黒', 'むき')),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by text,
  foreign key (supplier_kind, supplier_code) references garlic_purchase_private.suppliers (kind, code),
  unique (harvest_year, entry_no)
);

create table if not exists garlic_purchase_private.masters (
  kind text not null check (kind in ('handler', 'grade')),
  name text not null check (length(btrim(name, ' 　')) between 1 and 100),
  active boolean not null default true,
  primary key (kind, name)
);

revoke all on all tables in schema garlic_purchase_private from public, anon, authenticated;

create or replace function public.garlic_purchase_list(p_year integer)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return jsonb_build_object(
    'masters', (select coalesce(jsonb_agg(to_jsonb(m) order by m.kind, m.name), '[]') from masters m),
    'suppliers', (select coalesce(jsonb_agg(to_jsonb(s) order by s.kind, s.code), '[]') from suppliers s),
    'years', (select coalesce(jsonb_agg(y.harvest_year order by y.harvest_year desc), '[]')
      from (select distinct harvest_year from receipts) y),
    'receipts', (select coalesce(jsonb_agg(to_jsonb(r) order by r.entry_no desc), '[]')
      from receipts r where r.harvest_year = p_year)
  );
end $$;

create or replace function public.garlic_purchase_save_supplier(p_kind text, p_code integer, p_name text,
  p_contact text, p_active boolean, p_create boolean)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'operator', business_private.actor());
  if p_kind is distinct from '農家' then raise exception '生産者を指定してください。'; end if;
  if p_create then
    insert into suppliers (kind, code, name, contact, active)
    values ('農家', p_code, btrim(p_name, ' 　'), btrim(p_contact), p_active);
  else
    update suppliers set name = btrim(p_name, ' 　'), contact = btrim(p_contact), active = p_active
      where kind = p_kind and code = p_code;
    if not found then raise exception '対象の仕入先がありません。'; end if;
  end if;
  return jsonb_build_object('ok', true);
exception when unique_violation then
  raise exception '同じ区分・番号の仕入先が登録済みです。';
end $$;

create or replace function public.garlic_purchase_save_master(
  p_kind text, p_previous text, p_name text, p_active boolean
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'admin', business_private.actor());
  if p_previous is null then
    insert into masters (kind, name, active) values (p_kind, btrim(p_name, ' 　'), p_active);
  else
    update masters set name = btrim(p_name, ' 　'), active = p_active where kind = p_kind and name = p_previous;
    if not found then raise exception '対象のマスター項目がありません。'; end if;
  end if;
  return jsonb_build_object('ok', true);
exception when unique_violation then
  raise exception '同じ名前が登録済みです。';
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

revoke all on function public.garlic_purchase_list(integer),
  public.garlic_purchase_save_supplier(text, integer, text, text, boolean, boolean),
  public.garlic_purchase_save_master(text, text, text, boolean),
  public.garlic_purchase_save_receipt(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.garlic_purchase_list(integer),
  public.garlic_purchase_save_supplier(text, integer, text, text, boolean, boolean),
  public.garlic_purchase_save_master(text, text, text, boolean),
  public.garlic_purchase_save_receipt(jsonb, timestamptz) to anon, authenticated;

commit;
