begin;

create or replace function public.business_session()
returns jsonb language plpgsql security definer set search_path=pg_catalog,business_private,extensions as $$
declare
  v_actor text:=business_private.actor();
  v_token text:=coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-business-session','');
  v_result jsonb;
begin
  if v_actor is null then return jsonb_build_object('ok',false,'error','ログインしてください。'); end if;

  -- Only renew sessions that still pass the common login and MFA checks.
  update business_private.sessions s
  set expires_at=now()+case when s.auth_session_id is null then interval '12 hours' else interval '30 days' end
  where s.token_hash=encode(extensions.digest(v_token,'sha256'),'hex')
    and s.worker_id=v_actor and not s.bootstrap and s.expires_at>now()
    and s.expires_at<now()+case when s.auth_session_id is null then interval '11 hours' else interval '29 days' end;

  select jsonb_build_object('ok',true,'workerId',w.worker_id,'workerName',w.worker_name,
    'loginMigrationRequired',u.migrated_at is null,'loginInvitationReady',u.auth_user_id is not null,
    'systemAdmin',u.system_admin,'permissions',coalesce((select jsonb_object_agg(p.app_id,p.role)
    from business_private.permissions p where p.worker_id=v_actor),'{}'::jsonb))
  into v_result from public.workers w join business_private.users u using(worker_id) where u.worker_id=v_actor;
  return v_result;
end;
$$;

commit;
