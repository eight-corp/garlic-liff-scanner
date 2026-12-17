import {deploymentSql} from './deployment.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {database,seed} from './database.mjs';
import {matchesOrderChoice} from '../model.js';

test('order choice search intersects words across fields and normalizes width and case',()=>{
  assert.equal(matchesOrderChoice('Ｐ００１ 大袋',['乾燥にんにく','p001','大袋']),true);
  assert.equal(matchesOrderChoice('Ｐ００１ 小袋',['乾燥にんにく','p001','大袋']),false);
  assert.equal(matchesOrderChoice('　',['乾燥にんにく']),true);
});

test('order entry creates clients and destinations and links existing catalog products safely',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const add=(kind,data,id=crypto.randomUUID(),actor='sales',worker=actor)=>rpc(actor,'orders_create_entry_master',{p_kind:kind,p_id:id,p_data:data,p_worker_id:worker});
    const clientId=crypto.randomUUID(),productId=crypto.randomUUID(),destId=crypto.randomUUID();
    const clientData={code:'NEW',name:'追加取引先',store_name:'本店',postal_code:'０３００００１',address:'青森県',default_carrier_id:s.carrier.id,active:false,deliveries:[]};
    for(const actor of ['viewer','outsider'])await assert.rejects(add('clients',clientData,clientId,actor),/権限/);
    await assert.rejects(add('clients',clientData,clientId,'sales','admin'),/権限/);
    await assert.rejects(add('carriers',{code:'ABC',name:'追加不可'}),/不正/);
    await assert.rejects(add('clients',clientData,s.client.id),/使用/);
    await assert.rejects(rpc('sales','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:1,p_data:{...s.client,name:'更新不可'}}),/権限/);

    const first=await add('clients',clientData,clientId);
    const client=first.clients.find(c=>c.id===clientId);
    assert.equal(s.client.code,'0001');
    assert.equal(client.code,'0002');
    assert.equal(client.active,true);
    assert.equal(client.default_carrier_id,s.carrier.id);
    assert.deepEqual(client.deliveries.map(d=>[d.name,d.postal_code]),[['追加取引先 本店','030-0001']]);
    assert.equal((await add('clients',clientData,clientId)).version,first.version);
    await assert.rejects(add('clients',{...clientData,name:'更新不可'},clientId),/使用/);
    await assert.rejects(add('clients',clientData,clientId,'other'),/使用/);

    const multiId=crypto.randomUUID(),additionalId=crypto.randomUUID();
    const multiData={name:'複数納品先の取引先',alias:'本店便',deliveries:[
      {id:additionalId,name:'支店',alias:'支店便'},
      {id:crypto.randomUUID(),name:'倉庫'}
    ]};
    await assert.rejects(add('clients',{...multiData,deliveries:[...multiData.deliveries,{id:s.delivery.id,name:'他社の納品先'}]},multiId),/別の取引先/);
    assert.ok(!(await rpc('sales','orders_bootstrap')).clients.some(c=>c.id===multiId));
    const multi=await add('clients',multiData,multiId);
    assert.deepEqual(multi.clients.find(c=>c.id===multiId).deliveries.map(d=>[d.name,d.alias]),[
      ['複数納品先の取引先','本店便'],['支店','支店便'],['倉庫','']
    ]);
    assert.equal((await add('clients',multiData,multiId)).version,multi.version);

    const productData={name:'既存商品',department:'dry',specification:'5kg',pack_size:'24'};
    const productBoot=await rpc('admin','orders_save_master',{p_kind:'products',p_id:productId,p_revision:0,p_data:productData});
    const product=productBoot.products.find(p=>p.id===productId);
    const linkedData={client_id:s.client.id};
    await assert.rejects(add('products',{...productData,...linkedData}),/商品一覧/);
    await assert.rejects(add('products',{client_id:crypto.randomUUID()},productId),/有効な取引先/);
    await assert.rejects(add('products',linkedData,productId,'viewer'),/権限/);
    const linkedBoot=await add('products',linkedData,productId);
    const linkedClient=linkedBoot.clients.find(c=>c.id===s.client.id);
    assert.deepEqual(linkedBoot.products,productBoot.products.map(p=>p.id===productId?{...p,can_delete:false}:p));
    assert.ok(linkedClient.product_ids.includes(productId));
    assert.equal(linkedClient.product_active[productId],true);
    assert.equal(linkedClient.revision,s.client.revision+1);
    assert.ok(!linkedBoot.clients.find(c=>c.id===clientId).product_ids.includes(productId));
    assert.equal((await add('products',linkedData,productId)).version,linkedBoot.version);
    const disabled=await rpc('admin','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:linkedClient.revision,
      p_data:{name:linkedClient.name,product_active:{[productId]:false}}});
    await assert.rejects(add('products',linkedData,productId),/この商品は.*無効/);
    assert.equal(disabled.clients.find(c=>c.id===s.client.id).product_active[productId],false);

    const destData={client_id:clientId,name:'第二納品先',address:'弘前市',postal_code:'036-0001',phone:'1234'};
    await assert.rejects(add('deliveries',{...destData,client_id:crypto.randomUUID()}),/有効な取引先/);
    await assert.rejects(add('deliveries',{...destData,postal_code:'123'}),/7桁/);
    const withDestination=await add('deliveries',destData,destId);
    const updated=withDestination.clients.find(c=>c.id===clientId);
    assert.deepEqual(updated.deliveries.map(d=>d.id),[clientId,destId]);
    assert.equal(updated.revision,client.revision+1);
    assert.deepEqual(withDestination.clients.find(c=>c.id===s.client.id).deliveries,first.clients.find(c=>c.id===s.client.id).deliveries);
    await assert.rejects(add('deliveries',destData),/登録済み/);
    assert.equal((await add('deliveries',destData,destId)).version,withDestination.version);
    await assert.rejects(rpc('admin','orders_save_master',{p_kind:'clients',p_id:clientId,p_revision:client.revision,p_data:client}),/更新されています/);
    const linkedToNewClient=await add('products',{client_id:clientId},productId);
    assert.ok(linkedToNewClient.clients.find(c=>c.id===clientId).product_ids.includes(productId));
    assert.equal(linkedToNewClient.clients.find(c=>c.id===s.client.id).product_active[productId],false);
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:false,
      p_header:{...s.header,client_id:clientId,delivery_id:destId},p_items:[{...s.items[0],product_id:productId}]});
    assert.equal(order.header.delivery_name,destData.name);
    assert.equal(order.items[0].product_name,product.name);
    for(const role of ['anon','authenticated']){
      assert.equal((await db.query("select has_function_privilege($1,'orders_private.save_master(text,text,uuid,integer,jsonb)','EXECUTE') ok",[role])).rows[0].ok,false);
    }
  }finally{await db.close();}
});

test('new order lines require a client product link and past lines survive unlinking',async()=>{
  const {db,rpc}=await database();
  try{
    await db.exec(deploymentSql({orderSaveOnly:true,includeProductMaster:true}));
    const s=await seed(rpc);
    const save=(p_items,p_revision=0,p_header=s.header)=>rpc('sales','orders_save',{
      p_order_id:s.orderId,p_revision,p_header,p_items
    });
    await assert.rejects(save([{...s.items[0],department:'black',product_id:s.black.id}]),/取扱商品/);
    const order=await save(s.items);
    const linkStatus=(client,active)=>rpc('admin','orders_save_master',{p_kind:'clients',p_id:client.id,p_revision:client.revision,
      p_data:{name:client.name,product_active:{[s.product.id]:active}}});
    const disabled=(await linkStatus(s.client,false)).clients.find(row=>row.id===s.client.id);
    assert.ok(disabled.product_ids.includes(s.product.id));
    assert.equal(disabled.product_active[s.product.id],false);
    assert.deepEqual(disabled.product_packing,s.client.product_packing);
    const extra={...s.items[0],id:crypto.randomUUID()};
    await assert.rejects(save([...s.items,extra],order.header.revision),/有効な取扱商品/);
    const revised=await save(s.items,order.header.revision);
    const enabled=(await linkStatus(disabled,true)).clients.find(row=>row.id===s.client.id);
    assert.equal(enabled.product_active[s.product.id],true);
    await rpc('admin','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:enabled.revision,
      p_data:{...enabled,product_ids:[]}});
    const edited=await save(s.items,revised.header.revision,{...s.header,notes:'変更'});
    assert.equal(edited.items[0].product_id,s.product.id);
    await assert.rejects(save([...s.items,extra],edited.header.revision),/取扱商品/);
    const boot=await rpc('admin','orders_save_master',{p_kind:'clients',p_id:null,p_revision:0,p_data:{name:'別の取引先'}});
    const other=boot.clients.find(client=>client.name==='別の取引先');
    await assert.rejects(save(s.items,edited.header.revision,{...s.header,client_id:other.id,delivery_id:other.id}),/取扱商品/);
    const withProduct=await rpc('admin','orders_save_master',{p_kind:'products',p_id:null,p_revision:0,
      p_data:{name:'分類前の商品',department:'unclassified'}});
    const product=withProduct.products.find(row=>row.name==='分類前の商品');
    const client=withProduct.clients.find(row=>row.id===s.client.id);
    await rpc('admin','orders_save_master',{p_kind:'clients',p_id:client.id,p_revision:client.revision,
      p_data:{...client,product_ids:[product.id]}});
    const mixed=await save([...s.items,{...extra,product_id:product.id}],edited.header.revision);
    assert.deepEqual(mixed.items.map(item=>item.department),['dry','unclassified']);
    const renamed=await rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,
      p_data:{...product,name:'名称変更'}});
    assert.equal(renamed.products.find(row=>row.id===product.id).name,'名称変更');
  }finally{await db.close();}
});
