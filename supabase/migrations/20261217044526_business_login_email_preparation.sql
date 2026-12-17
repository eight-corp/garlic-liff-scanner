begin;

alter table business_private.users add column if not exists login_email text;
create unique index if not exists business_users_login_email
  on business_private.users(lower(login_email)) where login_email is not null;

create function public.business_admin_login_emails()
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform business_private.require_admin();
  return coalesce((
    select jsonb_object_agg(u.worker_id,u.login_email)
    from business_private.users u where u.login_email is not null
  ),'{}'::jsonb);
end; $$;

create function public.business_admin_set_login_email(
  p_worker_id text,p_login_email text,p_expected_login_email text
)
returns text language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_actor text:=business_private.require_admin();
  v_user business_private.users%rowtype;
  v_email text:=nullif(lower(btrim(p_login_email)),'');
begin
  if v_email is not null and (length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then
    raise exception 'メールアドレスの形式を確認してください。';
  end if;
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if not found then raise exception '対象ユーザーが見つかりません。'; end if;
  if v_user.login_email is not distinct from v_email then return v_email; end if;
  if v_user.login_email is distinct from nullif(p_expected_login_email,'') then
    raise exception '別の管理者がメールアドレスを更新しました。再読み込みしてください。';
  end if;
  -- The MFA migration binds invitations to this address. Keep this early endpoint safe after rollout.
  if to_jsonb(v_user)->>'auth_user_id' is not null then
    raise exception '招待済みのメールアドレスは変更できません。';
  end if;
  begin
    update business_private.users set login_email=v_email,updated_at=clock_timestamp() where worker_id=p_worker_id;
  exception when unique_violation then
    raise exception 'このメールアドレスは別のユーザーに登録されています。';
  end;
  insert into business_private.audit(actor_id,action,target_id)
    values(v_actor,'login_email_updated',p_worker_id);
  return v_email;
end; $$;

create function public.business_admin_save_user_profile(
  p_worker_id text,p_worker_name text,p_enabled boolean,p_permissions jsonb,p_new_pin text,
  p_login_email text,p_expected_login_email text
)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform public.business_admin_set_login_email(p_worker_id,p_login_email,p_expected_login_email);
  return public.business_admin_save(p_worker_id,p_worker_name,p_enabled,p_permissions,p_new_pin);
end; $$;

revoke all on function public.business_admin_login_emails(),
  public.business_admin_set_login_email(text,text,text),
  public.business_admin_save_user_profile(text,text,boolean,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.business_admin_login_emails(),
  public.business_admin_set_login_email(text,text,text),
  public.business_admin_save_user_profile(text,text,boolean,jsonb,text,text,text) to anon,authenticated;
notify pgrst,'reload schema';
commit;
