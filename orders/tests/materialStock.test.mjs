import assert from 'node:assert/strict';
import test from 'node:test';
import {database,seed} from './database.mjs';
import {stockMaterialsDeploymentSql} from './deployment.mjs';

test('shipment materials debit earliest lots, restore original lots, and roll back on shortage',async()=>{
  const {db,rpc}=await database();
  try{
    await db.exec(`
      create table public.frozen_ingredient_materials (id uuid primary key, material_name text, supplier_name text, unit_name text, is_active boolean);
      create table public.frozen_ingredient_fridges (id uuid primary key, is_active boolean);
      create table public.frozen_ingredient_stock_lots (id uuid primary key,material_id uuid,fridge_id uuid,quantity numeric not null check(quantity>=0), expiration_date date,received_at timestamptz default now(),updated_at timestamptz);
      create table public.frozen_ingredient_stock_movements (movement_type text,fridge_id uuid,material_id uuid,lot_id uuid,expiration_date date,quantity numeric check(quantity>0),operator_worker_id text,note text);
    `);
    await db.exec(stockMaterialsDeploymentSql());
    const s=await seed(rpc),storage=crypto.randomUUID();
    const unit=crypto.randomUUID(),carton=crypto.randomUUID(),box=crypto.randomUUID();
    const ids=[unit,carton,box],baskets=[crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
    await db.query('insert into public.frozen_ingredient_fridges values($1,true)',[storage]);
    for(const [id,name] of [[unit,'袋'],[carton,'ケース箱'],[box,'大箱']]){
      await db.query("insert into public.frozen_ingredient_materials values($1,$2,'仕入先','個',true,3)",[id,name]);
    }
    for(const [n,material,quantity] of [[0,unit,4],[1,unit,15],[2,carton,10],[3,box,10]]){
      await db.query("insert into public.frozen_ingredient_stock_lots(id,material_id,fridge_id,quantity,expiration_date) values($1,$2,$3,$4,date '2026-01-01'+$5::int)",[baskets[n],material,storage,quantity,n]);
    }
    const rules=ids.map((material_id,index)=>({material_id,basis:['unit','case','outer_box'][index],quantity:1}));
    await rpc('admin','orders_save_master',{p_kind:'products',p_id:s.product.id,p_revision:s.product.revision,
      p_data:{...s.product,pack_size:5,packing_method:'outer_box',parcel_case_limit:2,stock_materials:rules}});
    let order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:true,p_header:s.header,p_items:[{...s.items[0],quantity:3,loose_quantity:5}]});
    const args=()=>({p_order_id:s.orderId,p_revision:order.header.revision});
    order=await rpc('office','orders_approve',args());
    order=await rpc('sales','orders_save_progress',{...args(),p_changes:[{item_id:s.itemId,status:'working',prepared_cases:3,prepared_loose:5}]});
    const balances=async()=>Promise.all(baskets.map(async id=>Number((await db.query('select quantity from public.frozen_ingredient_stock_lots where id=$1',[id])).rows[0].quantity)));
    const ship=(cases,loose)=>({...args(),p_shipment_id:crypto.randomUUID(),p_data:{shipped_on:'2026-10-25',items:[{item_id:s.itemId,quantity:cases,loose_quantity:loose}]}});
    await assert.rejects(rpc('sales','orders_ship',ship(3,5)),/不足/);
    assert.deepEqual(await balances(),[4,15,10,10]);
    const request=ship(3,2);
    order=await rpc('sales','orders_ship',request);
    await rpc('sales','orders_ship',request);
    assert.deepEqual(await balances(),[0,2,7,8]);
    const stock=await rpc('sales','business_material_stock');
    assert.equal(Number(stock.find(material=>material.id===unit).quantity),2);
    await assert.rejects(rpc('outsider','business_material_stock'),/権限/);
    order=await rpc('sales','orders_correct_shipment_quantity',{...args(),p_shipment_id:request.p_shipment_id,
      p_item_id:s.itemId,p_cases:2,p_loose:0,p_reason:''});
    assert.deepEqual(await balances(),[0,9,8,9]);
    order=await rpc('office','orders_void_shipment',{...args(),p_shipment_id:order.shipments.find(shipment=>!shipment.voided_at).id,p_reason:''});
    assert.deepEqual(await balances(),[4,15,10,10]);
    assert.equal((await db.query('select count(*)::int count from public.frozen_ingredient_stock_movements')).rows[0].count,11);
  }finally{await db.close();}
});
