begin;

alter table business_private.users
  add column mfa_method text not null default 'totp' check (mfa_method in ('totp','email')),
  add column mfa_method_changed_at timestamptz;
alter table business_private.sessions
  add column mfa_method text not null default 'totp' check (mfa_method in ('totp','email'));

create table business_private.email_mfa_challenges (
  challenge_hash text primary key,
  worker_id text not null references business_private.users(worker_id) on delete cascade,
  auth_user_id uuid not null,
  password_session_id uuid not null unique,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5)
);
alter table business_private.email_mfa_challenges enable row level security;
revoke all on business_private.email_mfa_challenges from public,anon,authenticated;

create function business_private.auth_session_method(p_user uuid,p_session uuid,p_method text,p_since timestamptz)
returns boolean language sql stable set search_path=pg_catalog as $$
  select exists(select 1 from auth.sessions s join auth.mfa_amr_claims a on a.session_id=s.id
    where s.id=p_session and s.user_id=p_user and a.authentication_method=p_method
      and (s.not_after is null or s.not_after>now())
      and (p_since is null or s.created_at>=p_since));
$$;
revoke all on function business_private.auth_session_method(uuid,uuid,text,timestamptz) from public,anon,authenticated;

create or replace function business_private.actor(p_bootstrap boolean default false)
returns text language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare v_token text; v_actor text;
begin
  v_token:=coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-business-session','');
  if length(v_token)<>64 then return null; end if;
  select s.worker_id into v_actor from business_private.sessions s
  join business_private.users u using(worker_id)
  join public.workers w using(worker_id)
  where s.token_hash=encode(extensions.digest(v_token,'sha256'),'hex')
    and s.expires_at>now() and s.bootstrap=p_bootstrap and u.enabled
    and ((not u.modern_only and s.auth_session_id is null) or
      (not p_bootstrap and not u.mfa_reset_pending and s.mfa_method=u.mfa_method and
        ((u.mfa_method='totp' and business_private.verified_totp_session(u.auth_user_id,s.auth_session_id,u.mfa_reset_at)) or
          (u.mfa_method='email' and business_private.auth_session_method(u.auth_user_id,s.auth_session_id,'otp',u.mfa_method_changed_at)))));
  return v_actor;
end; $$;

create or replace function public.business_admin_data()
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private as $$
begin
  perform business_private.require_admin();
  return jsonb_build_object('ok',true,'apps',(select jsonb_agg(to_jsonb(a) order by display_order) from business_private.apps a),
    'users',(select jsonb_agg(jsonb_build_object('workerId',w.worker_id,'workerName',w.worker_name,
    'enabled',u.enabled,'systemAdmin',u.system_admin,'pinSet',u.pin_hash is not null and not u.modern_only,
    'loginEmail',u.login_email,'pendingLoginEmail',u.pending_login_email,'pendingAuthLinked',u.pending_auth_user_id is not null,'authLinked',u.auth_user_id is not null,'modernOnly',u.modern_only,
    'migrated',u.migrated_at is not null,'resetPending',u.mfa_reset_pending,'mfaMethod',u.mfa_method,
    'permissions',coalesce((select jsonb_object_agg(p.app_id,p.role) from business_private.permissions p where p.worker_id=w.worker_id),'{}'::jsonb))
    order by w.display_order,w.worker_id) from public.workers w join business_private.users u using(worker_id)));
end; $$;

create function public.business_admin_save_profile_mfa(
  p_worker_id text,p_worker_name text,p_enabled boolean,p_permissions jsonb,p_new_pin text,
  p_login_email text,p_expected_login_email text,p_is_new boolean,p_mfa_method text,p_expected_mfa_method text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_actor text:=business_private.require_admin(); v_user business_private.users%rowtype; v_result jsonb;
begin
  perform pg_advisory_xact_lock(20260910,1);
  if p_mfa_method is null or p_mfa_method not in ('totp','email') then raise exception '二次認証方式が不正です。'; end if;
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if p_is_new then
    if found then raise exception 'このユーザーIDは既に使われています。'; end if;
    v_result:=public.business_admin_save(p_worker_id,p_worker_name,p_enabled,p_permissions,p_new_pin,p_login_email);
  else
    if not found or v_user.mfa_method is distinct from p_expected_mfa_method then
      raise exception '認証方式が変更されました。再読み込みしてください。';
    end if;
    if v_user.mfa_reset_pending and v_user.mfa_method<>p_mfa_method then
      raise exception '先に認証アプリのリセットを完了してください。';
    end if;
    v_result:=public.business_admin_save_user_profile(p_worker_id,p_worker_name,p_enabled,p_permissions,p_new_pin,p_login_email,p_expected_login_email,false);
  end if;
  select * into v_user from business_private.users where worker_id=p_worker_id;
  if p_mfa_method='email' and v_user.login_email is null then raise exception 'ログイン用メールアドレスを登録してください。'; end if;
  if v_user.mfa_method<>p_mfa_method then
    update business_private.users set mfa_method=p_mfa_method,mfa_method_changed_at=clock_timestamp(),updated_at=clock_timestamp() where worker_id=p_worker_id;
    delete from business_private.sessions where worker_id=p_worker_id and auth_session_id is not null;
    delete from business_private.email_mfa_challenges where worker_id=p_worker_id;
    insert into business_private.audit(actor_id,action,target_id,detail) values(v_actor,'mfa_method_changed',p_worker_id,jsonb_build_object('method',p_mfa_method));
  end if;
  return v_result;
end; $$;

create function public.business_login_factor() returns jsonb
language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_user business_private.users%rowtype;
begin
  select * into v_user from business_private.users where auth_user_id=auth.uid() or pending_auth_user_id=auth.uid();
  if auth.uid() is null or not found or not v_user.enabled then raise exception '登録情報を確認してください。' using errcode='42501'; end if;
  return jsonb_build_object('method',v_user.mfa_method);
end; $$;

create function public.business_email_mfa_begin() returns jsonb
language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare v_user business_private.users%rowtype; v_auth uuid:=auth.uid(); v_session uuid:=nullif(auth.jwt()->>'session_id','')::uuid;
  v_email text; v_challenge text; v_now timestamptz:=clock_timestamp();
begin
  perform pg_advisory_xact_lock(20260910,1);
  select * into v_user from business_private.users where auth_user_id=v_auth or pending_auth_user_id=v_auth for update;
  if v_auth is null or not found or not v_user.enabled or v_user.mfa_method<>'email' or v_user.mfa_reset_pending
    or not business_private.auth_session_method(v_auth,v_session,'password',greatest(v_now-interval '10 minutes',v_user.mfa_method_changed_at))
  then raise exception 'メールアドレスとパスワードでログインし直してください。' using errcode='42501'; end if;
  v_email:=case when v_user.pending_auth_user_id=v_auth then v_user.pending_login_email else v_user.login_email end;
  if not exists(select 1 from auth.users where id=v_auth and email_confirmed_at is not null and lower(email)=v_email and nullif(encrypted_password,'') is not null)
  then raise exception '登録メールアドレスを確認してください。' using errcode='42501'; end if;
  delete from business_private.email_mfa_challenges where expires_at<=v_now;
  if exists(select 1 from business_private.email_mfa_challenges where password_session_id=v_session) then raise exception 'ログインし直してから再試行してください。'; end if;
  v_challenge:=encode(extensions.gen_random_bytes(32),'hex');
  insert into business_private.email_mfa_challenges(challenge_hash,worker_id,auth_user_id,password_session_id,created_at,expires_at)
    values(encode(extensions.digest(v_challenge,'sha256'),'hex'),v_user.worker_id,v_auth,v_session,v_now,v_now+interval '5 minutes');
  return jsonb_build_object('challenge',v_challenge,'email',v_email,'expiresAt',v_now+interval '5 minutes');
end; $$;

create or replace function public.business_mfa_admin_target(p_worker_id text,p_action text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_actor text:=business_private.require_admin(); v_user business_private.users%rowtype;
begin
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if not found or not v_user.enabled or v_user.login_email is null then raise exception '対象ユーザーの有効なメールアドレスを登録してください。'; end if;
  if p_action='email_change' then
    if v_user.pending_login_email is null then raise exception '変更先のメールアドレスを先に保存してください。'; end if;
    return jsonb_build_object('email',v_user.pending_login_email,'authUserId',v_user.pending_auth_user_id);
  elsif p_action='invite' then
    return jsonb_build_object('email',v_user.login_email,'authUserId',v_user.auth_user_id);
  elsif p_action='reset' then
    if v_user.mfa_method<>'totp' then raise exception '認証アプリ方式のユーザーを選択してください。'; end if;
    if v_actor=p_worker_id then raise exception '別の全体管理者にリセットを依頼してください。'; end if;
    if v_user.migrated_at is null then raise exception '切り替えが完了したユーザーを選択してください。'; end if;
    update business_private.users set mfa_reset_at=clock_timestamp(),mfa_reset_pending=true where worker_id=p_worker_id;
    delete from business_private.sessions where worker_id=p_worker_id;
    insert into business_private.audit(actor_id,action,target_id) values(v_actor,'mfa_reset_started',p_worker_id);
  else raise exception '操作が不正です。'; end if;
  return jsonb_build_object('email',v_user.login_email,'authUserId',v_user.auth_user_id);
end; $$;

-- Only the server-side email verifier can spend attempts or redeem a challenge.
create function public.business_email_mfa_target(p_challenge text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare v_challenge business_private.email_mfa_challenges%rowtype; v_user business_private.users%rowtype; v_email text;
begin
  if coalesce(p_challenge,'')!~'^[a-f0-9]{64}$' then raise exception 'メール認証をやり直してください。' using errcode='42501'; end if;
  select * into v_challenge from business_private.email_mfa_challenges where challenge_hash=encode(extensions.digest(p_challenge,'sha256'),'hex') for update;
  if not found or v_challenge.expires_at<=clock_timestamp() or v_challenge.attempts>=5 then raise exception 'メール認証の有効期限または試行回数の上限です。ログインし直してください。' using errcode='42501'; end if;
  select * into v_user from business_private.users where worker_id=v_challenge.worker_id;
  if not found or not v_user.enabled or v_user.mfa_method<>'email' or v_user.mfa_reset_pending
    or not business_private.auth_session_method(v_challenge.auth_user_id,v_challenge.password_session_id,'password',v_user.mfa_method_changed_at)
  then raise exception 'メール認証をやり直してください。' using errcode='42501'; end if;
  v_email:=case when v_user.pending_auth_user_id=v_challenge.auth_user_id then v_user.pending_login_email when v_user.auth_user_id=v_challenge.auth_user_id then v_user.login_email end;
  if v_email is null or not exists(select 1 from auth.users where id=v_challenge.auth_user_id and email_confirmed_at is not null and lower(email)=v_email) then raise exception '登録メールアドレスを確認してください。' using errcode='42501'; end if;
  update business_private.email_mfa_challenges set attempts=attempts+1 where challenge_hash=v_challenge.challenge_hash;
  return jsonb_build_object('email',v_email,'authUserId',v_challenge.auth_user_id);
end; $$;

create function business_private.complete_mfa_login(p_app_id text,v_auth_user uuid,v_auth_session uuid,p_method text)
returns jsonb language plpgsql set search_path=pg_catalog,business_private,extensions as $$
declare v_user business_private.users%rowtype; v_token text; v_email_change boolean;
begin
  perform pg_advisory_xact_lock(20260910,1);
  select * into v_user from business_private.users where auth_user_id=v_auth_user or pending_auth_user_id=v_auth_user for update;
  if not found then raise exception '登録情報と認証状態を確認してください。' using errcode='42501'; end if;
  v_email_change:=v_user.pending_auth_user_id is not distinct from v_auth_user;
  if not v_user.enabled or v_user.mfa_method<>p_method or (not v_email_change and v_user.mfa_reset_pending)
    or not exists(select 1 from auth.sessions where id=v_auth_session and user_id=v_auth_user and (v_user.mfa_method_changed_at is null or created_at>=v_user.mfa_method_changed_at))
    or (p_method='totp' and not business_private.verified_totp_session(v_auth_user,v_auth_session,case when v_email_change then null else v_user.mfa_reset_at end))
    or (p_method='email' and not business_private.auth_session_method(v_auth_user,v_auth_session,'otp',v_user.mfa_method_changed_at))
    or not exists(select 1 from auth.users where id=v_auth_user and email_confirmed_at is not null
      and lower(email)=case when v_email_change then v_user.pending_login_email else v_user.login_email end and nullif(encrypted_password,'') is not null)
  then raise exception '登録情報と認証状態を確認してください。' using errcode='42501'; end if;
  if p_app_id='menu' then
    if not v_user.system_admin and not exists(select 1 from business_private.permissions where worker_id=v_user.worker_id) then raise exception '業務アプリの利用権限がありません。' using errcode='42501'; end if;
  elsif p_app_id='management' then
    if not v_user.system_admin then raise exception '全体管理者の権限が必要です。' using errcode='42501'; end if;
  else raise exception 'ログイン先が不正です。'; end if;
  if v_email_change then
    update business_private.users set auth_user_id=v_auth_user,login_email=pending_login_email,
      pending_auth_user_id=null,pending_login_email=null,mfa_reset_pending=false,mfa_reset_at=null,updated_at=clock_timestamp() where worker_id=v_user.worker_id;
    delete from business_private.sessions where worker_id=v_user.worker_id;
    insert into business_private.audit(actor_id,action,target_id) values(v_user.worker_id,'mfa_email_changed',v_user.worker_id);
  elsif v_user.migrated_at is null then
    if not v_user.modern_only and business_private.actor() is distinct from v_user.worker_id then raise exception '切り替えには、ご本人の従来のPINでログインしてください。' using errcode='42501'; end if;
    update business_private.users set modern_only=true,migrated_at=clock_timestamp() where worker_id=v_user.worker_id;
    delete from business_private.sessions where worker_id=v_user.worker_id;
    insert into business_private.audit(actor_id,action,target_id) values(v_user.worker_id,'mfa_activated',v_user.worker_id);
  end if;
  v_token:=encode(extensions.gen_random_bytes(32),'hex');
  insert into business_private.sessions(token_hash,worker_id,expires_at,bootstrap,auth_session_id,mfa_method)
    values(encode(extensions.digest(v_token,'sha256'),'hex'),v_user.worker_id,now()+interval '12 hours',false,v_auth_session,p_method);
  return jsonb_build_object('ok',true,'token',v_token);
end; $$;
revoke all on function business_private.complete_mfa_login(text,uuid,uuid,text) from public,anon,authenticated;

create or replace function public.business_mfa_exchange(p_app_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private as $$
begin
  if auth.uid() is null or auth.jwt()->>'aal' is distinct from 'aal2' then raise exception '認証アプリで本人確認してください。' using errcode='42501'; end if;
  return business_private.complete_mfa_login(p_app_id,auth.uid(),nullif(auth.jwt()->>'session_id','')::uuid,'totp');
end; $$;

create function public.business_email_mfa_exchange(p_challenge text,p_auth_user uuid,p_email_session uuid,p_app_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare v_challenge business_private.email_mfa_challenges%rowtype; v_result jsonb;
begin
  perform pg_advisory_xact_lock(20260910,1);
  select * into v_challenge from business_private.email_mfa_challenges where challenge_hash=encode(extensions.digest(p_challenge,'sha256'),'hex') for update;
  if not found or v_challenge.expires_at<=clock_timestamp() or v_challenge.attempts=0 or v_challenge.auth_user_id is distinct from p_auth_user
    or v_challenge.password_session_id=p_email_session
    or not exists(select 1 from business_private.users where worker_id=v_challenge.worker_id and (auth_user_id=p_auth_user or pending_auth_user_id=p_auth_user))
    or not business_private.auth_session_method(p_auth_user,v_challenge.password_session_id,'password',null)
    or not business_private.auth_session_method(p_auth_user,p_email_session,'otp',v_challenge.created_at)
  then raise exception 'メール認証をやり直してください。' using errcode='42501'; end if;
  v_result:=business_private.complete_mfa_login(p_app_id,p_auth_user,p_email_session,'email');
  delete from business_private.email_mfa_challenges where challenge_hash=v_challenge.challenge_hash;
  return v_result;
end; $$;

revoke all on function public.business_admin_save_profile_mfa(text,text,boolean,jsonb,text,text,text,boolean,text,text),public.business_login_factor(),public.business_email_mfa_begin(),public.business_email_mfa_target(text),public.business_email_mfa_exchange(text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.business_admin_save_profile_mfa(text,text,boolean,jsonb,text,text,text,boolean,text,text) to anon,authenticated;
grant execute on function public.business_login_factor(),public.business_email_mfa_begin() to authenticated;
grant execute on function public.business_email_mfa_target(text),public.business_email_mfa_exchange(text,uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
