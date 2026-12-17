begin;

alter table business_private.users
  add column if not exists login_email text,
  add column auth_user_id uuid unique,
  add column modern_only boolean not null default false,
  add column migrated_at timestamptz,
  add column mfa_reset_at timestamptz,
  add column mfa_reset_pending boolean not null default false;
create unique index if not exists business_users_login_email on business_private.users(lower(login_email)) where login_email is not null;
alter table business_private.sessions add column auth_session_id uuid;

create function business_private.verified_totp_session(p_user uuid, p_session uuid, p_reset_at timestamptz)
returns boolean language sql stable set search_path = pg_catalog as $$
  select exists (
    select 1 from auth.sessions s
    join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
    where s.id=p_session and s.user_id=p_user and s.aal='aal2'
      and f.factor_type='totp' and f.status='verified'
      and (s.not_after is null or s.not_after>now())
      and (p_reset_at is null or (s.created_at>p_reset_at and f.created_at>p_reset_at))
  );
$$;
revoke all on function business_private.verified_totp_session(uuid,uuid,timestamptz) from public,anon,authenticated;

create or replace function business_private.actor(p_bootstrap boolean default false)
returns text language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare v_token text; v_actor text;
begin
  v_token := coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-business-session','');
  if length(v_token)<>64 then return null; end if;
  select s.worker_id into v_actor from business_private.sessions s
  join business_private.users u using(worker_id)
  join public.workers w using(worker_id)
  where s.token_hash=encode(extensions.digest(v_token,'sha256'),'hex')
    and s.expires_at>now() and s.bootstrap=p_bootstrap and u.enabled
    and (
      (not u.modern_only and s.auth_session_id is null) or
      (not p_bootstrap and not u.mfa_reset_pending
        and business_private.verified_totp_session(u.auth_user_id,s.auth_session_id,u.mfa_reset_at))
    );
  return v_actor;
end; $$;

create function public.business_mfa_exchange(p_app_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare
  v_auth_user uuid := auth.uid();
  v_auth_session uuid := nullif(auth.jwt()->>'session_id','')::uuid;
  v_user business_private.users%rowtype;
  v_token text;
begin
  if v_auth_user is null or auth.jwt()->>'aal' is distinct from 'aal2' then
    raise exception '認証アプリで本人確認してください。' using errcode='42501';
  end if;
  select * into v_user from business_private.users where auth_user_id=v_auth_user for update;
  if not found or not v_user.enabled or v_user.mfa_reset_pending
    or not business_private.verified_totp_session(v_auth_user,v_auth_session,v_user.mfa_reset_at)
    or not exists(select 1 from auth.users
      where id=v_auth_user and email_confirmed_at is not null and lower(email)=v_user.login_email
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
  if v_user.migrated_at is null then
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

create function public.business_mfa_status()
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_user business_private.users%rowtype;
begin
  select * into v_user from business_private.users where worker_id=business_private.actor();
  if not found then raise exception 'ログインしてください。' using errcode='42501'; end if;
  return jsonb_build_object('ready',v_user.auth_user_id is not null, 'modern',v_user.migrated_at is not null);
end; $$;

create function public.business_mfa_admin_target(p_worker_id text,p_action text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_actor text:=business_private.require_admin(); v_user business_private.users%rowtype;
begin
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if not found or not v_user.enabled or v_user.login_email is null then
    raise exception '対象ユーザーの有効なメールアドレスを登録してください。';
  end if;
  if p_action='invite' then
    if v_user.auth_user_id is not null then raise exception 'このユーザーは招待済みです。'; end if;
  elsif p_action='reset' then
    if v_actor=p_worker_id then raise exception '別の全体管理者にリセットを依頼してください。'; end if;
    if v_user.migrated_at is null then raise exception '切り替えが完了したユーザーを選択してください。'; end if;
    update business_private.users set mfa_reset_at=clock_timestamp(),mfa_reset_pending=true where worker_id=p_worker_id;
    delete from business_private.sessions where worker_id=p_worker_id;
    insert into business_private.audit(actor_id,action,target_id) values(v_actor,'mfa_reset_started',p_worker_id);
  else raise exception '操作が不正です。'; end if;
  return jsonb_build_object('email',v_user.login_email,'authUserId',v_user.auth_user_id);
end; $$;

create function public.business_mfa_admin_complete(p_worker_id text,p_action text,p_auth_user_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,business_private as $$
declare v_actor text:=business_private.require_admin(); v_user business_private.users%rowtype;
begin
  select * into v_user from business_private.users where worker_id=p_worker_id for update;
  if not found then raise exception '対象ユーザーが見つかりません。'; end if;
  if p_action='invite' and v_user.auth_user_id is null
    and exists(select 1 from auth.users where id=p_auth_user_id and lower(email)=v_user.login_email) then
    update business_private.users set auth_user_id=p_auth_user_id where worker_id=p_worker_id;
  elsif p_action='reset' and v_user.auth_user_id=p_auth_user_id and v_user.mfa_reset_pending and v_actor<>p_worker_id
    and not exists(select 1 from auth.mfa_factors where user_id=p_auth_user_id and factor_type='totp') then
    update business_private.users set mfa_reset_pending=false where worker_id=p_worker_id;
  else
    raise exception '対象ユーザーの状態が変わりました。再読み込みしてください。';
  end if;
  insert into business_private.audit(actor_id,action,target_id) values(v_actor,'mfa_'||p_action||'_completed',p_worker_id);
end; $$;

revoke all on function public.business_mfa_exchange(text),public.business_mfa_status(),
  public.business_mfa_admin_target(text,text),public.business_mfa_admin_complete(text,text,uuid) from public,anon,authenticated;
grant execute on function public.business_mfa_exchange(text) to authenticated;
grant execute on function public.business_mfa_status() to anon,authenticated;
grant execute on function public.business_mfa_admin_target(text,text),
  public.business_mfa_admin_complete(text,text,uuid) to service_role;

create or replace function public.business_login(p_worker_id text,p_pin text,p_app_id text)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,business_private,extensions
as $$
declare v_user business_private.users%rowtype; v_token text;
begin
 select * into v_user from business_private.users where worker_id=p_worker_id for update;
 if not found or not v_user.enabled or v_user.pin_hash is null or v_user.modern_only

 or coalesce(v_user.locked_until>now(),false)
 or length(coalesce(p_pin,''))>72 then
 return jsonb_build_object('ok',false,'error','ユーザーまたはPINを確認してください。連続失敗時は15分後に再試行してください。'); end if;
 if extensions.crypt(p_pin,v_user.pin_hash) is distinct from v_user.pin_hash then
 update business_private.users set failed_attempts=case when coalesce(locked_until<=now(),false) then 1 else failed_attempts+1 end,
 locked_until=case when not coalesce(locked_until<=now(),false) and failed_attempts+1>=5 then now()+interval '15 minutes' else null end
 where worker_id=p_worker_id;
 return jsonb_build_object('ok',false,'error','ユーザーまたはPINを確認してください。連続失敗時は15分後に再試行してください。'); end if;
 if not (p_app_id='management' and v_user.system_admin) and not exists
 (select 1 from business_private.permissions where worker_id=p_worker_id and app_id=p_app_id)
 then return jsonb_build_object('ok',false,'error','このアプリの利用権限がありません。'); end if;
 update business_private.users set failed_attempts=0,locked_until=null where worker_id=p_worker_id;
 delete from business_private.sessions where expires_at<now();
 v_token:=encode(extensions.gen_random_bytes(32),'hex');
 insert into business_private.sessions(token_hash,worker_id,expires_at,bootstrap) values(encode(extensions.digest(v_token,'sha256'),'hex'),p_worker_id,now()+interval '12 hours',false);
 return jsonb_build_object('ok',true,'token',v_token);
end $$;

create or replace function public.business_login_users(p_app_id text)
returns jsonb language sql security definer
set search_path=pg_catalog,business_private
as $$
 select coalesce(jsonb_agg(
   jsonb_build_object('workerId',w.worker_id,'workerName',w.worker_name,'displayOrder',w.display_order)
   order by w.display_order,w.worker_id
 ),'[]'::jsonb)
 from public.workers w join business_private.users u using(worker_id)
 where u.enabled and not u.modern_only and u.pin_hash is not null
 and (p_app_id='management' and u.system_admin or exists
 (select 1 from business_private.permissions p where p.worker_id=u.worker_id and p.app_id=p_app_id));
$$;

create or replace function public.business_admin_data()
returns jsonb language plpgsql security definer
set search_path=pg_catalog,business_private
as $$
begin
 perform business_private.require_admin();
 return jsonb_build_object('ok',true,'apps',(select jsonb_agg(to_jsonb(a) order by display_order) from business_private.apps a),
 'users',(select jsonb_agg(jsonb_build_object('workerId',w.worker_id,'workerName',w.worker_name,
 'enabled',u.enabled,'systemAdmin',u.system_admin,'pinSet',u.pin_hash is not null and not u.modern_only,
 'loginEmail',u.login_email,'authLinked',u.auth_user_id is not null,'modernOnly',u.modern_only,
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

create or replace function public.business_admin_save(
  p_worker_id text,p_worker_name text,p_enabled boolean,p_permissions jsonb,p_new_pin text default null
) returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select public.business_admin_save(p_worker_id,p_worker_name,p_enabled,p_permissions,p_new_pin,null::text);
$$;

create or replace function public.business_admin_set_system_admin(p_worker_id text,p_enabled boolean)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,business_private
as $$
declare v_actor text:=business_private.require_admin();
begin
 perform pg_advisory_xact_lock(20260910,1);
 if p_enabled is null or not exists(select 1 from business_private.users u join public.workers w using(worker_id)
 where u.worker_id=p_worker_id and u.enabled and ((not u.modern_only and u.pin_hash is not null) or u.migrated_at is not null))
 then raise exception '有効で共通PIN設定済みのユーザーを指定してください。'; end if;
 if not p_enabled and not exists(select 1 from business_private.users u join public.workers w using(worker_id)
 where u.worker_id<>p_worker_id and u.enabled and u.system_admin and ((not u.modern_only and u.pin_hash is not null) or u.migrated_at is not null))
 then raise exception '最後の全体管理者は解除できません。'; end if;
 update business_private.users set system_admin=p_enabled where worker_id=p_worker_id;
 insert into business_private.audit(actor_id,action,target_id,detail)
 values(v_actor,'set_system_admin',p_worker_id,jsonb_build_object('enabled',p_enabled));
 return jsonb_build_object('ok',true);
end $$;

create or replace function public.business_setup_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path=pg_catalog,business_private,extensions
as $$
declare
  v_actor text:=business_private.actor(true);
begin
  if v_actor is null then raise exception '初期設定コードが無効または期限切れです。'; end if;
  if exists(select 1 from business_private.users where worker_id=v_actor and modern_only) then
    raise exception 'このユーザーは新しいログイン方法を使用してください。';
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{6,12}$' then raise exception '共通PINは6～12桁の数字で設定してください。'; end if;
  update business_private.users
  set pin_hash=extensions.crypt(p_pin,extensions.gen_salt('bf',10)),updated_at=now()
  where worker_id=v_actor;
  delete from business_private.sessions where worker_id=v_actor;
  insert into business_private.audit(actor_id,action,target_id) values(v_actor,'initial_setup',v_actor);
  return jsonb_build_object('ok',true);
end;
$$;

revoke all on function public.business_admin_save(text,text,boolean,jsonb,text,text) from public,anon,authenticated;

grant execute on function public.business_admin_save(text,text,boolean,jsonb,text,text) to anon,authenticated;

notify pgrst,'reload schema';

commit;
