begin;

create or replace function public.business_login_users(p_app_id text)
returns jsonb language sql security definer
set search_path=pg_catalog,business_private
as $$
 select coalesce(jsonb_agg(
   jsonb_build_object('workerId',w.worker_id,'workerName',w.worker_name,'displayOrder',w.display_order)
   order by w.display_order,w.worker_id
 ),'[]'::jsonb)
 from public.workers w join business_private.users u using(worker_id)
 where u.enabled and u.pin_hash is not null
 and (p_app_id='management' and u.system_admin or exists
 (select 1 from business_private.permissions p where p.worker_id=u.worker_id and p.app_id=p_app_id));
$$;

commit;
