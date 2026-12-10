-- Apply after share-garlic-producer-master.sql.
begin;

alter table garlic_purchase_private.receipts
  add column if not exists handler_worker_id text references public.workers(worker_id) on delete set null;

-- Match the login scopes in menu.js, using the same per-app eligibility checks.
create or replace view garlic_purchase_private.menu_login_handlers as
select distinct u."workerId" as worker_id, u."workerName" as worker_name
from (values ('management'), ('garlic_fridge'), ('black_garlic'), ('black_garlic_shipping'),
  ('garlic_drying'), ('frozen_ingredients'), ('purchase_statements'), ('rice_shipping'), ('garlic_purchase')) as scope(app_id)
cross join lateral jsonb_to_recordset(public.business_login_users(scope.app_id))
  as u("workerId" text, "workerName" text);

revoke all on garlic_purchase_private.menu_login_handlers from public, anon, authenticated;

create or replace function public.garlic_purchase_list(p_year integer)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return jsonb_build_object(
    'masters', (select coalesce(jsonb_agg(to_jsonb(m) order by m.name), '[]') from masters m where m.kind = 'grade'),
    'handlers', (select coalesce(jsonb_agg(jsonb_build_object('workerId', w.worker_id, 'workerName', w.worker_name)
      order by w.display_order, w.worker_id), '[]')
      from menu_login_handlers h join public.workers w using (worker_id)),
    'suppliers', (select coalesce(jsonb_agg(to_jsonb(s) order by s.kind, s.code), '[]') from supplier_master s),
    'years', (select coalesce(jsonb_agg(y.harvest_year order by y.harvest_year desc), '[]')
      from (select distinct harvest_year from receipts) y),
    'receipts', (select coalesce(jsonb_agg(to_jsonb(r) order by r.entry_no desc), '[]')
      from receipts r where r.harvest_year = p_year)
  );
end $$;

create or replace function public.garlic_purchase_save_master(
  p_kind text, p_previous text, p_name text, p_active boolean
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'admin', business_private.actor());
  if p_kind is distinct from 'grade' then raise exception '設定できるマスターは規格のみです。'; end if;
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
      company, grade, quantity, quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, handler_worker_id, mark, updated_by)
    values (item.id, item.receipt_date, target_year, item.entry_no, item.supplier_kind, item.supplier_code, item.supplier_name,
      btrim(item.company), btrim(item.grade), null, '', item.price_low, item.price_high, item.brix,
      null, '', item.handler, item.handler_worker_id, coalesce(item.mark, ''), actor_id)
    returning * into result;
  else
    update receipts set receipt_date = item.receipt_date, supplier_kind = item.supplier_kind, supplier_code = item.supplier_code,
      supplier_name = item.supplier_name, company = btrim(item.company), grade = btrim(item.grade),
      price_low = item.price_low, price_high = item.price_high, brix = item.brix,
      handler = item.handler, handler_worker_id = item.handler_worker_id, mark = coalesce(item.mark, ''),
      updated_by = actor_id, updated_at = clock_timestamp()
    where id = existing.id returning * into result;
  end if;
  return to_jsonb(result);
end $$;

commit;
