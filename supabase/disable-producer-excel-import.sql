-- Apply after share-garlic-producer-master.sql.
begin;

-- Both catalogs are now maintained in Supabase. Prevent older Apps Script
-- deployments from replacing records through the service-role REST route.
revoke insert, update, delete, truncate on public.producers from service_role;

create or replace function business_private.exclude_excel_from_shared_producers()
returns trigger language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  api_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '');
begin
  if api_role = 'service_role' or current_setting('role', true) = 'service_role' then
    raise exception 'Excelからの生産者・業者マスタ取込は終了しました。' using errcode = '42501';
  end if;
  return case when TG_OP = 'DELETE' then old else new end;
end $$;

commit;
