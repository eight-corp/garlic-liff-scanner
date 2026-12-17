begin;

alter table business_private.users
  add column pending_login_email text,
  add column pending_auth_user_id uuid;
create unique index business_users_pending_email
  on business_private.users(lower(pending_login_email)) where pending_login_email is not null;
create unique index business_users_pending_auth
  on business_private.users(pending_auth_user_id) where pending_auth_user_id is not null;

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
  perform pg_advisory_xact_lock(20260910,1);
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if not found then raise exception '対象ユーザーが見つかりません。'; end if;
  if coalesce(v_user.pending_login_email,v_user.login_email) is not distinct from v_email then return v_email; end if;
  if coalesce(v_user.pending_login_email,v_user.login_email) is distinct from nullif(p_expected_login_email,'') then
    raise exception '別の管理者がメールアドレスを更新しました。再読み込みしてください。';
  end if;
  if v_email is not null and exists (
    select 1 from business_private.users u where u.worker_id<>p_worker_id
      and (lower(u.login_email)=v_email or lower(u.pending_login_email)=v_email)
  ) then raise exception 'このメールアドレスは別のユーザーに登録されています。'; end if;
  if v_user.migrated_at is not null then
    if v_email is null then raise exception 'ログイン用メールアドレスを入力してください。'; end if;
    update business_private.users
    set pending_login_email=case when v_email=v_user.login_email then null else v_email end,
        pending_auth_user_id=null,updated_at=clock_timestamp()
    where worker_id=p_worker_id;
    insert into business_private.audit(actor_id,action,target_id)
      values(v_actor,case when v_email=v_user.login_email then 'mfa_email_change_cancelled' else 'mfa_email_change_requested' end,p_worker_id);
    return v_email;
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

create or replace function public.business_admin_data()
returns jsonb language plpgsql security definer
set search_path=pg_catalog,business_private
as $$
begin
 perform business_private.require_admin();
 return jsonb_build_object('ok',true,'apps',(select jsonb_agg(to_jsonb(a) order by display_order) from business_private.apps a),
 'users',(select jsonb_agg(jsonb_build_object('workerId',w.worker_id,'workerName',w.worker_name,
 'enabled',u.enabled,'systemAdmin',u.system_admin,'pinSet',u.pin_hash is not null and not u.modern_only,
 'loginEmail',u.login_email,'pendingLoginEmail',u.pending_login_email,'pendingAuthLinked',u.pending_auth_user_id is not null,'authLinked',u.auth_user_id is not null,'modernOnly',u.modern_only,
 'migrated',u.migrated_at is not null,'resetPending',u.mfa_reset_pending,
 'permissions',coalesce((select jsonb_object_agg(p.app_id,p.role) from business_private.permissions p where p.worker_id=w.worker_id),'{}'::jsonb))
 order by w.display_order,w.worker_id) from public.workers w join business_private.users u using(worker_id)));
end $$;

create or replace function public.business_admin_save(
  p_worker_id text,
  p_worker_name text,
  p_enabled boolean,
  p_permissions jsonb,
  p_new_pin text,
  p_login_email text
)
returns jsonb
language plpgsql
security definer
set search_path=pg_catalog,business_private,extensions
as $$
declare
  v_actor text:=business_private.require_admin();
  v_app text;
  v_role text;
  v_existing business_private.users%rowtype;
  v_new boolean;
  v_email text;
begin
  perform pg_advisory_xact_lock(20260910,1);
  if p_worker_id is null or btrim(p_worker_id)='' or p_worker_name is null or btrim(p_worker_name)='' or p_enabled is null
  then raise exception 'ユーザーID・氏名・有効状態を指定してください。'; end if;
  select * into v_existing from business_private.users where worker_id=p_worker_id for update;
  v_new := not found;
  v_email := case when p_login_email is null then v_existing.login_email else nullif(lower(btrim(p_login_email)),'') end;
  if v_new and (v_email is null or nullif(p_new_pin,'') is not null) then
    raise exception '新規ユーザーにはログイン用メールアドレスを登録してください。';
  end if;
  if v_email is not null and exists(select 1 from business_private.users
      where worker_id<>p_worker_id and lower(pending_login_email)=v_email) then
    raise exception 'このメールアドレスは別のユーザーの変更先に登録されています。';
  end if;
  if v_existing.auth_user_id is not null and v_existing.login_email is distinct from v_email then
    raise exception '招待済みのメールアドレスは変更できません。';
  end if;
  if v_existing.modern_only and nullif(p_new_pin,'') is not null then
    raise exception '新ログインに切り替えたユーザーに共通PINは設定できません。';
  end if;
  if v_email is not null and (length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then
    raise exception 'メールアドレスの形式を確認してください。';
  end if;
  if p_permissions is null or jsonb_typeof(p_permissions)<>'object' then raise exception '権限形式が不正です。'; end if;
  if p_worker_id=v_actor and not p_enabled then raise exception '操作中の全体管理者は無効にできません。'; end if;
  if not p_enabled and exists(select 1 from business_private.users where worker_id=p_worker_id and system_admin)
  and not exists(select 1 from business_private.users u join public.workers w using(worker_id)
  where u.worker_id<>p_worker_id and u.system_admin and u.enabled and ((not u.modern_only and u.pin_hash is not null) or u.migrated_at is not null))
  then raise exception '最後の全体管理者は無効にできません。'; end if;
  if nullif(p_new_pin,'') is not null and p_new_pin !~ '^[0-9]{6,12}$' then raise exception '共通PINは6～12桁の数字です。'; end if;
  for v_app,v_role in select key,value from jsonb_each_text(p_permissions) loop
    if not exists(select 1 from business_private.apps where app_id=v_app) or v_role not in ('admin','operator','viewer','') then
      raise exception 'アプリまたは権限が不正です。';
    end if;
  end loop;
  insert into public.workers(worker_id,worker_name,role,active,note) values(p_worker_id,btrim(p_worker_name),'viewer',true,'')
  on conflict(worker_id) do update set worker_name=excluded.worker_name;
  insert into business_private.users(worker_id,enabled,login_email,modern_only)
  values(p_worker_id,p_enabled,v_email,v_new)
  on conflict(worker_id) do update
    set enabled=excluded.enabled,login_email=excluded.login_email,updated_at=now();
  if nullif(p_new_pin,'') is not null then
    update business_private.users
    set pin_hash=extensions.crypt(p_new_pin,extensions.gen_salt('bf',10)),failed_attempts=0,locked_until=null
    where worker_id=p_worker_id;
  end if;
  delete from business_private.permissions where worker_id=p_worker_id;
  insert into business_private.permissions(worker_id,app_id,role)
  select p_worker_id,key,value from jsonb_each_text(p_permissions) where value in ('admin','operator','viewer');
  if not p_enabled or nullif(p_new_pin,'') is not null then delete from business_private.sessions where worker_id=p_worker_id; end if;
  insert into business_private.audit(actor_id,action,target_id,detail) values(v_actor,'save_user',p_worker_id,
  jsonb_build_object('enabled',p_enabled,'permissions',p_permissions,'pinChanged',nullif(p_new_pin,'') is not null));
  return jsonb_build_object('ok',true);
end;
$$;

create or replace function public.business_mfa_admin_target(p_worker_id text,p_action text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_actor text:=business_private.require_admin(); v_user business_private.users%rowtype;
begin
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if not found or not v_user.enabled or v_user.login_email is null then
    raise exception '対象ユーザーの有効なメールアドレスを登録してください。';
  end if;
  if p_action='email_change' then
    if v_user.pending_login_email is null then raise exception '変更先のメールアドレスを先に保存してください。'; end if;
    return jsonb_build_object('email',v_user.pending_login_email,'authUserId',v_user.pending_auth_user_id);
  elsif p_action='invite' then
    return jsonb_build_object('email',v_user.login_email,'authUserId',v_user.auth_user_id);
  elsif p_action='reset' then
    if v_actor=p_worker_id then raise exception '別の全体管理者にリセットを依頼してください。'; end if;
    if v_user.migrated_at is null then raise exception '切り替えが完了したユーザーを選択してください。'; end if;
    update business_private.users set mfa_reset_at=clock_timestamp(),mfa_reset_pending=true where worker_id=p_worker_id;
    delete from business_private.sessions where worker_id=p_worker_id;
    insert into business_private.audit(actor_id,action,target_id) values(v_actor,'mfa_reset_started',p_worker_id);
  else raise exception '操作が不正です。'; end if;
  return jsonb_build_object('email',v_user.login_email,'authUserId',v_user.auth_user_id);
end; $$;

create or replace function public.business_mfa_admin_complete(p_worker_id text,p_action text,p_auth_user_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_actor text:=business_private.require_admin(); v_user business_private.users%rowtype; v_action text:=p_action;
begin
  perform pg_advisory_xact_lock(20260910,1);
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if not found or not v_user.enabled then raise exception '対象ユーザーが見つかりません。'; end if;
  if p_action in ('invite','email_change') and exists (
    select 1 from business_private.users u where u.worker_id<>p_worker_id
      and (u.auth_user_id=p_auth_user_id or u.pending_auth_user_id=p_auth_user_id)
  ) then raise exception 'この認証アカウントは別のユーザーに登録されています。'; end if;
  if p_action='invite' and (v_user.auth_user_id is null or v_user.auth_user_id=p_auth_user_id)
    and exists(select 1 from auth.users where id=p_auth_user_id and lower(email)=v_user.login_email) then
    if v_user.auth_user_id is not null then v_action:='invite_resent'; end if;
    update business_private.users set auth_user_id=p_auth_user_id where worker_id=p_worker_id;
  elsif p_action='email_change' and (v_user.pending_auth_user_id is null or v_user.pending_auth_user_id=p_auth_user_id)
    and exists(select 1 from auth.users where id=p_auth_user_id and lower(email)=v_user.pending_login_email) then
    if v_user.pending_auth_user_id is not null then v_action:='email_change_resent'; end if;
    update business_private.users set pending_auth_user_id=p_auth_user_id where worker_id=p_worker_id;
  elsif p_action='reset' and v_user.auth_user_id=p_auth_user_id and v_user.mfa_reset_pending and v_actor<>p_worker_id
    and not exists(select 1 from auth.mfa_factors where user_id=p_auth_user_id and factor_type='totp') then
    update business_private.users set mfa_reset_pending=false where worker_id=p_worker_id;
  else
    raise exception '対象ユーザーの状態が変わりました。再読み込みしてください。';
  end if;
  insert into business_private.audit(actor_id,action,target_id) values(v_actor,'mfa_'||v_action||'_completed',p_worker_id);
end; $$;

create or replace function public.business_mfa_exchange(p_app_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare
  v_auth_user uuid := auth.uid();
  v_auth_session uuid := nullif(auth.jwt()->>'session_id','')::uuid;
  v_user business_private.users%rowtype;
  v_token text;
  v_email_change boolean;
begin
  if v_auth_user is null or auth.jwt()->>'aal' is distinct from 'aal2' then
    raise exception '認証アプリで本人確認してください。' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(20260910,1);
  select * into v_user from business_private.users
    where auth_user_id=v_auth_user or pending_auth_user_id=v_auth_user for update;
  if not found then raise exception '登録情報と認証状態を確認してください。' using errcode='42501'; end if;
  v_email_change := v_user.pending_auth_user_id is not distinct from v_auth_user;
  if not v_user.enabled or (not v_email_change and v_user.mfa_reset_pending)
    or not business_private.verified_totp_session(
      v_auth_user,v_auth_session,case when v_email_change then null else v_user.mfa_reset_at end
    )
    or not exists(select 1 from auth.users
      where id=v_auth_user and email_confirmed_at is not null and lower(email)=case when v_email_change then v_user.pending_login_email else v_user.login_email end
        and nullif(encrypted_password,'') is not null)
  then raise exception '登録情報と認証状態を確認してください。' using errcode='42501'; end if;
  if p_app_id='menu' then
    if not v_user.system_admin and not exists(select 1 from business_private.permissions where worker_id=v_user.worker_id) then
      raise exception '業務アプリの利用権限がありません。' using errcode='42501';
    end if;
  elsif p_app_id='management' then
    if not v_user.system_admin then raise exception '全体管理者の権限が必要です。' using errcode='42501'; end if;
  else
    raise exception 'ログイン先が不正です。';
  end if;
  if v_email_change then
    update business_private.users set auth_user_id=v_auth_user,login_email=pending_login_email,
      pending_auth_user_id=null,pending_login_email=null,mfa_reset_pending=false,mfa_reset_at=null,
      updated_at=clock_timestamp() where worker_id=v_user.worker_id;
    delete from business_private.sessions where worker_id=v_user.worker_id;
    insert into business_private.audit(actor_id,action,target_id) values(v_user.worker_id,'mfa_email_changed',v_user.worker_id);
  elsif v_user.migrated_at is null then
    if not v_user.modern_only and business_private.actor() is distinct from v_user.worker_id then
      raise exception '切り替えには、ご本人の従来のPINでログインしてください。' using errcode='42501';
    end if;
    update business_private.users set modern_only=true,migrated_at=clock_timestamp() where worker_id=v_user.worker_id;
    delete from business_private.sessions where worker_id=v_user.worker_id;
    insert into business_private.audit(actor_id,action,target_id) values(v_user.worker_id,'mfa_activated',v_user.worker_id);
  end if;
  v_token:=encode(extensions.gen_random_bytes(32),'hex');
  insert into business_private.sessions(token_hash,worker_id,expires_at,bootstrap,auth_session_id)
    values(encode(extensions.digest(v_token,'sha256'),'hex'),v_user.worker_id,now()+interval '12 hours',false,v_auth_session);
  return jsonb_build_object('ok',true,'token',v_token);
end; $$;

notify pgrst,'reload schema';
commit;
