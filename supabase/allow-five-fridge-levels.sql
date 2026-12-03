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
begin
  if strpos(v_definition, v_previous) > 0 and strpos(v_definition, v_previous_message) > 0 then
    execute replace(replace(v_definition, v_previous, v_next), v_previous_message, v_next_message);
  elsif strpos(v_definition, v_next) = 0 or strpos(v_definition, v_next_message) = 0 then
    raise exception 'Unexpected save_coolers validation; check the installed definition.';
  end if;
end;
$$;

alter table public.coolers
  drop constraint coolers_max_levels_check,
  add constraint coolers_max_levels_check check (max_levels between 1 and 5);

alter table public.locations
  drop constraint locations_level_no_check,
  add constraint locations_level_no_check check (level_no between 1 and 5);

commit;
