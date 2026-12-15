begin;
set local lock_timeout = '5s';

lock table garlic_purchase_private.receipts in share row exclusive mode;

create table if not exists garlic_purchase_private.receipt_card_numbers (
  harvest_year integer not null,
  entry_no integer not null,
  receipt_id uuid not null references garlic_purchase_private.receipts(id) on delete cascade,
  primary key (harvest_year, entry_no)
);
create index if not exists receipt_card_numbers_receipt_id_idx
  on garlic_purchase_private.receipt_card_numbers (receipt_id);
alter table garlic_purchase_private.receipt_card_numbers enable row level security;
revoke all on table garlic_purchase_private.receipt_card_numbers from public, anon, authenticated;

insert into garlic_purchase_private.receipt_card_numbers (harvest_year, entry_no, receipt_id)
select harvest_year, entry_no, id from garlic_purchase_private.receipts
on conflict (harvest_year, entry_no) do nothing;

create or replace function garlic_purchase_private.record_receipt_card_number()
returns trigger language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'UPDATE' and (old.harvest_year, old.entry_no) = (new.harvest_year, new.entry_no) then
    return null;
  end if;
  insert into garlic_purchase_private.receipt_card_numbers as printed (harvest_year, entry_no, receipt_id)
  values (new.harvest_year, new.entry_no, new.id)
  on conflict (harvest_year, entry_no) do update set receipt_id = excluded.receipt_id
  where printed.receipt_id = excluded.receipt_id;
  if not found then
    raise exception 'この産年のNo.は別の仕入明細に割り当て済みです。';
  end if;
  return null;
end $$;

revoke all on function garlic_purchase_private.record_receipt_card_number() from public, anon, authenticated;
drop trigger if exists receipt_card_numbers_record on garlic_purchase_private.receipts;
create trigger receipt_card_numbers_record
after insert or update of harvest_year, entry_no on garlic_purchase_private.receipts
for each row execute function garlic_purchase_private.record_receipt_card_number();

create or replace function public.garlic_purchase_card_price(p_id uuid)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return (
    select jsonb_build_object(
      'supplier_name', r.supplier_name, 'supplier_kind', r.supplier_kind,
      'supplier_code', r.supplier_code, 'management_no', r.management_no,
      'receipt_date', r.receipt_date, 'grade', r.grade, 'brix', r.brix, 'marks', r.marks,
      'price_low', r.price_low, 'price_high', r.price_high,
      'return_containers', r.return_containers, 'handler', r.handler)
    from garlic_purchase_private.receipts r
    where r.id = p_id and r.active
  );
end $$;

revoke all on function public.garlic_purchase_card_price(uuid) from public, anon, authenticated;
grant execute on function public.garlic_purchase_card_price(uuid) to anon, authenticated;

create or replace function public.garlic_purchase_card_price_by_number(p_year integer, p_no integer)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return public.garlic_purchase_card_price((
    select receipt_id from garlic_purchase_private.receipt_card_numbers
    where harvest_year = p_year and entry_no = p_no
  ));
end $$;

revoke all on function public.garlic_purchase_card_price_by_number(integer, integer) from public, anon, authenticated;
grant execute on function public.garlic_purchase_card_price_by_number(integer, integer) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
