begin;

create or replace function public.business_admin_set_login_email(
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
  if v_user.migrated_at is not null then
    raise exception '新しいログインに切り替え済みのため、この画面ではメールアドレスを変更できません。';
  end if;
  begin
    -- Unlink the pending identity in the same transaction as the email correction.
    update business_private.users
      set login_email=v_email,auth_user_id=null,updated_at=clock_timestamp()
      where worker_id=p_worker_id;
  exception when unique_violation then
    raise exception 'このメールアドレスは別のユーザーに登録されています。';
  end;
  insert into business_private.audit(actor_id,action,target_id)
    values(v_actor,'login_email_updated',p_worker_id);
  if v_user.auth_user_id is not null then
    insert into business_private.audit(actor_id,action,target_id)
      values(v_actor,'mfa_invite_cancelled',p_worker_id);
  end if;
  return v_email;
end; $$;

commit;
