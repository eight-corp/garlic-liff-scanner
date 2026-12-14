begin;
set local lock_timeout = '5s';

-- The viewer check depends on the request session, not on any inventory row.
alter policy business_read on public.pallet_details
  using ((select public.business_can('garlic_fridge', 'viewer')));
alter policy business_read on public.pallets
  using ((select public.business_can('garlic_fridge', 'viewer')));
alter policy business_read on public.locations
  using ((select public.business_can('garlic_fridge', 'viewer')));
alter policy business_read on public.placements
  using ((select public.business_can('garlic_fridge', 'viewer')));

commit;
