-- Apply after share-garlic-producer-master.sql.
begin;

create or replace function public.save_fridge_vendor(
  p_code integer, p_name text, p_active boolean, p_create boolean, p_version timestamptz
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  producer_key text := lpad(p_code::text, 2, '0');
  clean_name text := btrim(p_name, ' 　');
begin
  perform business_private.require_app('garlic_fridge', 'admin', business_private.actor());
  if p_code is null or p_code not between 1 and 99 then raise exception '番号の下2桁は01～99で入力してください。'; end if;
  if clean_name is null or length(clean_name) not between 1 and 100 then raise exception '業者名を入力してください。'; end if;

  if p_create then
    insert into public.producers (producer_source, producer_no, producer_name, active)
      values ('D', producer_key, clean_name, p_active);
  else
    update public.producers set producer_name = clean_name, active = p_active
    where producer_source = 'D' and producer_no = producer_key and updated_at = p_version;
    if not found then raise exception '一覧を更新してからもう一度編集してください。'; end if;
  end if;
  return jsonb_build_object('ok', true);
exception when unique_violation then
  raise exception '同じ番号の業者が登録済みです。';
end $$;

create or replace function public.delete_fridge_producer(
  p_source text, p_no text, p_version timestamptz
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  perform business_private.require_app('garlic_fridge', 'admin', business_private.actor());
  if p_version is null or p_no is null or p_source is null
    or not ((p_source = 'A' and p_no ~ '^[0-9]{3}$') or (p_source = 'D' and p_no ~ '^[0-9]{2}$')) then
    raise exception '削除する番号を指定してください。';
  end if;

  -- Pallet producer references contain a date prefix and are stored as text.
  -- Prevent a pallet write between the reference check and deletion.
  lock table public.pallet_details in share mode;
  perform 1 from public.producers
    where producer_source = p_source and producer_no = p_no and updated_at = p_version for update;
  if not found then raise exception '一覧を更新してからもう一度操作してください。'; end if;

  if exists (
    select 1 from public.pallet_details d
    cross join lateral (select regexp_replace(d.producer_no, '[^0-9]', '', 'g') as digits) n
    where case
      when p_source = 'D' then length(n.digits) >= 7 and right(n.digits, 2) = p_no
      when length(n.digits) between 1 and 6 then lpad(right(n.digits, 3), 3, '0') = p_no
      else false
    end
  ) then
    raise exception 'パレットに登録済みの番号です。編集画面で「利用停止」にしてください。';
  end if;

  delete from public.producers where producer_source = p_source and producer_no = p_no;
  return jsonb_build_object('ok', true);
exception when foreign_key_violation then
  raise exception '仕入カードに登録済みの番号です。編集画面で「利用停止」にしてください。';
end $$;

revoke all on function public.save_fridge_vendor(integer, text, boolean, boolean, timestamptz),
  public.delete_fridge_producer(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.save_fridge_vendor(integer, text, boolean, boolean, timestamptz),
  public.delete_fridge_producer(text, text, timestamptz) to anon, authenticated;
commit;
