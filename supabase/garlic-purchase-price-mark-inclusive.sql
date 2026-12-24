begin;

alter table garlic_purchase_private.price_mark_rules
  drop constraint price_mark_rules_condition_check,
  add constraint price_mark_rules_condition_check
    check (condition in ('above', 'at_least', 'at_most', 'below', 'disabled'));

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
  if p_condition is null or p_condition not in ('above', 'at_least', 'at_most', 'below', 'disabled') then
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

commit;
