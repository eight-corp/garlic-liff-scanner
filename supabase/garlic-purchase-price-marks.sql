begin;

create table if not exists garlic_purchase_private.price_mark_rules (
  id uuid primary key default gen_random_uuid(),
  threshold numeric not null check (threshold between 0 and 999999999),
  mark text not null check (char_length(mark) = 1 and mark !~ '[[:space:][:cntrl:]]'),
  condition text not null check (condition in ('above', 'below', 'disabled')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table garlic_purchase_private.price_mark_rules enable row level security;
revoke all on garlic_purchase_private.price_mark_rules from public, anon, authenticated;

create or replace function public.garlic_purchase_list_price_marks()
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
begin
  perform business_private.require_app('garlic_purchase', 'viewer', business_private.actor());
  return coalesce((
    select jsonb_agg(to_jsonb(rule) order by rule.created_at, rule.id) from price_mark_rules rule
  ), '[]'::jsonb);
end $$;

create or replace function public.garlic_purchase_save_price_mark(
  p_id uuid, p_version timestamptz, p_threshold numeric, p_mark text, p_condition text
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, garlic_purchase_private
as $$
declare
  saved price_mark_rules;
  clean_mark text := normalize(btrim(p_mark), NFC);
begin
  perform business_private.require_app('garlic_purchase', 'admin', business_private.actor());
  if p_threshold is null or not (p_threshold between 0 and 999999999) then
    raise exception '設定価格は0から999999999の範囲で入力してください。';
  end if;
  if clean_mark is null or char_length(clean_mark) <> 1 or clean_mark ~ '[[:space:][:cntrl:]]' then
    raise exception 'マークは1文字で入力してください。';
  end if;
  if p_condition is null or p_condition not in ('above', 'below', 'disabled') then
    raise exception '表示条件を選択してください。';
  end if;
  if p_id is null then
    insert into price_mark_rules (threshold, mark, condition)
    values (p_threshold, clean_mark, p_condition)
    returning * into saved;
  else
    update price_mark_rules
    set threshold = p_threshold, mark = clean_mark, condition = p_condition, updated_at = clock_timestamp()
    where id = p_id and updated_at = p_version
    returning * into saved;
    if not found then
      raise exception '設定が変更されています。規格一覧を開き直してください。';
    end if;
  end if;
  return to_jsonb(saved);
end $$;

revoke all on function public.garlic_purchase_list_price_marks() from public, anon, authenticated;
revoke all on function public.garlic_purchase_save_price_mark(uuid, timestamptz, numeric, text, text) from public, anon, authenticated;
grant execute on function public.garlic_purchase_list_price_marks() to anon, authenticated;
grant execute on function public.garlic_purchase_save_price_mark(uuid, timestamptz, numeric, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
