-- Apply after garlic-purchase-login-handlers.sql.
begin;

alter table garlic_purchase_private.masters add column if not exists display_order integer;

-- Keep the previous alphabetical order for grades already registered.
with grades as (
  select name, row_number() over (order by display_order nulls last, name)::int as position
  from garlic_purchase_private.masters where kind = 'grade'
)
update garlic_purchase_private.masters m set display_order = grades.position
from grades where m.kind = 'grade' and m.name = grades.name;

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
  clean_name text := case when p_name = p_previous then p_previous else btrim(p_name, ' 　' || chr(9) || chr(10) || chr(13)) end;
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

revoke all on function public.garlic_purchase_save_grade(text, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.garlic_purchase_save_grade(text, text, boolean, integer) to anon, authenticated;

-- Keep already-open clients working during the Pages deployment.
create or replace function public.garlic_purchase_save_master(p_kind text, p_previous text, p_name text, p_active boolean)
returns jsonb language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if p_kind is distinct from 'grade' then raise exception '設定できるマスターは規格のみです。'; end if;
  return public.garlic_purchase_save_grade(p_previous, p_name, p_active, null);
end $$;

create or replace function public.garlic_purchase_list(p_year integer)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return jsonb_build_object(
    'masters', (select coalesce(jsonb_agg(to_jsonb(m) order by m.display_order, m.name), '[]') from masters m where m.kind = 'grade'),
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

commit;
