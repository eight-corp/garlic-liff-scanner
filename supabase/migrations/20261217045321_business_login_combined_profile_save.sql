begin;

create function public.business_admin_save_user_profile(
  p_worker_id text,p_worker_name text,p_enabled boolean,p_permissions jsonb,p_new_pin text,
  p_login_email text,p_expected_login_email text,p_is_new boolean
)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_result jsonb;
begin
  perform business_private.require_admin();
  -- Take the same lock as the existing profile writer before locking any user row.
  perform pg_advisory_xact_lock(20260910,1);
  if p_is_new then
    if exists(select 1 from business_private.users where worker_id=p_worker_id) then
      raise exception 'このユーザーIDは既に使われています。';
    end if;
    v_result:=public.business_admin_save(p_worker_id,p_worker_name,p_enabled,p_permissions,p_new_pin);
    perform public.business_admin_set_login_email(p_worker_id,p_login_email,null);
    return v_result;
  end if;
  perform public.business_admin_set_login_email(p_worker_id,p_login_email,p_expected_login_email);
  return public.business_admin_save(p_worker_id,p_worker_name,p_enabled,p_permissions,p_new_pin);
end; $$;

create or replace function public.business_admin_save_user_profile(
  p_worker_id text,p_worker_name text,p_enabled boolean,p_permissions jsonb,p_new_pin text,
  p_login_email text,p_expected_login_email text
)
returns jsonb language sql security definer set search_path=pg_catalog as $$
  select public.business_admin_save_user_profile(
    p_worker_id,p_worker_name,p_enabled,p_permissions,p_new_pin,p_login_email,p_expected_login_email,false
  );
$$;

revoke all on function public.business_admin_save_user_profile(text,text,boolean,jsonb,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.business_admin_save_user_profile(text,text,boolean,jsonb,text,text,text,boolean) to anon,authenticated;
notify pgrst,'reload schema';
commit;
