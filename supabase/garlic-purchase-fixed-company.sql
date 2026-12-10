-- Apply after garlic-purchase-multiple-marks.sql.
begin;

alter table garlic_purchase_private.receipts alter column company set default 'エイト';

create or replace function garlic_purchase_private.set_fixed_company()
returns trigger language plpgsql
set search_path = pg_catalog
as $$
begin
  new.company := 'エイト';
  return new;
end $$;

revoke all on function garlic_purchase_private.set_fixed_company() from public, anon, authenticated;
drop trigger if exists receipts_set_fixed_company on garlic_purchase_private.receipts;
create trigger receipts_set_fixed_company
before insert or update of company on garlic_purchase_private.receipts
for each row execute function garlic_purchase_private.set_fixed_company();
commit;
