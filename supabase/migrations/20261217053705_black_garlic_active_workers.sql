begin;

create or replace function public.black_garlic_active_workers()
returns jsonb language plpgsql stable security definer
set search_path=pg_catalog
as $$
begin
  if not public.business_can('black_garlic','operator') then
    raise exception 'Common login and application permission are required.' using errcode='42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('workerId',w.worker_id,'workerName',w.worker_name)
      order by w.display_order,w.worker_id)
    from public.workers w
    join business_private.users u using(worker_id)
    join business_private.permissions p using(worker_id)
    where u.enabled and p.app_id='black_garlic'
  ),'[]'::jsonb);
end;
$$;

revoke all on function public.black_garlic_active_workers() from public,anon,authenticated;
grant execute on function public.black_garlic_active_workers() to anon,authenticated;

create or replace function business_private.black_garlic_write_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, business_private
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '');
begin
  if v_role in ('anon', 'authenticated') then
    if not public.business_can('black_garlic', TG_ARGV[0]) then
      raise exception 'Common login and application permission are required.' using errcode = '42501';
    end if;
    if TG_TABLE_NAME in ('black_garlic_entries', 'black_garlic_storage_entries')
       and TG_OP in ('INSERT', 'UPDATE') then
      -- Preserve an existing assignment even if that worker is no longer eligible.
      if TG_OP = 'INSERT' or new.worker_id is distinct from old.worker_id then
        if not exists (
          select 1 from jsonb_array_elements(public.black_garlic_active_workers()) candidate
          where candidate->>'workerId' = new.worker_id
        ) then
          raise exception 'この作業者は現在選択できません。一覧を更新して選び直してください。' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;
  return case when TG_OP = 'DELETE' then old else new end;
end;
$$;

revoke all on function business_private.black_garlic_write_guard() from public, anon, authenticated;

notify pgrst,'reload schema';
commit;
