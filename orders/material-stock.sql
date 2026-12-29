begin;
set local lock_timeout='5s';

alter table public.frozen_ingredient_materials add column if not exists reorder_level numeric(12,3)
  not null default 0 check (reorder_level>=0);
alter table public.orders_products add column if not exists stock_materials jsonb not null default '[]';

create table if not exists orders_private.shipment_material_usage (
  id bigint generated always as identity primary key,
  shipment_id uuid not null references public.orders_shipments(id) on delete cascade,
  item_id uuid not null,
  lot_id uuid not null references public.frozen_ingredient_stock_lots(id),
  material_id uuid not null,
  basis text not null,
  rate numeric(12,3) not null,
  factor integer,
  quantity numeric(12,3) not null check(quantity>0)
);
create index if not exists shipment_material_usage_shipment_idx on orders_private.shipment_material_usage(shipment_id);
alter table orders_private.shipment_material_usage enable row level security;
revoke all on orders_private.shipment_material_usage from public,anon,authenticated;

create or replace function orders_private.validate_stock_materials()
returns trigger language plpgsql set search_path=pg_catalog as $validate$
begin
  if jsonb_typeof(new.stock_materials) is distinct from 'array' or jsonb_array_length(new.stock_materials)>100 then
    raise exception '資材は100件まで設定できます。';
  end if;
  if exists(select 1 from jsonb_to_recordset(new.stock_materials) as r(material_id uuid,basis text,quantity numeric)
    left join public.frozen_ingredient_materials m on m.id=r.material_id
    where m.id is null or r.basis is null or r.basis not in ('unit','case','outer_box')
      or r.quantity is null or r.quantity<=0 or r.quantity>999999999.999 or round(r.quantity,3)<>r.quantity) then
    raise exception '資材と使用数量（0より大きい値、小数3桁以内）を確認してください。';
  end if;
  if exists(select 1 from jsonb_to_recordset(new.stock_materials) as r(material_id uuid,basis text)
    group by r.material_id,r.basis having count(*)>1) then
    raise exception '同じ用途に同じ資材が重複しています。';
  end if;
  return new;
end; $validate$;
revoke all on function orders_private.validate_stock_materials() from public,anon,authenticated;
drop trigger if exists orders_validate_stock_materials on public.orders_products;
create trigger orders_validate_stock_materials before insert or update of stock_materials on public.orders_products
for each row execute function orders_private.validate_stock_materials();

create or replace function orders_private.shipment_material_quantity(
  p_basis text,p_rate numeric,p_factor integer,p_cases numeric,p_loose numeric)
returns numeric language sql immutable set search_path=pg_catalog as $quantity$
  select round(p_rate*case p_basis
    when 'unit' then p_cases*coalesce(p_factor,0)+p_loose
    when 'case' then ceil(p_cases)
    when 'outer_box' then ceil(ceil(p_cases)/nullif(p_factor,0)) end,3);
$quantity$;
revoke all on function orders_private.shipment_material_quantity(text,numeric,integer,numeric,numeric) from public,anon,authenticated;

create or replace function orders_private.apply_shipment_stock()
returns trigger language plpgsql security definer set search_path=pg_catalog as $apply$
declare v_shipment uuid:=(new.detail->>'shipment_id')::uuid;
  v_replacement uuid:=(new.detail->>'replacement_id')::uuid;
  v_order_no bigint; rule record; lot record; allocation record;
  v_remaining numeric; v_used numeric; v_keep numeric; v_factor integer; v_note text;
begin
  if new.kind not in ('shipped','shipment_corrected','shipment_voided') then return new; end if;
  perform pg_advisory_xact_lock(20261229,1);
  select order_no into v_order_no from public.orders_orders where id=new.order_id;
  v_note:='注文 J-'||lpad(v_order_no::text,greatest(6,length(v_order_no::text)),'0');
  if new.kind='shipped' then
    for rule in
      select si.item_id,si.quantity cases,si.loose_quantity loose,r.material_id,r.basis,r.quantity rate,
        m.material_name,m.unit_name,m.is_active,
        orders_private.effective_pack_size(i) pack_size,
        coalesce(i.packing_snapshot->>'packing_method',p.packing_method) packing_method,
        coalesce((i.packing_snapshot->>'parcel_case_limit')::integer,p.parcel_case_limit) parcel_limit
      from public.orders_shipment_items si join public.orders_items i on i.id=si.item_id
      join public.orders_products p on p.id=i.product_id
      cross join lateral jsonb_to_recordset(p.stock_materials) as r(material_id uuid,basis text,quantity numeric)
      join public.frozen_ingredient_materials m on m.id=r.material_id
      where si.shipment_id=v_shipment order by r.material_id,si.item_id,r.basis
    loop
      if rule.basis='outer_box' and (rule.packing_method is distinct from 'outer_box' or rule.cases=0) then continue; end if;
      v_factor:=case rule.basis when 'unit' then rule.pack_size when 'outer_box' then rule.parcel_limit end;
      if rule.cases>0 and rule.basis in ('unit','outer_box') and coalesce(v_factor,0)<=0 then
        raise exception '資材「%」の使用数を計算できません。商品・取引先の入数と大箱の上限を確認してください。',rule.material_name;
      end if;
      v_remaining:=orders_private.shipment_material_quantity(rule.basis,rule.rate,v_factor,rule.cases,rule.loose);
      if v_remaining=0 then continue; end if;
      if not rule.is_active then raise exception '無効な資材「%」が商品に設定されています。',rule.material_name; end if;
      for lot in
        select l.id,l.fridge_id,l.expiration_date,l.quantity from public.frozen_ingredient_stock_lots l
        join public.frozen_ingredient_fridges f on f.id=l.fridge_id and f.is_active
        where l.material_id=rule.material_id and l.quantity>0
        order by l.expiration_date,l.received_at,l.id for update of l
      loop
        v_used:=least(lot.quantity,v_remaining);
        update public.frozen_ingredient_stock_lots set quantity=quantity-v_used,updated_at=clock_timestamp() where id=lot.id;
        insert into public.frozen_ingredient_stock_movements
          (movement_type,fridge_id,material_id,lot_id,expiration_date,quantity,operator_worker_id,note)
        values ('out',lot.fridge_id,rule.material_id,lot.id,lot.expiration_date,v_used,new.actor_id,v_note||' 出荷資材');
        insert into orders_private.shipment_material_usage(shipment_id,item_id,lot_id,material_id,basis,rate,factor,quantity)
        values (v_shipment,rule.item_id,lot.id,rule.material_id,rule.basis,rule.rate,v_factor,v_used);
        v_remaining:=v_remaining-v_used;
        exit when v_remaining=0;
      end loop;
      if v_remaining>0 then
        raise exception '資材「%」が % % 不足しています。資材の在庫を確認してください。',rule.material_name,v_remaining,rule.unit_name;
      end if;
    end loop;
  else
    for allocation in
      select u.*,coalesce(si.quantity,0) cases,coalesce(si.loose_quantity,0) loose,
        sum(u.quantity) over(partition by u.item_id,u.material_id,u.basis order by u.id)-u.quantity allocated_before
      from orders_private.shipment_material_usage u
      left join public.orders_shipment_items si on si.shipment_id=v_replacement and si.item_id=u.item_id
      where u.shipment_id=v_shipment order by u.material_id,u.item_id,u.basis,u.id
    loop
      v_keep:=greatest(0,least(allocation.quantity,
        orders_private.shipment_material_quantity(allocation.basis,allocation.rate,allocation.factor,allocation.cases,allocation.loose)-allocation.allocated_before));
      if v_keep>0 then
        insert into orders_private.shipment_material_usage(shipment_id,item_id,lot_id,material_id,basis,rate,factor,quantity)
        values(v_replacement,allocation.item_id,allocation.lot_id,allocation.material_id,allocation.basis,allocation.rate,allocation.factor,v_keep);
      end if;
      v_used:=allocation.quantity-v_keep;
      if v_used>0 then
        update public.frozen_ingredient_stock_lots set quantity=quantity+v_used,updated_at=clock_timestamp()
          where id=allocation.lot_id returning fridge_id,expiration_date into lot;
        insert into public.frozen_ingredient_stock_movements
          (movement_type,fridge_id,material_id,lot_id,expiration_date,quantity,operator_worker_id,note)
        values('in',lot.fridge_id,allocation.material_id,allocation.lot_id,lot.expiration_date,v_used,new.actor_id,v_note||' 出荷訂正・取消の資材戻し');
      end if;
    end loop;
  end if;
  return new;
end; $apply$;
revoke all on function orders_private.apply_shipment_stock() from public,anon,authenticated;
drop trigger if exists orders_apply_shipment_stock on public.orders_events;
create trigger orders_apply_shipment_stock after insert on public.orders_events
for each row when (new.kind in ('shipped','shipment_corrected','shipment_voided'))
execute function orders_private.apply_shipment_stock();

create or replace function public.business_material_stock(p_worker_id text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $overview$
begin
  if public.business_can('black_garlic_shipping','viewer') then
    perform business_private.require_app('black_garlic_shipping','viewer',p_worker_id);
  else
    perform business_private.require_app('frozen_ingredients','viewer',p_worker_id);
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(a) order by a.material_name,a.supplier_name,a.id)
    from (select m.id,m.material_name,m.supplier_name,m.unit_name,m.is_active,m.reorder_level,
      coalesce(t.quantity,0) quantity
      from public.frozen_ingredient_materials m left join (
        select l.material_id,sum(l.quantity) quantity from public.frozen_ingredient_stock_lots l
        join public.frozen_ingredient_fridges f on f.id=l.fridge_id and f.is_active group by l.material_id
      ) t on t.material_id=m.id) a
  ),'[]'::jsonb);
end; $overview$;
revoke all on function public.business_material_stock(text) from public,anon,authenticated;
grant execute on function public.business_material_stock(text) to anon,authenticated;
notify pgrst,'reload schema';
commit;
