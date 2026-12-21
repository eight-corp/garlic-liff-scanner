begin;

alter table business_private.users add column email_mfa_last_sent_at timestamptz;

create function public.business_email_mfa_send_target(p_challenge text, p_auth_user uuid, p_password_session uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare v_challenge business_private.email_mfa_challenges%rowtype;
  v_user business_private.users%rowtype; v_email text; v_now timestamptz:=clock_timestamp();
begin
  if coalesce(p_challenge,'')!~'^[a-f0-9]{64}$' then
    raise exception 'メール認証をやり直してください。' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(20260910,1);
  select * into v_challenge from business_private.email_mfa_challenges
    where challenge_hash=encode(extensions.digest(p_challenge,'sha256'),'hex') for update;
  if not found or v_challenge.expires_at<=v_now or v_challenge.attempts>=5
    or p_auth_user is distinct from v_challenge.auth_user_id
    or p_password_session is distinct from v_challenge.password_session_id then
    raise exception 'メール認証をやり直してください。' using errcode='42501';
  end if;
  select * into v_user from business_private.users where worker_id=v_challenge.worker_id for update;
  if not found or not v_user.enabled or v_user.mfa_method<>'email' or v_user.mfa_reset_pending
    or not business_private.auth_session_method(p_auth_user,p_password_session,'password',v_user.mfa_method_changed_at) then
    raise exception 'メール認証をやり直してください。' using errcode='42501';
  end if;
  v_email:=case when v_user.pending_auth_user_id=p_auth_user then v_user.pending_login_email
    when v_user.auth_user_id=p_auth_user then v_user.login_email end;
  if v_email is null or not exists(select 1 from auth.users where id=p_auth_user
    and email_confirmed_at is not null and lower(email)=v_email) then
    raise exception '登録メールアドレスを確認してください。' using errcode='42501';
  end if;
  if v_user.email_mfa_last_sent_at>v_now-interval '1 minute' then
    raise exception '認証メールの再送は1分後にお試しください。' using errcode='P0001';
  end if;
  update business_private.users set email_mfa_last_sent_at=v_now where worker_id=v_user.worker_id;
  return jsonb_build_object('email',v_email,'authUserId',p_auth_user);
end; $$;

revoke all on function public.business_email_mfa_send_target(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.business_email_mfa_send_target(text,uuid,uuid) to service_role;

commit;
