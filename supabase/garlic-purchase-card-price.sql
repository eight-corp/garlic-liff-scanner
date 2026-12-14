begin;

create or replace function public.garlic_purchase_card_price(p_id uuid)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return (
    select jsonb_build_object(
      'supplier_name', r.supplier_name, 'management_no', r.management_no,
      'receipt_date', r.receipt_date, 'price_low', r.price_low, 'price_high', r.price_high)
    from garlic_purchase_private.receipts r
    where r.id = p_id
  );
end $$;

revoke all on function public.garlic_purchase_card_price(uuid) from public, anon, authenticated;
grant execute on function public.garlic_purchase_card_price(uuid) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
