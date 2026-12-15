begin;
set local lock_timeout = '5s';

alter table garlic_purchase_private.receipts
  add column if not exists active boolean not null default true;

create or replace function public.garlic_purchase_set_receipt_active(
  p_id uuid, p_active boolean, p_version timestamptz
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  actor_id text := business_private.actor();
  saved garlic_purchase_private.receipts;
begin
  perform business_private.require_app('garlic_purchase', 'operator', actor_id);
  if p_active is null then
    raise exception '仕入明細の状態を指定してください。';
  end if;
  update garlic_purchase_private.receipts
  set active = p_active, updated_at = clock_timestamp(), updated_by = actor_id
  where id = p_id and updated_at = p_version
  returning * into saved;
  if not found then
    raise exception '仕入明細が更新されています。一覧を再表示してください。';
  end if;
  return jsonb_build_object('active', saved.active, 'updated_at', saved.updated_at);
end $$;

revoke all on function public.garlic_purchase_set_receipt_active(uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.garlic_purchase_set_receipt_active(uuid, boolean, timestamptz) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
