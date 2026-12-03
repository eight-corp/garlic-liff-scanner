-- For an existing fridge installation using common authentication.
begin;
set local lock_timeout = '5s';

-- Keep the installed implementation, privileges and public auth wrapper intact.
do $$
declare
  v_definition text := pg_get_functiondef('business_private.save_coolers(text,jsonb)'::regprocedure);
  v_previous text := 'if v_max_levels < 1 or v_max_levels > 3 then';
  v_next text := 'if v_max_levels < 1 or v_max_levels > 5 then';
  v_previous_message text := '最大段数は1〜3で入力してください: %';
  v_next_message text := '最大段数は1〜5で入力してください: %';
  v_declare_anchor text := '  v_active boolean;';
  v_history_anchor text := '  perform public.write_history(v_worker, ''マスタ設定'', '''', '''', '''', ''冷蔵庫マスタを保存しました。'', '''');';
  v_location_sync text := $sync$
  -- Create newly added levels in order, inheriting each layout from the level below.
  for v_level in 1..5
  loop
    insert into public.locations (
      location_id, cooler_id, level_no, row_no, col_no,
      display_name, usable, note
    )
    select
      t.cooler_id || '-' || v_level || '-R' || lpad(r.row_no::text, 2, '0') || '-C' || lpad(c.col_no::text, 2, '0'),
      t.cooler_id,
      v_level,
      r.row_no,
      c.col_no,
      'R' || lpad(r.row_no::text, 2, '0') || '-C' || lpad(c.col_no::text, 2, '0'),
      coalesce(lower_location.usable, false),
      coalesce(lower_location.note, '保管場所マスタ未設定')
    from tmp_save_coolers t
    cross join lateral generate_series(1, t.row_count) as r(row_no)
    cross join lateral generate_series(1, t.col_count) as c(col_no)
    left join public.locations lower_location
      on lower_location.cooler_id = t.cooler_id
     and lower_location.level_no = v_level - 1
     and lower_location.row_no = r.row_no
     and lower_location.col_no = c.col_no
    where v_level <= t.max_levels
    on conflict (location_id) do nothing;
  end loop;
$sync$;
  v_changed boolean := false;
begin
  if strpos(v_definition, v_previous) > 0 and strpos(v_definition, v_previous_message) > 0 then
    v_definition := replace(replace(v_definition, v_previous, v_next), v_previous_message, v_next_message);
    v_changed := true;
  elsif strpos(v_definition, v_next) = 0 or strpos(v_definition, v_next_message) = 0 then
    raise exception 'Unexpected save_coolers validation; check the installed definition.';
  end if;

  if strpos(v_definition, 'for v_level in 1..5') = 0 then
    if strpos(v_definition, v_declare_anchor) = 0 or strpos(v_definition, v_history_anchor) = 0 then
      raise exception 'Unexpected save_coolers structure; check the installed definition.';
    end if;
    v_definition := replace(v_definition, v_declare_anchor, v_declare_anchor || E'\n  v_level integer;');
    v_definition := replace(v_definition, v_history_anchor, v_location_sync || E'\n' || v_history_anchor);
    v_changed := true;
  end if;

  if v_changed then
    execute v_definition;
  end if;
end;
$$;

-- Re-saving is not required: backfill missing levels for coolers that were
-- already expanded before this migration was applied.
do $$
declare
  v_level integer;
begin
  for v_level in 1..5
  loop
    insert into public.locations (
      location_id, cooler_id, level_no, row_no, col_no,
      display_name, usable, note
    )
    select
      cr.cooler_id || '-' || v_level || '-R' || lpad(r.row_no::text, 2, '0') || '-C' || lpad(c.col_no::text, 2, '0'),
      cr.cooler_id,
      v_level,
      r.row_no,
      c.col_no,
      'R' || lpad(r.row_no::text, 2, '0') || '-C' || lpad(c.col_no::text, 2, '0'),
      coalesce(lower_location.usable, false),
      coalesce(lower_location.note, '保管場所マスタ未設定')
    from public.coolers cr
    cross join lateral generate_series(1, cr.row_count) as r(row_no)
    cross join lateral generate_series(1, cr.col_count) as c(col_no)
    left join public.locations lower_location
      on lower_location.cooler_id = cr.cooler_id
     and lower_location.level_no = v_level - 1
     and lower_location.row_no = r.row_no
     and lower_location.col_no = c.col_no
    where v_level <= cr.max_levels
    on conflict (location_id) do nothing;
  end loop;
end;
$$;

alter table public.coolers
  drop constraint coolers_max_levels_check,
  add constraint coolers_max_levels_check check (max_levels between 1 and 5);

alter table public.locations
  drop constraint locations_level_no_check,
  add constraint locations_level_no_check check (level_no between 1 and 5);

commit;
