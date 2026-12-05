begin;

create schema if not exists orders_private;
revoke all on schema orders_private from public, anon, authenticated;
insert into business_private.apps(app_id,app_name,migrated,display_order)
values ('black_garlic_shipping','注文管理',true,3),('order_approval','注文承認',true,8)
on conflict(app_id) do update set app_name=excluded.app_name,migrated=excluded.migrated;

create table if not exists public.orders_clients (
  id uuid primary key default gen_random_uuid(), code text not null unique, name text not null,
  contact_name text not null default '', phone text not null default '', address text not null default '',
  active boolean not null default true, revision integer not null default 1,
  updated_at timestamptz not null default now(), check(length(code) between 1 and 40), check(length(name) between 1 and 160)
);
create table if not exists orders_private.client_code_counter (
  singleton boolean primary key check(singleton),
  last_code numeric not null check(last_code>=0)
);
revoke all on orders_private.client_code_counter from public,anon,authenticated;
insert into orders_private.client_code_counter(singleton,last_code)
select true,coalesce(max(case when code~'^[0-9]+$' then code::numeric end),0) from public.orders_clients
on conflict(singleton) do update set last_code=greatest(client_code_counter.last_code,excluded.last_code);
create table if not exists public.orders_products (
  id uuid primary key default gen_random_uuid(), code text not null unique, name text not null,
  specification text not null default '', department text not null check(department in ('dry','black','processed')),
  unit text not null, active boolean not null default true, revision integer not null default 1,
  updated_at timestamptz not null default now(), check(length(code) between 1 and 40),
  check(length(name) between 1 and 160), check(length(unit) between 1 and 12)
);
create table if not exists public.orders_carriers (
  id uuid primary key default gen_random_uuid(), code text not null unique, name text not null,
  active boolean not null default true, revision integer not null default 1,
  updated_at timestamptz not null default now(), check(length(code) between 1 and 40), check(length(name) between 1 and 160)
);
alter table public.orders_products
  add column if not exists pack_size integer check(pack_size between 1 and 999999),
  add column if not exists case_pack_size integer check(case_pack_size between 1 and 999999),
  add column if not exists band_box_count integer check(band_box_count between 1 and 999999),
  add column if not exists notes text not null default '' check(length(notes)<=2000);
do $packing$
begin
  if not exists(select 1 from pg_attribute where attrelid='public.orders_products'::regclass and attname='parcel_case_limit' and not attisdropped) then
    alter table public.orders_products
      add column parcel_case_limit integer check(parcel_case_limit between 1 and 999999),
      add column packing_method text check(packing_method in ('outer_box','band'));
    update public.orders_products
      set parcel_case_limit=coalesce(case_pack_size,band_box_count),
          packing_method=case when band_box_count is null then 'outer_box' when case_pack_size is null then 'band' end
      where (case_pack_size is not null or band_box_count is not null)
        and (case_pack_size is null or band_box_count is null or case_pack_size=band_box_count);
  end if;
end; $packing$;
alter table public.orders_products
  add column if not exists case_format text not null default '' check(length(case_format)<=200),
  add column if not exists packing_limits jsonb not null default '{}' check(jsonb_typeof(packing_limits)='object'),
  add column if not exists archived_at timestamptz,
  drop constraint if exists orders_products_department_check;
alter table public.orders_products add constraint orders_products_department_check check(department in ('dry','black','processed','unclassified'));
alter table public.orders_products add column if not exists photo_edition text check(photo_edition in ('新','旧'));
create table if not exists public.orders_product_photos (
  product_id uuid primary key references public.orders_products(id),
  import_key text check(import_key ~ '^[a-f0-9]{64}$'),
  image_data bytea check(octet_length(image_data) between 4 and 750000)
);
alter table public.orders_product_photos drop constraint if exists orders_product_photos_import_key_key;
alter table public.orders_product_photos alter column import_key drop not null;
alter table public.orders_product_photos add column if not exists rotation integer not null default 0
  check(rotation in (0,90,180,270));
alter table public.orders_product_photos
  add column if not exists image_data_2 bytea check(octet_length(image_data_2) between 4 and 750000),
  add column if not exists rotation_2 integer not null default 0 check(rotation_2 in (0,90,180,270));
create index if not exists orders_product_photos_import_key_idx on public.orders_product_photos(import_key);
alter table public.orders_product_photos enable row level security;
revoke all on table public.orders_product_photos from public,anon,authenticated;
-- JAN duplicates are warnings, not uniqueness errors.
alter table public.orders_products
  drop constraint if exists orders_products_code_key,
  drop constraint if exists orders_products_code_check;
alter table public.orders_products add constraint orders_products_code_check check(length(code)<=40);
drop index if exists public.orders_products_nonempty_code_unique;
create index if not exists orders_products_code_lookup on public.orders_products(code) where code<>'';
alter table public.orders_clients
  add column if not exists store_name text not null default '',
  add column if not exists postal_code text not null default '',
  add column if not exists default_carrier_id uuid references public.orders_carriers(id);
create table if not exists public.orders_client_products (
  client_id uuid not null references public.orders_clients(id),
  product_id uuid not null references public.orders_products(id),
  primary key(client_id,product_id)
);
alter table public.orders_client_products add column if not exists packing jsonb;
create table if not exists public.orders_client_deliveries (
  id uuid primary key, client_id uuid not null references public.orders_clients(id),
  name text not null check(length(name) between 1 and 160),
  postal_code text not null default '', address text not null default '' check(length(address)<=500),
  phone text not null default '' check(length(phone)<=60), active boolean not null default true,
  position integer not null, updated_at timestamptz not null default now()
);
create table if not exists public.orders_orders (
  id uuid primary key, order_no bigint generated always as identity unique,
  department text not null check(department in ('dry','black','processed')),
  client_id uuid not null references public.orders_clients(id), client_name text not null,
  delivery_name text not null, delivery_address text not null default '', delivery_phone text not null default '',
  ordered_on date not null, requested_ship_date date not null, client_reference text not null default '',
  notes text not null default '', status text not null check(status in ('draft','pending','returned','confirmed','cancelled')),
  created_by text not null references public.workers(worker_id), submitted_at timestamptz,
  approved_by text references public.workers(worker_id), approved_at timestamptz, return_reason text not null default '',
  revision integer not null default 1, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check(length(delivery_name) between 1 and 160), check(length(notes)<=4000)
);
-- Retain historical values and old request compatibility without assigning a category to new orders.
alter table public.orders_orders alter column department drop not null;
alter table public.orders_orders add column if not exists arrival_date date;
create table if not exists public.orders_items (
  id uuid primary key, order_id uuid not null references public.orders_orders(id),
  product_id uuid not null references public.orders_products(id), product_code text not null, product_name text not null,
  specification text not null, unit text not null, quantity numeric(14,3) not null check(quantity>0),
  position integer not null, work_status text not null default 'unstarted' check(work_status in ('unstarted','working','ready')),
  work_note text not null default '', updated_by text references public.workers(worker_id), updated_at timestamptz not null default now()
);
alter table public.orders_items add column if not exists packing_snapshot jsonb;
alter table public.orders_orders add column if not exists delivery_id uuid references public.orders_client_deliveries(id);
alter table public.orders_orders
  add column if not exists planned_carrier_id uuid references public.orders_carriers(id),
  add column if not exists planned_carrier_name text not null default '';
create table if not exists public.orders_attachments (
  id uuid primary key, order_id uuid not null references public.orders_orders(id),
  name text not null check(length(name) between 1 and 160),
  image_data bytea not null check(octet_length(image_data) between 4 and 750000),
  position integer not null,
  created_by text not null references public.workers(worker_id), created_at timestamptz not null default now()
);
create index if not exists orders_attachments_order_lookup on public.orders_attachments(order_id,position);
create table if not exists public.orders_shipments (
  id uuid primary key, order_id uuid not null references public.orders_orders(id), shipped_on date not null,
  carrier_id uuid references public.orders_carriers(id), carrier_name text not null default '', tracking_no text not null default '',
  notes text not null default '', created_by text not null references public.workers(worker_id), created_at timestamptz not null default now(),
  request_payload jsonb not null, voided_at timestamptz, voided_by text references public.workers(worker_id), void_reason text not null default ''
);
create table if not exists public.orders_shipment_items (
  shipment_id uuid not null references public.orders_shipments(id), item_id uuid not null references public.orders_items(id),
  quantity numeric(14,3) not null check(quantity>0), primary key(shipment_id,item_id)
);
create table if not exists public.orders_events (
  event_no bigint generated always as identity primary key, order_id uuid references public.orders_orders(id),
  actor_id text not null references public.workers(worker_id), kind text not null, detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists orders_orders_status_department on public.orders_orders(status,department,requested_ship_date);
create index if not exists orders_orders_created_by on public.orders_orders(created_by,order_no);
create index if not exists orders_items_order on public.orders_items(order_id,position);
create index if not exists orders_items_product on public.orders_items(product_id);
create index if not exists orders_client_products_product on public.orders_client_products(product_id);
create index if not exists orders_orders_client on public.orders_orders(client_id);
create index if not exists orders_orders_delivery on public.orders_orders(delivery_id);
create index if not exists orders_shipments_order on public.orders_shipments(order_id);
create index if not exists orders_shipment_item on public.orders_shipment_items(item_id);
create index if not exists orders_events_order on public.orders_events(order_id,event_no);
create index if not exists orders_client_deliveries_client on public.orders_client_deliveries(client_id,position);

-- Preserve case quantities and track loose pieces separately for orders and shipments.
alter table public.orders_items
  add column if not exists loose_quantity numeric(11,0) not null default 0,
  drop constraint if exists orders_items_quantity_check,
  drop constraint if exists orders_items_amount_check;
alter table public.orders_items add constraint orders_items_amount_check
  check(quantity>=0 and loose_quantity>=0 and (quantity>0 or loose_quantity>0));
alter table public.orders_shipment_items
  add column if not exists loose_quantity numeric(11,0) not null default 0,
  drop constraint if exists orders_shipment_items_quantity_check,
  drop constraint if exists orders_shipment_items_amount_check;
alter table public.orders_shipment_items add constraint orders_shipment_items_amount_check
  check(quantity>=0 and loose_quantity>=0 and (quantity>0 or loose_quantity>0));

do $security$
declare t text;
begin
  foreach t in array array['orders_clients','orders_products','orders_carriers','orders_client_products','orders_client_deliveries','orders_orders','orders_items','orders_shipments','orders_shipment_items','orders_events','orders_attachments'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public, anon, authenticated',t);
  end loop;
end; $security$;

create or replace function orders_private.require_user(p_worker_id text,p_role text default 'viewer')
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin perform business_private.require_app('black_garlic_shipping',p_role,p_worker_id); end; $$;
create or replace function orders_private.can_approve()
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select public.business_can('black_garlic_shipping','operator') and public.business_can('order_approval','operator');
$$;
create or replace function orders_private.lock_order(p_worker_id text,p_id uuid,p_revision integer)
returns public.orders_orders language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.orders_orders;
begin
  perform orders_private.require_user(p_worker_id,'operator');
  select * into r from public.orders_orders where id=p_id for update;
  if not found then raise exception '注文が見つかりません。'; end if;
  if p_revision is distinct from r.revision then raise exception '他の担当者が更新しました。注文を開き直してから操作してください。' using errcode='40001'; end if;
  return r;
end; $$;
create or replace function orders_private.event(p_id uuid,p_actor text,p_kind text,p_detail jsonb default '{}')
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if p_id is not null then update public.orders_orders set revision=revision+1,updated_at=clock_timestamp() where id=p_id; end if;
  insert into public.orders_events(order_id,actor_id,kind,detail) values(p_id,p_actor,p_kind,p_detail);
end; $$;

create or replace function orders_private.effective_pack_size(i public.orders_items)
returns integer language sql stable set search_path=pg_catalog as $$
  select case when i.packing_snapshot is null
    then (select p.pack_size from public.orders_products p where p.id=i.product_id)
    else (i.packing_snapshot->>'pack_size')::integer end;
$$;

create or replace view orders_private.item_summary as
select i.id,i.order_id,i.product_id,i.product_code,i.product_name,i.specification,i.unit,i.quantity,i.position,
  i.work_status,i.work_note,i.updated_by,i.updated_at,coalesce(shipped.quantity,0) shipped_quantity,
  p.department,orders_private.effective_pack_size(i) effective_pack_size,
  i.packing_snapshot is not null packing_configured,
  i.loose_quantity,coalesce(shipped.loose_quantity,0) shipped_loose_quantity
from public.orders_items i join public.orders_products p on p.id=i.product_id
left join lateral (
  select sum(si.quantity) quantity,sum(si.loose_quantity) loose_quantity
  from public.orders_shipment_items si join public.orders_shipments s on s.id=si.shipment_id
  where si.item_id=i.id and s.voided_at is null
) shipped on true;
create or replace view orders_private.order_summary as
select o.id,o.order_no,coalesce(categories.department_ids[1],o.department) department,o.client_id,o.client_name,o.delivery_name,o.delivery_address,o.delivery_phone,
  o.ordered_on,o.requested_ship_date,o.client_reference,o.notes,o.status,o.created_by,o.submitted_at,
  o.approved_by,o.approved_at,o.return_reason,o.revision,o.created_at,o.updated_at,
  coalesce(w.worker_name,o.created_by) creator_name,
  (select count(*) from public.orders_items i where i.order_id=o.id) item_count,
  (select count(*) from orders_private.item_summary i where i.order_id=o.id and i.shipped_quantity>=i.quantity and i.shipped_loose_quantity>=i.loose_quantity) shipped_item_count,
  case when o.status<>'confirmed' then o.status
    when not exists(select 1 from orders_private.item_summary i where i.order_id=o.id and (i.shipped_quantity<i.quantity or i.shipped_loose_quantity<i.loose_quantity)) then 'shipped'
    when exists(select 1 from orders_private.item_summary i where i.order_id=o.id and (i.shipped_quantity>0 or i.shipped_loose_quantity>0)) then 'partial'
    when not exists(select 1 from public.orders_items i where i.order_id=o.id and i.work_status<>'ready') then 'ready'
    when exists(select 1 from public.orders_items i where i.order_id=o.id and i.work_status<>'unstarted') then 'working'
    else 'confirmed' end progress,o.delivery_id,o.planned_carrier_id,o.planned_carrier_name,
  coalesce(categories.department_ids,array_remove(array[o.department],null)) departments,
  coalesce((
    select string_agg(concat_ws(' ',rtrim(to_char(shipped.quantity,'FM999,999,999,999,999,990.999'),'.'),nullif(shipped.unit,'')),
      ' / ' order by shipped.position)
    from (
      select sum(si.quantity) quantity,sum(si.loose_quantity) loose_quantity
      from public.orders_shipments s join public.orders_shipment_items si on si.shipment_id=s.id
      where s.order_id=o.id and s.voided_at is null
    ) totals
    cross join lateral (values (1,'ケース',totals.quantity),(2,'個',totals.loose_quantity)) shipped(position,unit,quantity)
    where shipped.quantity>0
  ),'0') shipped_quantity_total
from public.orders_orders o left join public.workers w on w.worker_id=o.created_by
left join lateral (
  select array_agg(product_categories.department order by product_categories.first_position) department_ids
  from (select p.department,min(i.position) first_position
    from public.orders_items i join public.orders_products p on p.id=i.product_id
    where i.order_id=o.id group by p.department) product_categories
) categories on true;

-- Derive the first destination without rewriting legacy master rows or order snapshots.
create or replace function orders_private.client_destination(p_client_id uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('id',c.id,'client_id',c.id,'name',left(concat_ws(' ',c.name,nullif(c.store_name,'')),160),
    'postal_code',c.postal_code,'address',c.address,'phone',c.phone,'active',true,'position',0,'is_client',true)
  from public.orders_clients c where c.id=p_client_id;
$$;

create or replace function orders_private.client_in_use(p_client_id uuid)
returns boolean language sql stable set search_path=pg_catalog,public as $$
  select exists(select 1 from public.orders_orders where client_id=p_client_id)
    or exists(select 1 from public.orders_client_deliveries d
      join public.orders_orders o on o.delivery_id=d.id where d.client_id=p_client_id);
$$;

create or replace function public.orders_bootstrap(p_worker_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform orders_private.require_user(p_worker_id);
  return jsonb_build_object('canOperate',public.business_can('black_garlic_shipping','operator'),
    'canApprove',orders_private.can_approve(),'canMaster',public.business_can('black_garlic_shipping','admin'),
    'clients',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object(
      'can_delete',not orders_private.client_in_use(c.id),
      'product_ids',coalesce((select jsonb_agg(cp.product_id order by cp.product_id) from public.orders_client_products cp where cp.client_id=c.id),'[]'),
      'product_packing',coalesce((select jsonb_object_agg(cp.product_id,cp.packing) from public.orders_client_products cp where cp.client_id=c.id and cp.packing is not null),'{}'),
      'deliveries',jsonb_build_array(orders_private.client_destination(c.id))||coalesce((select jsonb_agg(to_jsonb(d) order by d.position,d.id) from public.orders_client_deliveries d where d.client_id=c.id and d.id<>c.id),'[]')) order by length(c.code),c.code) from public.orders_clients c),'[]'),
    'products',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object(
      'import_key',photo.import_key,'has_photo',photo.image_data is not null,'photo_digest',md5(photo.image_data),
      'photo_rotation',coalesce(photo.rotation,0),
      'has_photo_2',photo.image_data_2 is not null,'photo_rotation_2',coalesce(photo.rotation_2,0),
      'photo_digest_2',md5(photo.image_data_2),
      'can_delete',p.archived_at is null
        and not exists(select 1 from public.orders_items i where i.product_id=p.id)
        and not exists(select 1 from public.orders_client_products c where c.product_id=p.id)
      ) order by p.department,p.code,p.name)
      from public.orders_products p left join public.orders_product_photos photo on photo.product_id=p.id),'[]'),
    'carriers',coalesce((select jsonb_agg(to_jsonb(c) order by code) from public.orders_carriers c),'[]'),
    'version',(select count(*)::text||':'||coalesce(max(event_no),0)::text from public.orders_events)
      ||':'||coalesce((select max(archived_at)::text from public.orders_products),''));
end; $$;
create or replace function public.orders_version(p_worker_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform orders_private.require_user(p_worker_id);
  return jsonb_build_object('version',(select count(*)::text||':'||coalesce(max(event_no),0)::text from public.orders_events)
    ||':'||coalesce((select max(archived_at)::text from public.orders_products),''),
    'canOperate',public.business_can('black_garlic_shipping','operator'),'canApprove',orders_private.can_approve(),
    'canMaster',public.business_can('black_garlic_shipping','admin'));
end; $$;
create or replace function orders_private.progress_column_value(o orders_private.order_summary,k text)
returns text language sql stable set search_path=pg_catalog as $$
  select case k
    when 'order_no' then 'J-'||lpad(o.order_no::text,greatest(6,length(o.order_no::text)),'0')
    when 'department' then o.department
    when 'client_name' then o.client_name
    when 'delivery_name' then o.delivery_name
    when 'ordered_on' then to_char(o.ordered_on,'YYYY/MM/DD')
    when 'requested_ship_date' then to_char(o.requested_ship_date,'YYYY/MM/DD')
    when 'progress' then o.progress
    when 'shipment_progress' then o.shipped_item_count::text||' / '||o.item_count::text
    when 'shipped_quantity_total' then o.shipped_quantity_total
    when 'creator_name' then o.creator_name
    when 'updated_at' then to_char(o.updated_at at time zone 'Asia/Tokyo','YYYY/MM/DD HH24:MI')
  end;
$$;
create or replace function orders_private.progress_line_value(i public.orders_items,k text)
returns text language sql stable set search_path=pg_catalog as $$
  select case k
    when 'product_name' then i.product_name
    when 'order_quantity' then case when i.id is not null then
      concat_ws(' / ',case when i.quantity>0 then rtrim(to_char(i.quantity,'FM999,999,999,990.999'),'.')||' ケース' end,
        case when i.loose_quantity>0 then to_char(i.loose_quantity,'FM999,999,999,990')||' 個' end) end
    when 'packed_quantity' then case when i.id is not null then coalesce(
      rtrim(to_char(case when i.quantity=0 then i.loose_quantity
        else i.quantity*orders_private.effective_pack_size(i)+i.loose_quantity end,'FM999,999,999,999,999,990.999'),'.'),'未設定') end
  end;
$$;
revoke all on function orders_private.progress_line_value(public.orders_items,text) from public,anon,authenticated;

create or replace function public.orders_list(p_worker_id text,p_filters jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_offset integer:=greatest(0,coalesce((p_filters->>'offset')::integer,0));
  v_by_shipping boolean:=(p_filters->>'sort') is not distinct from 'shipping_priority';
  v_detail_rows boolean:=(p_filters->>'detail_rows') is not distinct from 'true';
  v_hide_cancelled boolean:=(p_filters->>'hide_cancelled') is not distinct from 'true';
  v_columns jsonb:=case when jsonb_typeof(p_filters->'columns')='object' then p_filters->'columns' else '{}' end;
  v_facet text:=nullif(p_filters->>'facet','');
  v_term text:=lower(normalize(btrim(left(coalesce(p_filters->>'facet_text',''),160)),NFKC));
begin
  perform orders_private.require_user(p_worker_id);
  if v_facet in ('product_name','order_quantity','packed_quantity') then
    select jsonb_build_object('values',coalesce(jsonb_agg(candidate order by candidate),'[]')) into v_result
      from (select distinct v.candidate from public.orders_items i
        cross join lateral (select orders_private.progress_line_value(i,v_facet) candidate) v
        where position(v_term in lower(normalize(v.candidate,NFKC)))>0
          and (not v_hide_cancelled or exists(select 1 from public.orders_orders o where o.id=i.order_id and o.status<>'cancelled'))
        order by v.candidate limit 121) choices;
    return v_result;
  elsif v_facet is not null then
    select jsonb_build_object('values',coalesce(jsonb_agg(candidate order by candidate),'[]')) into v_result
      from (select distinct v.candidate
        from orders_private.order_summary o
        cross join lateral unnest(case when v_facet='department' then o.departments else array[orders_private.progress_column_value(o,v_facet)] end) v(candidate)
        where position(v_term in lower(normalize(v.candidate,NFKC)))>0
          and (not v_hide_cancelled or o.status<>'cancelled')
        order by v.candidate limit 121) choices;
    return v_result;
  end if;
  with filtered as (
    select o.*,i.id line_id,i.position line_position,i.product_name,
      orders_private.progress_line_value(i,'order_quantity') order_quantity,
      orders_private.progress_line_value(i,'packed_quantity') packed_quantity
    from orders_private.order_summary o
    left join public.orders_items i on v_detail_rows and i.order_id=o.id
    where
      (coalesce(p_filters->>'department','')='' or (p_filters->>'department')=any(o.departments))
      and (not v_hide_cancelled or o.status<>'cancelled')
      and (coalesce(p_filters->>'status','')='' or o.progress=p_filters->>'status')
      and (coalesce(p_filters->>'mine','false')<>'true' or o.created_by=p_worker_id)
      and (coalesce(p_filters->>'open','false')<>'true' or o.progress not in ('shipped','cancelled'))
      and (coalesce(p_filters->>'confirmed','false')<>'true' or o.status='confirmed')
      and (nullif(p_filters->>'start','') is null or o.ordered_on >= (p_filters->>'start')::date)
      and (nullif(p_filters->>'end','') is null or o.ordered_on <= (p_filters->>'end')::date)
      and (v_columns='{}'::jsonb or not exists (
        select 1 from jsonb_each(v_columns) f where not exists (
          select 1 from unnest(case
            when f.key='department' then o.departments
            when f.key in ('product_name','order_quantity','packed_quantity') then array[orders_private.progress_line_value(i,f.key)]
            else array[orders_private.progress_column_value(o,f.key)] end) v(candidate)
          where position(lower(normalize(btrim(left(coalesce(f.value->>'text',''),160)),NFKC)) in lower(normalize(v.candidate,NFKC)))>0
            and (jsonb_typeof(f.value->'include') is distinct from 'array' or f.value->'include' ? v.candidate)
            and (jsonb_typeof(f.value->'exclude') is distinct from 'array' or not (f.value->'exclude' ? v.candidate)))))
      and (coalesce(p_filters->>'q','')='' or position(lower(left(p_filters->>'q',120)) in
        lower(concat_ws(' ',o.order_no::text,'J-'||lpad(o.order_no::text,greatest(6,length(o.order_no::text)),'0'),o.client_name,o.delivery_name,o.client_reference,o.creator_name)))>0
        or exists(select 1 from public.orders_items i where i.order_id=o.id and position(lower(left(p_filters->>'q',120)) in lower(i.product_code||' '||i.product_name))>0))
  ), page as (
    select f.*,case when v_by_shipping then f.requested_ship_date end sort_ship_date,
      case when v_by_shipping then coalesce((select sum(i.quantity) from public.orders_items i where i.order_id=f.id),0) end sort_quantity
    from filtered f order by sort_ship_date asc nulls last,sort_quantity desc nulls last,order_no desc,line_position,line_id
    limit 50 offset v_offset
  )
  select jsonb_build_object('total',(select count(*) from filtered),'rows',coalesce(
    (select jsonb_agg(
      (to_jsonb(p)-array['sort_ship_date','sort_quantity','line_position','line_id','product_name','order_quantity','packed_quantity'])||
      case when v_detail_rows then jsonb_build_object('line_id',p.line_id,'product_name',p.product_name,
        'order_quantity',p.order_quantity,'packed_quantity',p.packed_quantity) else '{}' end
      order by p.sort_ship_date asc nulls last,p.sort_quantity desc nulls last,p.order_no desc,p.line_position,p.line_id)
      from page p),'[]')) into v_result;
  return v_result;
end; $$;
create or replace function public.orders_detail(p_worker_id text,p_order_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_header jsonb;
begin
  perform orders_private.require_user(p_worker_id);
  select to_jsonb(o)||jsonb_build_object('arrival_date',r.arrival_date) into v_header
    from orders_private.order_summary o join public.orders_orders r using(id) where o.id=p_order_id;
  if v_header is null then raise exception '注文が見つかりません。'; end if;
  return jsonb_build_object('header',v_header,
    'attachments',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) order by a.position) from public.orders_attachments a where a.order_id=p_order_id),'[]'),
    'items',coalesce((select jsonb_agg(to_jsonb(i) order by position) from orders_private.item_summary i where order_id=p_order_id),'[]'),
    'shipments',coalesce((select jsonb_agg(to_jsonb(s)-'request_payload'||jsonb_build_object('worker_name',w.worker_name,
      'items',(select jsonb_agg(to_jsonb(si)||jsonb_build_object('product_name',i.product_name,'unit',i.unit)) from public.orders_shipment_items si join public.orders_items i on i.id=si.item_id where si.shipment_id=s.id)) order by s.created_at desc)
      from public.orders_shipments s left join public.workers w on w.worker_id=s.created_by where s.order_id=p_order_id),'[]'),
    'events',coalesce((select jsonb_agg(to_jsonb(e)||jsonb_build_object('worker_name',w.worker_name) order by event_no desc) from public.orders_events e left join public.workers w on w.worker_id=e.actor_id where e.order_id=p_order_id),'[]'));
end; $$;

create or replace function public.orders_attachment(p_worker_id text,p_order_id uuid,p_attachment_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb;
begin
  perform orders_private.require_user(p_worker_id);
  select jsonb_build_object('name',name,'data',encode(image_data,'base64')) into v_result
    from public.orders_attachments where id=p_attachment_id and order_id=p_order_id;
  if not found then raise exception '添付画像が見つかりません。'; end if;
  return v_result;
end; $$;

create or replace function orders_private.save_attachments(p_worker_id text,p_order_id uuid,p_attachments jsonb)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare x jsonb; v_id uuid; v_ids uuid[]:='{}'; v_name text; v_data bytea; v_encoded text; v_position integer:=0;
begin
  if jsonb_typeof(p_attachments) is distinct from 'array' or jsonb_array_length(p_attachments)>5 then
    raise exception '添付画像は1件の注文につき5枚までです。';
  end if;
  for x in select value from jsonb_array_elements(p_attachments) loop
    v_id:=(x->>'id')::uuid;
    if v_id is null or v_id=any(v_ids) then raise exception '添付画像の指定が重複または不足しています。'; end if;
    v_ids:=array_append(v_ids,v_id); v_position:=v_position+1;
    if x?'data' then
      v_name:=btrim(coalesce(x->>'name','')); v_encoded:=coalesce(x->>'data','');
      if length(v_name) not between 1 and 160 or length(v_encoded) not between 4 and 1000000 then raise exception '添付画像の名前またはサイズが不正です。'; end if;
      v_data:=decode(v_encoded,'base64');
      if octet_length(v_data)<4 or substring(v_data from 1 for 3)<>decode('ffd8ff','hex')
        or substring(v_data from octet_length(v_data)-1 for 2)<>decode('ffd9','hex') then raise exception '添付できるのはJPEG画像です。'; end if;
      insert into public.orders_attachments(id,order_id,name,image_data,position,created_by)
        values(v_id,p_order_id,v_name,v_data,v_position,p_worker_id)
        on conflict(id) do nothing;
      if not found then raise exception '添付画像はすでに使用されています。'; end if;
    else
      update public.orders_attachments set position=v_position where id=v_id and order_id=p_order_id;
      if not found then raise exception 'この注文の添付画像ではありません。'; end if;
    end if;
  end loop;
  delete from public.orders_attachments where order_id=p_order_id and not(id=any(v_ids));
end; $$;

create or replace function public.orders_save(p_worker_id text,p_order_id uuid,p_revision integer,p_header jsonb,p_items jsonb,p_submit boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.orders_orders; c public.orders_clients; p public.orders_products; d public.orders_client_deliveries;
  x jsonb; n integer:=0; q numeric; v_id uuid; v_new boolean; v_before jsonb;
  v_delivery_id uuid; v_delivery_name text; v_delivery_address text; v_delivery_phone text; v_ordered_on date;
  v_packing jsonb; v_saved_item boolean; v_loose numeric; v_previous_item jsonb;
begin
  perform orders_private.require_user(p_worker_id,'operator');
  if p_order_id is null or p_submit is null or p_header is null or jsonb_typeof(p_header)<>'object'
    or p_items is null or jsonb_typeof(p_items)<>'array' then raise exception '注文データが不正です。'; end if;
  if jsonb_array_length(p_items) not between 1 and 100 then raise exception '明細は1～100行で登録してください。'; end if;
  select * into r from public.orders_orders where id=p_order_id for update;
  v_new:=not found;
  if v_new then
    if p_revision<>0 or p_revision is null then raise exception '注文が見つかりません。'; end if;
  else
    if r.revision is distinct from p_revision then raise exception '他の担当者が更新しました。注文を開き直してください。' using errcode='40001'; end if;
    if r.status not in ('draft','returned') then raise exception '承認待ち・確定済みの注文は書き換えできません。'; end if;
    if r.created_by<>p_worker_id and not public.business_can('black_garlic_shipping','admin') then raise exception '登録担当者以外は変更できません。' using errcode='42501'; end if;
    v_before:=jsonb_build_object('header',to_jsonb(r),'items',coalesce((select jsonb_agg(to_jsonb(i) order by position) from public.orders_items i where order_id=p_order_id),'[]'));
  end if;
  select * into c from public.orders_clients where id=(p_header->>'client_id')::uuid for share;
  if not found or (not c.active and c.id is distinct from r.client_id) then raise exception '取引先を選択してください。'; end if;
  v_delivery_id:=nullif(p_header->>'delivery_id','')::uuid;
  -- Keep the saved destination snapshot unless a different destination or refreshed details are selected.
  if not v_new and c.id=r.client_id and v_delivery_id is not distinct from r.delivery_id
    and p_header->>'delivery_name'=r.delivery_name and p_header->>'delivery_address'=r.delivery_address
    and p_header->>'delivery_phone'=r.delivery_phone then
    v_delivery_name:=r.delivery_name; v_delivery_address:=r.delivery_address; v_delivery_phone:=r.delivery_phone;
  else
    if v_delivery_id=c.id then
      insert into public.orders_client_deliveries(id,client_id,name,postal_code,address,phone,active,position)
        values(c.id,c.id,left(concat_ws(' ',c.name,nullif(c.store_name,'')),160),c.postal_code,c.address,c.phone,true,0)
        on conflict(id) do nothing;
    end if;
    select * into d from public.orders_client_deliveries where id=v_delivery_id and client_id=c.id and active for share;
    if not found then raise exception '取引先に登録された納品先を選択してください。'; end if;
    if v_delivery_id=c.id then
      v_delivery_name:=left(concat_ws(' ',c.name,nullif(c.store_name,'')),160);
      v_delivery_address:=concat_ws(' ',nullif(c.postal_code,''),nullif(c.address,'')); v_delivery_phone:=c.phone;
    else
      v_delivery_name:=d.name; v_delivery_address:=concat_ws(' ',nullif(d.postal_code,''),nullif(d.address,'')); v_delivery_phone:=d.phone;
    end if;
  end if;
  if nullif(p_header->>'requested_ship_date','') is null then raise exception '出荷日を入力してください。'; end if;
  v_ordered_on:=coalesce(r.ordered_on,nullif(p_header->>'ordered_on','')::date,(now() at time zone 'Asia/Tokyo')::date);
  if v_new then
    insert into public.orders_orders(id,client_id,client_name,delivery_id,delivery_name,delivery_address,delivery_phone,
      ordered_on,requested_ship_date,client_reference,notes,status,created_by)
    values(p_order_id,c.id,concat_ws(' ',c.name,nullif(c.store_name,'')),v_delivery_id,v_delivery_name,v_delivery_address,
      v_delivery_phone,v_ordered_on,(p_header->>'requested_ship_date')::date,
      '',coalesce(p_header->>'notes',''),'draft',p_worker_id);
  end if;
  for x in select value from jsonb_array_elements(p_items) loop
    v_id:=(x->>'id')::uuid; q:=coalesce((x->>'quantity')::numeric,0);
    if v_id is null or q<0 or q<>round(q,3) or q>99999999999.999 then raise exception '注文ケース数は0以上の数値（小数3桁まで）で入力してください。'; end if;
    if exists(select 1 from public.orders_items where id=v_id and order_id<>p_order_id) then raise exception '明細IDが不正です。'; end if;
    select * into p from public.orders_products where id=(x->>'product_id')::uuid for share;
    if not found then raise exception '商品を選択してください。'; end if;
    v_saved_item:=not v_new and c.id=r.client_id and exists(
      select 1 from public.orders_items where order_id=p_order_id and id=v_id and product_id=p.id);
    if not v_saved_item and (not p.active or p.archived_at is not null or not exists(
      select 1 from public.orders_client_products where client_id=c.id and product_id=p.id)) then
      raise exception '取引先に登録されている取扱商品を選択してください。';
    end if;
    n:=n+1;
  end loop;
  delete from public.orders_items where order_id=p_order_id;
  n:=0;
  for x in select value from jsonb_array_elements(p_items) loop
    select * into p from public.orders_products where id=(x->>'product_id')::uuid;
    select cp.packing into v_packing from public.orders_client_products cp where cp.client_id=c.id and cp.product_id=p.id;
    if p.pack_size is not null then
      v_packing:=coalesce(v_packing,'{}'::jsonb)||jsonb_build_object('pack_size',p.pack_size);
    end if;
    v_previous_item:=null;
    if not v_new and c.id=r.client_id then
      select old.item into v_previous_item from jsonb_array_elements(v_before->'items') as old(item)
        where old.item->>'id'=x->>'id' and old.item->>'product_id'=p.id::text;
      if found then
        v_packing:=coalesce(nullif(v_previous_item->'packing_snapshot','null'::jsonb),v_packing,jsonb_build_object('pack_size',p.pack_size));
      end if;
    end if;
    q:=coalesce((x->>'quantity')::numeric,0);
    v_loose:=coalesce((case when x?'loose_quantity' then x else v_previous_item end->>'loose_quantity')::numeric,0);
    if v_loose<0 or v_loose<>trunc(v_loose) or v_loose>99999999999 then raise exception 'バラは0以上の整数で入力してください。'; end if;
    if q=0 and v_loose=0 then raise exception '注文ケース数またはバラの数量を入力してください。'; end if;
    v_packing:=coalesce(v_packing,'{"pack_size":null}'::jsonb);
    n:=n+1;
    insert into public.orders_items(id,order_id,product_id,product_code,product_name,specification,unit,quantity,loose_quantity,position,updated_by,packing_snapshot)
      values((x->>'id')::uuid,p_order_id,p.id,p.code,p.name,p.specification,p.unit,q,v_loose,n,p_worker_id,v_packing);
  end loop;
  if p_header?'attachments' then perform orders_private.save_attachments(p_worker_id,p_order_id,p_header->'attachments'); end if;
  update public.orders_orders set client_id=c.id,client_name=concat_ws(' ',c.name,nullif(c.store_name,'')),
    delivery_id=v_delivery_id,delivery_name=v_delivery_name,delivery_address=v_delivery_address,delivery_phone=v_delivery_phone,
    requested_ship_date=(p_header->>'requested_ship_date')::date,
    arrival_date=case when p_header?'arrival_date' then nullif(p_header->>'arrival_date','')::date else r.arrival_date end,
    notes=coalesce(p_header->>'notes',''),
    status=case when p_submit then 'pending' else 'draft' end,submitted_at=case when p_submit then now() else null end,return_reason=''
    where id=p_order_id;
  perform orders_private.event(p_order_id,p_worker_id,case when p_submit then 'submitted' when v_new then 'created' else 'saved' end,jsonb_build_object('before',v_before));
  return public.orders_detail(p_worker_id,p_order_id);
end; $$;

create or replace function public.orders_delete_order(p_worker_id text,p_order_id uuid,p_revision integer)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.orders_orders;
begin
  perform orders_private.require_user(p_worker_id,'admin');
  r:=orders_private.lock_order(p_worker_id,p_order_id,p_revision);
  if r.status<>'cancelled' then raise exception '取消済みの注文だけ完全削除できます。'; end if;
  if exists(select 1 from public.orders_shipments where order_id=r.id and voided_at is null) then
    raise exception '有効な出荷記録がある注文は削除できません。';
  end if;
  delete from public.orders_shipment_items i using public.orders_shipments s where i.shipment_id=s.id and s.order_id=r.id;
  delete from public.orders_shipments where order_id=r.id;
  delete from public.orders_attachments where order_id=r.id;
  delete from public.orders_events where order_id=r.id;
  delete from public.orders_items where order_id=r.id;
  delete from public.orders_orders where id=r.id;
  perform orders_private.event(null,p_worker_id,'delete_order',jsonb_build_object('order_no',r.order_no));
  return true;
end; $$;
revoke all on function public.orders_delete_order(text,uuid,integer) from public,anon,authenticated;
grant execute on function public.orders_delete_order(text,uuid,integer) to anon,authenticated;

create or replace function orders_private.decide(p_worker_id text,p_order_id uuid,p_revision integer,p_action text,p_reason text,p_carrier_id uuid,p_new_carrier_name text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.orders_orders; c public.orders_carriers;
  v_name text:=btrim(coalesce(p_new_carrier_name,''));
begin
  r:=orders_private.lock_order(p_worker_id,p_order_id,p_revision);
  if not orders_private.can_approve() then raise exception '注文承認の権限がありません。' using errcode='42501'; end if;
  if p_action is null or p_action not in ('approve','return','cancel') then raise exception '操作が不正です。'; end if;
  if p_action in ('approve','return') and r.status<>'pending' then raise exception '承認待ちの注文だけ操作できます。'; end if;
  if p_action in ('return','cancel') and nullif(btrim(p_reason),'') is null then raise exception '理由を入力してください。'; end if;
  if p_action='cancel' then
    if r.status='cancelled' or exists(select 1 from public.orders_shipments where order_id=p_order_id and voided_at is null) then raise exception '出荷記録がある注文は取消できません。先に出荷記録を取消してください。'; end if;
  end if;
  if p_action='approve' then
    if p_carrier_id is not null and p_new_carrier_name is not null then raise exception '既存の配送業者か新規の配送業者のどちらかを指定してください。'; end if;
    if p_carrier_id is not null then
      select * into c from public.orders_carriers where id=p_carrier_id and active for share;
      if not found then raise exception '配送業者が利用できません。'; end if;
    elsif p_new_carrier_name is not null then
      if length(v_name) not between 1 and 160 then raise exception '配送業者名を入力してください。'; end if;
      perform pg_advisory_xact_lock(20261121,1);
      if exists(select 1 from public.orders_carriers where lower(btrim(name))=lower(v_name)) then
        raise exception '同じ名前の配送業者が登録済みです。一覧から選択してください。';
      end if;
      c.id:=gen_random_uuid();
      insert into public.orders_carriers(id,code,name) values(c.id,'D-'||c.id::text,v_name) returning * into c;
      perform orders_private.event(null,p_worker_id,'entry_master',jsonb_build_object('kind','carriers','id',c.id));
    end if;
  end if;
  update public.orders_orders set status=case p_action when 'approve' then 'confirmed' when 'return' then 'returned' else 'cancelled' end,
    approved_by=case when p_action='approve' then p_worker_id else approved_by end,
    approved_at=case when p_action='approve' then now() else approved_at end,
    return_reason=case when p_action='return' then btrim(p_reason) else return_reason end,
    planned_carrier_id=case when p_action='approve' then c.id else planned_carrier_id end,
    planned_carrier_name=case when p_action='approve' then coalesce(c.name,'') else planned_carrier_name end where id=p_order_id;
  perform orders_private.event(p_order_id,p_worker_id,case p_action when 'approve' then 'approved' when 'return' then 'returned' else 'cancelled' end,jsonb_build_object('reason',coalesce(p_reason,'')));
  return public.orders_detail(p_worker_id,p_order_id);
end; $$;
create or replace function public.orders_decide(p_worker_id text,p_order_id uuid,p_revision integer,p_action text,p_reason text default '')
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select orders_private.decide(p_worker_id,p_order_id,p_revision,p_action,p_reason,null,null);
$$;
create or replace function public.orders_approve(p_worker_id text,p_order_id uuid,p_revision integer,p_carrier_id uuid default null,p_new_carrier_name text default null)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select orders_private.decide(p_worker_id,p_order_id,p_revision,'approve','',p_carrier_id,p_new_carrier_name);
$$;
create or replace function public.orders_progress(p_worker_id text,p_order_id uuid,p_revision integer,p_item_id uuid,p_status text,p_note text default '')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.orders_orders;
begin
  r:=orders_private.lock_order(p_worker_id,p_order_id,p_revision);
  if r.status<>'confirmed' then raise exception '確定済みの注文だけ進捗を更新できます。'; end if;
  if p_status is null or p_status not in ('unstarted','working','ready') then raise exception '進捗が不正です。'; end if;
  if not exists(select 1 from orders_private.item_summary where id=p_item_id and order_id=p_order_id
    and (shipped_quantity<quantity or shipped_loose_quantity<loose_quantity)) then raise exception '未出荷の明細が見つかりません。'; end if;
  update public.orders_items set work_status=p_status,work_note=left(coalesce(p_note,''),2000),updated_by=p_worker_id,updated_at=now() where id=p_item_id;
  perform orders_private.event(p_order_id,p_worker_id,'progress',jsonb_build_object('item_id',p_item_id,'status',p_status,'note',coalesce(p_note,'')));
  return public.orders_detail(p_worker_id,p_order_id);
end; $$;
create or replace function public.orders_ship(p_worker_id text,p_order_id uuid,p_revision integer,p_shipment_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.orders_orders; c public.orders_carriers; s public.orders_shipments; x jsonb; i record; n integer:=0; q numeric; v_loose numeric;
begin
  perform orders_private.require_user(p_worker_id,'operator');
  select * into s from public.orders_shipments where id=p_shipment_id;
  if found then
    if s.order_id=p_order_id and s.created_by=p_worker_id and s.request_payload=p_data then return public.orders_detail(p_worker_id,p_order_id); end if;
    raise exception '出荷IDが重複しています。';
  end if;
  r:=orders_private.lock_order(p_worker_id,p_order_id,p_revision);
  if r.status<>'confirmed' then raise exception '確定済みの注文だけ出荷できます。'; end if;
  if p_shipment_id is null or p_data is null or nullif(p_data->>'shipped_on','') is null then raise exception '出荷日を入力してください。'; end if;
  if (p_data->>'shipped_on')::date<r.ordered_on then raise exception '出荷日は注文日以降を指定してください。'; end if;
  if p_data->'items' is null or jsonb_typeof(p_data->'items')<>'array' or jsonb_array_length(p_data->'items') not between 1 and 100 then raise exception '出荷する明細を指定してください。'; end if;
  if nullif(p_data->>'carrier_id','') is not null then
    select * into c from public.orders_carriers where id=(p_data->>'carrier_id')::uuid and active;
    if not found then raise exception '配送業者が利用できません。'; end if;
  end if;
  insert into public.orders_shipments(id,order_id,shipped_on,carrier_id,carrier_name,tracking_no,notes,created_by,request_payload)
    values(p_shipment_id,p_order_id,(p_data->>'shipped_on')::date,c.id,coalesce(c.name,''),left(coalesce(p_data->>'tracking_no',''),120),left(coalesce(p_data->>'notes',''),2000),p_worker_id,p_data);
  for x in select value from jsonb_array_elements(p_data->'items') loop
    q:=coalesce((x->>'quantity')::numeric,0);
    v_loose:=coalesce((x->>'loose_quantity')::numeric,0);
    select * into i from orders_private.item_summary where id=(x->>'item_id')::uuid and order_id=p_order_id;
    if not found or i.work_status<>'ready' then raise exception '出荷準備完了の明細だけ出荷できます。'; end if;
    if q<0 or q<>round(q,3) or q>i.quantity-i.shipped_quantity
      or v_loose<0 or v_loose<>trunc(v_loose) or v_loose>i.loose_quantity-i.shipped_loose_quantity
      or (q=0 and v_loose=0) then raise exception '出荷数量が未出荷残数を超えているか、数量が不正です。'; end if;
    insert into public.orders_shipment_items(shipment_id,item_id,quantity,loose_quantity) values(p_shipment_id,i.id,q,v_loose);
    n:=n+1;
  end loop;
  perform orders_private.event(p_order_id,p_worker_id,'shipped',jsonb_build_object('shipment_id',p_shipment_id,'lines',n));
  return public.orders_detail(p_worker_id,p_order_id);
end; $$;
create or replace function public.orders_void_shipment(p_worker_id text,p_order_id uuid,p_revision integer,p_shipment_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform orders_private.lock_order(p_worker_id,p_order_id,p_revision);
  if not orders_private.can_approve() then raise exception '注文承認の権限がありません。' using errcode='42501'; end if;
  if nullif(btrim(p_reason),'') is null then raise exception '出荷取消の理由を入力してください。'; end if;
  update public.orders_shipments set voided_at=now(),voided_by=p_worker_id,void_reason=btrim(p_reason) where id=p_shipment_id and order_id=p_order_id and voided_at is null;
  if not found then raise exception '取消できる出荷記録が見つかりません。'; end if;
  perform orders_private.event(p_order_id,p_worker_id,'shipment_voided',jsonb_build_object('shipment_id',p_shipment_id,'reason',p_reason));
  return public.orders_detail(p_worker_id,p_order_id);
end; $$;

create or replace function orders_private.save_master(p_worker_id text,p_kind text,p_id uuid,p_revision integer,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_id uuid:=coalesce(p_id,gen_random_uuid()); v_exists boolean; v_revision integer;
  v_code text:=btrim(p_data->>'code'); v_name text:=btrim(p_data->>'name');
  r public.orders_products; c public.orders_clients; v_unit text; v_pack integer; v_case integer; v_band integer; v_notes text;
  v_carrier uuid; v_products uuid[]; v_postal text; v_text text;
  v_link jsonb; v_product_id uuid;
  v_delivery_ids uuid[]:='{}'; v_delivery_id uuid; v_delivery jsonb; v_position integer:=0;
  v_duplicates integer; v_warnings jsonb:='[]'; v_limit integer; v_method text; v_format text;
begin
  perform pg_advisory_xact_lock(20261121,1);
  if p_kind is null or p_kind not in ('clients','products','carriers') then raise exception 'マスタが不正です。'; end if;
  if p_kind='products' then
    v_code:=coalesce(v_code,'');
    if length(v_code)>40 then raise exception 'JANコードは40文字以内で入力してください。'; end if;
    if v_name is null or length(v_name) not between 1 and 160 then raise exception '商品名を入力してください。'; end if;
  elsif p_kind='clients' then
    if v_name is null or length(v_name) not between 1 and 160 then raise exception '取引先名を入力してください。'; end if;
  elsif v_code is null or length(v_code) not between 1 and 40 or v_name is null or length(v_name) not between 1 and 160 then
    raise exception 'コード・名称を入力してください。';
  end if;
  execute format('select revision from public.%I where id=$1 for update','orders_'||p_kind) into v_revision using v_id;
  v_exists:=v_revision is not null;
  if (v_exists and v_revision is distinct from p_revision) or (not v_exists and coalesce(p_revision,0)<>0) then raise exception 'マスタが更新されています。開き直してください。' using errcode='40001'; end if;
  if p_kind='products' then
    select * into r from public.orders_products where id=v_id;
    if r.archived_at is not null then raise exception '保管済みの商品は更新できません。'; end if;
    v_unit:=case when p_data?'unit' then nullif(btrim(p_data->>'unit'),'') else coalesce(r.unit,'個') end;
    if coalesce(p_data->>'department','') not in ('dry','black','processed','unclassified') or v_unit is null then raise exception 'カテゴリを選択してください。'; end if;
    v_text:=nullif(btrim(p_data->>'pack_size'),'');
    if v_text is not null and v_text!~'^[0-9]{1,6}$' then raise exception '入数は1～999999の整数で入力してください。'; end if;
    v_pack:=case when p_data?'pack_size' then v_text::integer else r.pack_size end;
    v_text:=nullif(btrim(p_data->>'case_pack_size'),'');
    if v_text is not null and v_text!~'^[0-9]{1,6}$' then raise exception '大箱入数は1～999999の整数で入力してください。'; end if;
    v_case:=case when p_data?'case_pack_size' then v_text::integer else r.case_pack_size end;
    v_text:=nullif(btrim(p_data->>'band_box_count'),'');
    if v_text is not null and v_text!~'^[0-9]{1,6}$' then raise exception 'バンドは1～999999の整数で入力してください。'; end if;
    v_band:=case when p_data?'band_box_count' then v_text::integer else r.band_box_count end;
    if v_band<=0 then raise exception 'バンドは1以上の整数で入力してください。'; end if;
    v_notes:=coalesce(p_data->>'notes',r.notes,'');
    if length(v_notes)>2000 then raise exception '備考は2000文字以内で入力してください。'; end if;
    if v_pack<=0 or v_case<=0 then raise exception '入数・大箱入数は1以上の整数で入力してください。'; end if;
    if v_exists and r.unit<>v_unit and exists(select 1 from public.orders_items where product_id=v_id) then
      raise exception '注文で使用済みの商品の数量単位は変更できません。';
    end if;
    if v_exists and r.department<>'unclassified' and p_data->>'department'='unclassified' and exists(select 1 from public.orders_items where product_id=v_id) then
      raise exception '注文で使用済みの商品にはカテゴリを設定してください。';
    end if;
    v_text:=nullif(btrim(p_data->>'parcel_case_limit'),'');
    if v_text is not null and v_text!~'^[0-9]{1,6}$' then raise exception '1個口の上限は1～999999の整数です。'; end if;
    v_limit:=case when p_data?'parcel_case_limit' then v_text::integer else r.parcel_case_limit end;
    v_method:=case when p_data?'packing_method' then nullif(p_data->>'packing_method','') else r.packing_method end;
    if v_limit<=0 or (v_method is not null and (v_method not in ('outer_box','band') or v_limit is null)) then
      raise exception '1個口の上限とまとめ方を確認してください。';
    end if;
    v_format:=coalesce(p_data->>'case_format',r.case_format,'');
    if length(v_format)>200 then raise exception '1ケースの荷姿は200文字以内です。'; end if;
    insert into public.orders_products(id,code,name,specification,department,unit,pack_size,case_pack_size,band_box_count,notes,active,case_format,parcel_case_limit,packing_method)
      values(v_id,v_code,v_name,left(coalesce(p_data->>'specification',''),200),p_data->>'department',v_unit,v_pack,v_case,v_band,v_notes,coalesce((p_data->>'active')::boolean,true),v_format,v_limit,v_method)
      on conflict(id) do update set code=excluded.code,name=excluded.name,specification=excluded.specification,department=excluded.department,unit=excluded.unit,
        pack_size=excluded.pack_size,case_pack_size=excluded.case_pack_size,band_box_count=excluded.band_box_count,notes=excluded.notes,active=excluded.active,
        case_format=excluded.case_format,parcel_case_limit=excluded.parcel_case_limit,packing_method=excluded.packing_method,
        revision=orders_products.revision+1,updated_at=now();
  elsif p_kind='clients' then
    select * into c from public.orders_clients where id=v_id;
    if v_exists then
      v_code:=c.code;
    else
      -- All client creation paths hold the same transaction lock, so a failed save does not consume a number.
      update orders_private.client_code_counter counter
        set last_code=greatest(counter.last_code,(select coalesce(max(case when client.code~'^[0-9]+$'
          then client.code::numeric end),0) from public.orders_clients client))+1
        where singleton returning last_code::text into v_code;
      v_code:=lpad(v_code,greatest(4,length(v_code)),'0');
    end if;
    v_carrier:=case when p_data?'default_carrier_id' then nullif(p_data->>'default_carrier_id','')::uuid else c.default_carrier_id end;
    if v_carrier is not null and not exists(select 1 from public.orders_carriers where id=v_carrier and (active or id=c.default_carrier_id)) then raise exception '基本の配送業者を選択し直してください。'; end if;
    v_postal:=case when p_data?'postal_code' then btrim(coalesce(p_data->>'postal_code','')) else coalesce(c.postal_code,'') end;
    v_postal:=translate(v_postal,'０１２３４５６７８９－','0123456789-');
    if v_postal<>'' and v_postal!~'^[0-9]{3}-?[0-9]{4}$' then raise exception '郵便番号は7桁の数字で入力してください。'; end if;
    if length(v_postal)=7 then v_postal:=left(v_postal,3)||'-'||right(v_postal,4); end if;
    if p_data?'product_ids' then
      if jsonb_typeof(p_data->'product_ids') is distinct from 'array' then raise exception '取扱商品を選択してください。'; end if;
      select coalesce(array_agg(distinct value::uuid),'{}'::uuid[]) into v_products from jsonb_array_elements_text(p_data->'product_ids');
      if exists(select 1 from unnest(v_products) x(id) left join public.orders_products p on p.id=x.id
        where p.id is null or (not p.active and not exists(select 1 from public.orders_client_products cp where cp.client_id=v_id and cp.product_id=p.id))) then raise exception '取扱商品に利用できない商品があります。'; end if;
    end if;
    insert into public.orders_clients(id,code,name,store_name,contact_name,phone,postal_code,address,default_carrier_id,active)
      values(v_id,v_code,v_name,left(coalesce(p_data->>'store_name',c.store_name,''),160),left(coalesce(p_data->>'contact_name',c.contact_name,''),100),left(coalesce(p_data->>'phone',c.phone,''),60),v_postal,left(coalesce(p_data->>'address',c.address,''),500),v_carrier,coalesce((p_data->>'active')::boolean,true))
      on conflict(id) do update set code=excluded.code,name=excluded.name,store_name=excluded.store_name,contact_name=excluded.contact_name,phone=excluded.phone,postal_code=excluded.postal_code,address=excluded.address,default_carrier_id=excluded.default_carrier_id,active=excluded.active,revision=orders_clients.revision+1,updated_at=now();
    if p_data?'product_ids' then
      delete from public.orders_client_products where client_id=v_id and not (product_id=any(v_products));
      insert into public.orders_client_products(client_id,product_id) select v_id,x from unnest(v_products) x on conflict do nothing;
    end if;
    if p_data?'product_packing' then
      if jsonb_typeof(p_data->'product_packing') is distinct from 'object' then raise exception '取扱商品の梱包情報が不正です。'; end if;
      for v_product_id,v_link in select key::uuid,value from jsonb_each(p_data->'product_packing') loop
        v_text:=nullif(btrim(v_link->>'pack_size'),'');
        if v_text is not null and v_text!~'^[1-9][0-9]{0,5}$' then raise exception '入数は1～999999の整数で入力してください。'; end if;
        v_pack:=v_text::integer;
        v_text:=nullif(btrim(v_link->>'parcel_case_limit'),'');
        if v_text is not null and v_text!~'^[1-9][0-9]{0,5}$' then raise exception '1個口の上限は1～999999の整数です。'; end if;
        v_limit:=v_text::integer;
        v_method:=nullif(v_link->>'packing_method','');
        v_format:=btrim(coalesce(v_link->>'case_format',''));
        if jsonb_typeof(v_link) is distinct from 'object' or length(v_format)>200
          or (v_method is not null and (v_method not in ('outer_box','band') or v_limit is null)) then
          raise exception '取扱商品の荷姿・1個口の上限・まとめ方を確認してください。';
        end if;
        v_carrier:=nullif(v_link->>'carrier_id','')::uuid;
        if v_carrier is not null and not exists(select 1 from public.orders_carriers where id=v_carrier) then
          raise exception '取扱商品の配送業者を選び直してください。';
        end if;
        if greatest(length(v_link->>'delivery_slip'),length(v_link->>'handling_notes'),length(v_link->>'shipping_instructions'))>2000 then
          raise exception '納品書・注意事項・配送方法の補足は各2000文字以内で入力してください。';
        end if;
        update public.orders_client_products set packing=coalesce(packing,'{}'::jsonb)
          ||(case when v_link?|array['pack_size','parcel_case_limit','packing_method','case_format'] then jsonb_build_object(
            'pack_size',v_pack,'parcel_case_limit',v_limit,'packing_method',v_method,'case_format',v_format) else '{}'::jsonb end)
          ||(select coalesce(jsonb_object_agg(key,case when key='carrier_id' then to_jsonb(v_carrier) else to_jsonb(value) end),'{}')
            from jsonb_each_text(v_link) where key in ('carrier_id','delivery_slip','handling_notes','shipping_instructions'))
          where client_id=v_id and product_id=v_product_id;
        if not found then raise exception '梱包情報を設定する商品を取扱商品に追加してください。'; end if;
      end loop;
    end if;
    insert into public.orders_client_deliveries(id,client_id,name,postal_code,address,phone,active,position)
      select client.id,client.id,left(concat_ws(' ',client.name,nullif(client.store_name,'')),160),client.postal_code,client.address,client.phone,true,0
      from public.orders_clients client where client.id=v_id
      on conflict(id) do update set name=excluded.name,postal_code=excluded.postal_code,address=excluded.address,
        phone=excluded.phone,active=true,position=0,updated_at=now() where orders_client_deliveries.client_id=v_id;
    if not found then raise exception '取引先の納品先IDが競合しています。'; end if;
    if p_data?'deliveries' then
      if jsonb_typeof(p_data->'deliveries') is distinct from 'array' then raise exception '納品先の形式が不正です。'; end if;
      if jsonb_array_length(p_data->'deliveries')>100 then raise exception '納品先は100件までです。'; end if;
      for v_delivery in select value from jsonb_array_elements(p_data->'deliveries') loop
        if jsonb_typeof(v_delivery)<>'object' then raise exception '納品先の形式が不正です。'; end if;
        v_delivery_id:=nullif(v_delivery->>'id','')::uuid;
        if v_delivery_id=v_id then continue; end if;
        if v_delivery_id is null or v_delivery_id=any(v_delivery_ids) then raise exception '納品先IDが不正です。'; end if;
        if exists(select 1 from public.orders_clients where id=v_delivery_id) then raise exception '取引先の納品先は自動設定されます。'; end if;
        if exists(select 1 from public.orders_client_deliveries where id=v_delivery_id and client_id<>v_id) then raise exception '別の取引先の納品先は登録できません。'; end if;
        if nullif(btrim(v_delivery->>'name'),'') is null or length(btrim(v_delivery->>'name'))>160 then raise exception '納品先名は160文字以内で入力してください。'; end if;
        if length(coalesce(v_delivery->>'address',''))>500 or length(coalesce(v_delivery->>'phone',''))>60 then raise exception '納品先の住所・電話番号が長すぎます。'; end if;
        v_postal:=translate(btrim(coalesce(v_delivery->>'postal_code','')),'０１２３４５６７８９－','0123456789-');
        if v_postal<>'' and v_postal!~'^[0-9]{3}-?[0-9]{4}$' then raise exception '納品先の郵便番号は7桁の数字で入力してください。'; end if;
        if length(v_postal)=7 then v_postal:=left(v_postal,3)||'-'||right(v_postal,4); end if;
        v_position:=v_position+1; v_delivery_ids:=array_append(v_delivery_ids,v_delivery_id);
        insert into public.orders_client_deliveries(id,client_id,name,postal_code,address,phone,active,position)
          values(v_delivery_id,v_id,btrim(v_delivery->>'name'),v_postal,btrim(coalesce(v_delivery->>'address','')),btrim(coalesce(v_delivery->>'phone','')),coalesce((v_delivery->>'active')::boolean,true),v_position)
          on conflict(id) do update set name=excluded.name,
            postal_code=case when v_delivery?'postal_code' then excluded.postal_code else orders_client_deliveries.postal_code end,
            address=case when v_delivery?'address' then excluded.address else orders_client_deliveries.address end,
            phone=case when v_delivery?'phone' then excluded.phone else orders_client_deliveries.phone end,
            active=excluded.active,position=excluded.position,updated_at=now()
          where orders_client_deliveries.client_id=excluded.client_id;
        if not found then raise exception '別の取引先の納品先は登録できません。'; end if;
      end loop;
      update public.orders_client_deliveries set active=false,updated_at=now() where client_id=v_id and id<>v_id and active and not(id=any(v_delivery_ids));
    end if;
  else
    insert into public.orders_carriers(id,code,name,active) values(v_id,v_code,v_name,coalesce((p_data->>'active')::boolean,true))
      on conflict(id) do update set code=excluded.code,name=excluded.name,active=excluded.active,revision=orders_carriers.revision+1,updated_at=now();
  end if;
  perform orders_private.event(null,p_worker_id,'master',jsonb_build_object('kind',p_kind,'id',v_id));
  if p_kind='products' and v_code<>'' then
    select count(*) into v_duplicates from public.orders_products where code=v_code and id<>v_id and archived_at is null;
    if v_duplicates>0 then
      v_warnings:=jsonb_build_array(format('JANコード「%s」は他の%s商品と重複しています。',v_code,v_duplicates));
    end if;
  end if;
  return v_warnings;
exception when unique_violation then raise exception '同じコード（商品はJANコード）が登録されています。';
end; $$;

create or replace function orders_private.decode_product_photo(p_photo text)
returns bytea language plpgsql immutable strict set search_path=pg_catalog as $$
declare v_photo bytea;
begin
  if length(p_photo)>1000000 then raise exception '商品写真が大きすぎます。'; end if;
  v_photo:=decode(p_photo,'base64');
  if octet_length(v_photo)<4 or substring(v_photo from 1 for 3)<>decode('ffd8ff','hex') then
    raise exception '商品写真はJPEG形式です。';
  end if;
  return v_photo;
end; $$;

create or replace function public.orders_save_master(p_worker_id text,p_kind text,p_id uuid,p_revision integer,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_warnings jsonb; v_id uuid:=coalesce(p_id,gen_random_uuid()); v_photo bytea; v_photo_2 bytea;
begin
  perform orders_private.require_user(p_worker_id,'admin');
  if p_kind='products' and p_data->>'photo_data' is not null then
    v_photo:=orders_private.decode_product_photo(p_data->>'photo_data');
  end if;
  if p_kind='products' and p_data->>'photo_data_2' is not null then
    v_photo_2:=orders_private.decode_product_photo(p_data->>'photo_data_2');
  end if;
  v_warnings:=orders_private.save_master(p_worker_id,p_kind,v_id,p_revision,p_data-array['photo_data','photo_data_2']);
  if v_photo is not null or v_photo_2 is not null then
    insert into public.orders_product_photos as stored(product_id,image_data,image_data_2) values(v_id,v_photo,v_photo_2)
    on conflict(product_id) do update set
      image_data=coalesce(excluded.image_data,stored.image_data),rotation=case when v_photo is null then stored.rotation else 0 end,
      image_data_2=coalesce(excluded.image_data_2,stored.image_data_2),rotation_2=case when v_photo_2 is null then stored.rotation_2 else 0 end;
  end if;
  return public.orders_bootstrap(p_worker_id)||jsonb_build_object('warnings',v_warnings);
end; $$;

create or replace function public.orders_rotate_product_photo_slot(p_worker_id text,p_product_id uuid,p_revision integer,p_rotation integer,p_slot integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_revision integer; v_rotation integer;
begin
  perform orders_private.require_user(p_worker_id,'admin');
  if p_rotation is null or p_rotation not in (0,90,180,270) then raise exception '写真の回転角度が不正です。'; end if;
  if p_slot is null or p_slot not in (1,2) then raise exception '写真の指定が不正です。'; end if;
  select revision into v_revision from public.orders_products
    where id=p_product_id and archived_at is null for update;
  if not found then raise exception '対象の商品が見つかりません。'; end if;
  if v_revision is distinct from p_revision then raise exception '商品が更新されています。開き直してください。' using errcode='40001'; end if;
  select case p_slot when 1 then rotation else rotation_2 end into v_rotation
    from public.orders_product_photos where product_id=p_product_id
      and case p_slot when 1 then image_data is not null else image_data_2 is not null end;
  if not found then raise exception '商品写真がありません。'; end if;
  if v_rotation<>p_rotation then
    update public.orders_product_photos set rotation=case when p_slot=1 then p_rotation else rotation end,
      rotation_2=case when p_slot=2 then p_rotation else rotation_2 end where product_id=p_product_id;
    update public.orders_products set revision=revision+1,updated_at=now()
      where id=p_product_id returning revision into v_revision;
    perform orders_private.event(null,p_worker_id,'product_photo_rotated',jsonb_build_object('product_id',p_product_id,'rotation',p_rotation,'slot',p_slot));
  end if;
  return jsonb_build_object('photo_rotation',p_rotation,'revision',v_revision);
end; $$;
revoke all on function public.orders_rotate_product_photo_slot(text,uuid,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.orders_rotate_product_photo_slot(text,uuid,integer,integer,integer) to anon,authenticated;
create or replace function public.orders_rotate_product_photo(p_worker_id text,p_product_id uuid,p_revision integer,p_rotation integer)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select public.orders_rotate_product_photo_slot(p_worker_id,p_product_id,p_revision,p_rotation,1);
$$;
revoke all on function public.orders_rotate_product_photo(text,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.orders_rotate_product_photo(text,uuid,integer,integer) to anon,authenticated;

create or replace function public.orders_delete_product(p_worker_id text,p_product_id uuid,p_revision integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_product public.orders_products;
begin
  perform orders_private.require_user(p_worker_id,'admin');
  perform pg_advisory_xact_lock(20261121,1);
  select * into v_product from public.orders_products
    where id=p_product_id and archived_at is null for update;
  if not found then raise exception '対象の商品が見つかりません。商品一覧を更新してください。'; end if;
  if v_product.revision is distinct from p_revision then raise exception '商品が更新されています。開き直してください。' using errcode='40001'; end if;
  if exists(select 1 from public.orders_items where product_id=p_product_id)
    or exists(select 1 from public.orders_client_products where product_id=p_product_id) then
    raise exception '注文または取引先で使用されている商品は削除できません。';
  end if;
  delete from public.orders_product_photos where product_id=p_product_id;
  delete from public.orders_products where id=p_product_id;
  perform orders_private.event(null,p_worker_id,'master',jsonb_build_object('kind','products','id',p_product_id,'action','deleted'));
  return public.orders_bootstrap(p_worker_id);
end; $$;

create or replace function public.orders_delete_client(p_worker_id text,p_client_id uuid,p_revision integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_client public.orders_clients;
begin
  perform orders_private.require_user(p_worker_id,'admin');
  perform pg_advisory_xact_lock(20261121,1);
  select * into v_client from public.orders_clients where id=p_client_id for update;
  if not found then raise exception '対象の取引先が見つかりません。取引先一覧を更新してください。'; end if;
  if v_client.revision is distinct from p_revision then
    raise exception '取引先が更新されています。開き直してください。' using errcode='40001';
  end if;
  if orders_private.client_in_use(p_client_id) then raise exception '注文で使用されている取引先は削除できません。'; end if;
  if v_client.code~'^[0-9]+$' then
    update orders_private.client_code_counter set last_code=greatest(last_code,v_client.code::numeric) where singleton;
  end if;
  delete from public.orders_client_products where client_id=p_client_id;
  delete from public.orders_client_deliveries where client_id=p_client_id;
  delete from public.orders_clients where id=p_client_id;
  perform orders_private.event(null,p_worker_id,'master',
    jsonb_build_object('kind','clients','id',p_client_id,'code',v_client.code,'action','deleted'));
  return public.orders_bootstrap(p_worker_id);
end; $$;

create or replace function public.orders_delete_unused_products(p_worker_id text,p_products jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_ids uuid[]; v_requested integer; v_deleted integer;
begin
  perform orders_private.require_user(p_worker_id,'admin');
  if jsonb_typeof(p_products) is distinct from 'array' then
    raise exception '削除対象が不正です。商品一覧を開き直してください。';
  end if;
  select count(distinct requested.id) into v_requested
    from jsonb_to_recordset(p_products) as requested(id uuid,revision integer);
  perform pg_advisory_xact_lock(20261121,1);
  -- Do not wait on products being used by an order transaction.
  select array(
    select p.id from public.orders_products p
    where p.archived_at is null and exists(
      select 1 from jsonb_to_recordset(p_products) as requested(id uuid,revision integer)
      where requested.id=p.id and requested.revision=p.revision
    )
    for update of p skip locked
  ) into v_ids;
  -- Recheck references after locking the rows, including orders saved since confirmation opened.
  select array(
    select p.id from unnest(v_ids) as p(id)
    where not exists(select 1 from public.orders_items i where i.product_id=p.id)
      and not exists(select 1 from public.orders_client_products c where c.product_id=p.id)
  ) into v_ids;
  delete from public.orders_product_photos where product_id=any(v_ids);
  delete from public.orders_products where id=any(v_ids);
  get diagnostics v_deleted=row_count;
  if v_deleted>0 then
    perform orders_private.event(null,p_worker_id,'master',
      jsonb_build_object('kind','products','ids',v_ids,'action','bulk_deleted'));
  end if;
  return jsonb_build_object('boot',public.orders_bootstrap(p_worker_id),
    'deleted',v_deleted,'skipped',v_requested-v_deleted);
end; $$;

create or replace function public.orders_create_entry_master(p_worker_id text,p_kind text,p_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_client public.orders_clients; v_client_id uuid; v_position integer; v_result jsonb;
  v_name text:=btrim(coalesce(p_data->>'name','')); v_postal text;
  v_address text:=btrim(coalesce(p_data->>'address','')); v_phone text:=btrim(coalesce(p_data->>'phone',''));
  v_request text:=md5(p_data::text);
begin
  perform orders_private.require_user(p_worker_id,'operator');
  if p_kind is null or p_kind not in ('clients','products','deliveries') or p_id is null
    or jsonb_typeof(p_data) is distinct from 'object' then raise exception '追加内容が不正です。'; end if;
  perform pg_advisory_xact_lock(20261121,1);
  if exists(select 1 from public.orders_events where kind='entry_master' and actor_id=p_worker_id
    and detail @> jsonb_build_object('kind',p_kind,'id',p_id,'request',v_request)) then
    return public.orders_bootstrap(p_worker_id);
  end if;
  if exists(select 1 from public.orders_clients where id=p_id)
    or exists(select 1 from public.orders_products where id=p_id)
    or exists(select 1 from public.orders_client_deliveries where id=p_id)
    or exists(select 1 from public.orders_carriers where id=p_id) then raise exception '追加先のIDはすでに使用されています。'; end if;

  if p_kind='products' then
    if coalesce(p_data->>'department','') not in ('dry','black','processed') then raise exception 'カテゴリを選択してください。'; end if;
    v_result:=orders_private.save_master(p_worker_id,'products',p_id,0,jsonb_build_object(
      'name',p_data->>'name','code',p_data->>'code','department',p_data->>'department','specification',p_data->>'specification',
      'pack_size',p_data->>'pack_size','case_pack_size',p_data->>'case_pack_size','band_box_count',p_data->>'band_box_count','notes',p_data->>'notes',
      'case_format',p_data->>'case_format','parcel_case_limit',p_data->>'parcel_case_limit','packing_method',p_data->>'packing_method'));
  elsif p_kind='clients' then
    v_result:=orders_private.save_master(p_worker_id,'clients',p_id,0,jsonb_build_object(
      'name',p_data->>'name','store_name',p_data->>'store_name','contact_name',p_data->>'contact_name',
      'phone',v_phone,'address',v_address,'postal_code',p_data->>'postal_code','default_carrier_id',p_data->>'default_carrier_id'));
  else
    v_client_id:=nullif(p_data->>'client_id','')::uuid;
    select * into v_client from public.orders_clients where id=v_client_id and active for update;
    if not found then raise exception '有効な取引先を選択し直してください。'; end if;
    if length(v_name) not between 1 and 160 or length(v_address)>500 or length(v_phone)>60 then
      raise exception '納品先名・住所・電話番号を確認してください。';
    end if;
    v_postal:=translate(btrim(coalesce(p_data->>'postal_code','')),'０１２３４５６７８９－','0123456789-');
    if v_postal<>'' and v_postal!~'^[0-9]{3}-?[0-9]{4}$' then raise exception '郵便番号は7桁の数字で入力してください。'; end if;
    if length(v_postal)=7 then v_postal:=left(v_postal,3)||'-'||right(v_postal,4); end if;
    if exists(select 1 from public.orders_client_deliveries where client_id=v_client_id and id<>v_client_id
      and lower(btrim(name))=lower(v_name) and btrim(address)=v_address and postal_code=v_postal and btrim(phone)=v_phone)
      or (lower(orders_private.client_destination(v_client_id)->>'name')=lower(v_name)
          and v_client.address=v_address and v_client.postal_code=v_postal and v_client.phone=v_phone) then
      raise exception '同じ納品先が登録済みです。一覧から選択してください。';
    end if;
    if (select count(*) from public.orders_client_deliveries where client_id=v_client_id and id<>v_client_id and active)>=100 then
      raise exception '追加の有効な納品先は100件までです。';
    end if;
    select coalesce(max(position),0)+1 into v_position from public.orders_client_deliveries where client_id=v_client_id;
    insert into public.orders_client_deliveries(id,client_id,name,postal_code,address,phone,position)
      values(p_id,v_client_id,v_name,v_postal,v_address,v_phone,v_position);
    update public.orders_clients set revision=revision+1,updated_at=now() where id=v_client_id;
  end if;
  perform orders_private.event(null,p_worker_id,'entry_master',jsonb_build_object('kind',p_kind,'id',p_id,'request',v_request));
  return public.orders_bootstrap(p_worker_id)||jsonb_build_object('warnings',coalesce(v_result,'[]'));
end; $$;

revoke all on all functions in schema orders_private from public,anon,authenticated;
create or replace function public.orders_import_product(p_worker_id text,p_key text,p_data jsonb,p_photo text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_id uuid:=gen_random_uuid(); v_photo bytea; v_keys text[]:=array[p_key];
  v_edition text:=p_data->>'photo_edition';
begin
  perform orders_private.require_user(p_worker_id,'admin');
  if p_key is null or p_key !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception '商品取込データが不正です。';
  end if;
  if v_edition is not null and v_edition not in ('新','旧') then raise exception '写真セルの新旧区分が不正です。'; end if;
  if p_data ? 'legacy_keys' then
    if jsonb_typeof(p_data->'legacy_keys') is distinct from 'array' then
      raise exception '取込済み商品の照合情報が不正です。';
    end if;
    if exists(select 1 from jsonb_array_elements(p_data->'legacy_keys') as old(key)
      where jsonb_typeof(old.key)<>'string' or (old.key#>>'{}') !~ '^[a-f0-9]{64}$') then
      raise exception '取込済み商品の照合情報が不正です。';
    end if;
    v_keys:=v_keys||array(select jsonb_array_elements_text(p_data->'legacy_keys'));
  end if;
  perform pg_advisory_xact_lock(20261121,1);
  if exists(
    select 1 from public.orders_product_photos photo
    join public.orders_products product on product.id=photo.product_id
    where photo.import_key=any(v_keys) and product.archived_at is null
  ) then return false; end if;
  v_photo:=orders_private.decode_product_photo(p_photo);
  perform orders_private.save_master(p_worker_id,'products',v_id,0,jsonb_build_object(
    'name',p_data->>'name','department','unclassified','case_format',p_data->>'case_format',
    'pack_size',p_data->>'pack_size','parcel_case_limit',p_data->>'parcel_case_limit','packing_method','',
    'notes',coalesce(v_edition,p_data->>'notes')));
  if v_edition is not null then
    update public.orders_products set photo_edition=v_edition where id=v_id;
  end if;
  if p_data ? 'packing_limits' then
    if jsonb_typeof(p_data->'packing_limits') is distinct from 'object' or exists(
      select 1 from jsonb_each(p_data->'packing_limits') setting
      where key not in ('outer_box','band') or jsonb_typeof(value) is distinct from 'array'
    ) or exists(
      select 1 from jsonb_each(p_data->'packing_limits') setting
      cross join lateral jsonb_array_elements(setting.value) v(value)
      where v.value::text !~ '^[1-9][0-9]{0,5}$'
    ) then raise exception 'まとめ方別の上限候補が不正です。'; end if;
    update public.orders_products set packing_limits=p_data->'packing_limits' where id=v_id;
  end if;
  insert into public.orders_product_photos(product_id,import_key,image_data,image_data_2)
    values(v_id,p_key,v_photo,orders_private.decode_product_photo(p_data->>'photo_data_2'));
  return true;
end; $$;

create or replace function public.orders_import_products(p_worker_id text,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r jsonb; v_added integer:=0; v_failures jsonb:='[]';
begin
  perform orders_private.require_user(p_worker_id,'admin');
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception '商品取込データが不正です。'; end if;
  if jsonb_array_length(p_rows) not between 1 and 20 then raise exception '1回の処理は1～20件です。'; end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    begin
      if public.orders_import_product(p_worker_id,r->>'key',r->'data',r->>'photo') then
        v_added:=v_added+1;
      end if;
    exception when others then
      v_failures:=v_failures||jsonb_build_array(jsonb_build_object('key',r->>'key','message',SQLERRM));
    end;
  end loop;
  return jsonb_build_object('added',v_added,'failures',v_failures);
end; $$;

create or replace function public.orders_import_clients(p_worker_id text,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare entry jsonb; item jsonb; client_ids uuid[]; item_ids uuid[];
  client_id_value uuid; carrier_id_value uuid; client_name_value text; carrier_name_value text;
  created boolean; changed integer; client_links integer; client_missing integer;
  added integer:=0; links integer:=0; missing integer:=0; failures jsonb:='[]';
begin
  perform orders_private.require_user(p_worker_id,'admin');
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception '取引先取込データが不正です。'; end if;
  if jsonb_array_length(p_rows) not between 1 and 20 then raise exception '1回の処理は1～20件です。'; end if;
  perform pg_advisory_xact_lock(20261121,1);
  for entry in select value from jsonb_array_elements(p_rows) loop
    begin
      client_name_value:=btrim(entry->>'name');
      if nullif(client_name_value,'') is null or length(client_name_value)>160
        or jsonb_typeof(entry->'products') is distinct from 'array' or jsonb_array_length(entry->'products')>500 then
        raise exception '取引先名または取扱商品の形式が不正です。';
      end if;
      select array_agg(c.id) into client_ids from public.orders_clients c
        where lower(regexp_replace(normalize(c.name,NFKC),'[[:space:]]','','g'))=
          lower(regexp_replace(normalize(client_name_value,NFKC),'[[:space:]]','','g'));
      if cardinality(client_ids)>1 then raise exception '同名の取引先が複数あるため、紐付け先を特定できません。'; end if;
      client_id_value:=client_ids[1];
      created:=client_id_value is null;
      if created then
        client_id_value:=gen_random_uuid();
        perform orders_private.save_master(p_worker_id,'clients',client_id_value,0,
          jsonb_build_object('name',client_name_value));
      elsif not exists(select 1 from public.orders_clients where id=client_id_value and active) then
        raise exception '同名の取引先が無効になっています。';
      end if;
      client_links:=0; client_missing:=0;
      for item in select value from jsonb_array_elements(entry->'products') loop
        if coalesce(item->>'product_key','') !~ '^[0-9a-f]{64}$'
          or greatest(length(item->>'delivery_slip'),length(item->>'handling_notes'),length(item->>'shipping_instructions'))>2000 then
          raise exception '取扱商品の形式が不正です。';
        end if;
        select array_agg(p.id) into item_ids from public.orders_product_photos f
          join public.orders_products p on p.id=f.product_id
          where f.import_key=item->>'product_key' and p.archived_at is null and p.active;
        if coalesce(cardinality(item_ids),0)<>1 then
          client_missing:=client_missing+1;
          continue;
        end if;
        carrier_id_value:=null;
        carrier_name_value:=nullif(btrim(item->>'carrier_name'),'');
        if carrier_name_value is not null then
          if length(carrier_name_value)>160 then raise exception '配送業者名が長すぎます。'; end if;
          select c.id into carrier_id_value from public.orders_carriers c
            where c.active and normalize(c.name,NFKC)=normalize(carrier_name_value,NFKC) order by c.code limit 1;
          if carrier_id_value is null and not exists(select 1 from public.orders_carriers c
            where normalize(c.name,NFKC)=normalize(carrier_name_value,NFKC)) then
            carrier_id_value:=gen_random_uuid();
            perform orders_private.save_master(p_worker_id,'carriers',carrier_id_value,0,
              jsonb_build_object('name',carrier_name_value,'code','XLS-'||md5(carrier_name_value)));
          end if;
        end if;
        insert into public.orders_client_products as cp(client_id,product_id,packing)
          values(client_id_value,item_ids[1],jsonb_build_object('carrier_id',carrier_id_value,
            'delivery_slip',coalesce(item->>'delivery_slip',''),'shipping_instructions',coalesce(item->>'shipping_instructions',''),
            'handling_notes',coalesce(item->>'handling_notes','')))
          on conflict(client_id,product_id) do update set packing=excluded.packing||coalesce(cp.packing,'{}')
            where cp.packing is distinct from (excluded.packing||coalesce(cp.packing,'{}'));
        get diagnostics changed=row_count;
        client_links:=client_links+changed;
      end loop;
      if client_links>0 then
        update public.orders_clients set revision=revision+1,updated_at=now() where id=client_id_value;
        perform orders_private.event(null,p_worker_id,'master',jsonb_build_object('kind','clients','id',client_id_value));
      end if;
      added:=added+created::int; links:=links+client_links; missing:=missing+client_missing;
    exception when others then
      failures:=failures||jsonb_build_array(jsonb_build_object('name',entry->>'name','message',SQLERRM));
    end;
  end loop;
  return jsonb_build_object('added',added,'links',links,'missing',missing,'failures',failures);
end; $$;

create or replace function public.orders_product_photo(p_worker_id text,p_product_id uuid)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform orders_private.require_user(p_worker_id,'viewer');
  return (select encode(image_data,'base64') from public.orders_product_photos where product_id=p_product_id);
end; $$;

create or replace function public.orders_product_photo_two(p_worker_id text,p_product_id uuid)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform orders_private.require_user(p_worker_id,'viewer');
  return (select encode(image_data_2,'base64') from public.orders_product_photos where product_id=p_product_id);
end; $$;
revoke all on function public.orders_product_photo_two(text,uuid) from public,anon,authenticated;
grant execute on function public.orders_product_photo_two(text,uuid) to anon,authenticated;

do $permissions$
declare r record;
begin
  for r in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('orders_bootstrap','orders_version','orders_list','orders_detail','orders_attachment','orders_save','orders_decide','orders_approve','orders_progress','orders_ship','orders_void_shipment','orders_save_master','orders_create_entry_master','orders_import_product','orders_import_products','orders_import_clients','orders_product_photo','orders_delete_product','orders_delete_client','orders_delete_unused_products') loop
    execute format('revoke all on function %s from public,anon,authenticated',r.signature);
    execute format('grant execute on function %s to anon,authenticated',r.signature);
  end loop;
end; $permissions$;
notify pgrst,'reload schema';
commit;
