import assert from 'node:assert/strict';
import test from 'node:test';
import {database,seed} from './database.mjs';
import {ordersAmendHeaderDeploymentSql} from './deployment.mjs';

test('confirmed orders can add, reduce and remove unshipped lines without losing prepared or shipped quantities',async()=>{
  const {db,rpc}=await database();
  try{
    await db.exec(ordersAmendHeaderDeploymentSql());
    const s=await seed(rpc,{linkBlack:true});
    const initial=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:true});
    await assert.rejects(rpc('sales','orders_amend',{p_order_id:s.orderId,p_revision:initial.header.revision,p_items:s.items}),/確定済み/);
    let detail=await rpc('office','orders_approve',{p_order_id:s.orderId,p_revision:initial.header.revision,p_carrier_id:s.carrier.id});
    detail=await rpc('sales','orders_save_progress',{p_order_id:s.orderId,p_revision:detail.header.revision,
      p_changes:[{item_id:s.itemId,status:'working',prepared_cases:10,prepared_loose:0}]});
    const blackId=crypto.randomUUID();
    const items=(cases,black=true)=>[
      {id:s.itemId,product_id:s.product.id,quantity:cases},
      ...(black?[{id:blackId,product_id:s.black.id,quantity:2}]:[]),
    ];
    const amend=(actor,revision,p_items)=>rpc(actor,'orders_amend',{p_order_id:s.orderId,p_revision:revision,p_items});
    await assert.rejects(amend('viewer',detail.header.revision,items(12)),/権限/);
    await assert.rejects(amend('other',detail.header.revision,items(12)),/登録担当者/);
    detail=await amend('sales',detail.header.revision,items(12));
    assert.equal(detail.header.status,'confirmed');
    assert.equal(detail.header.progress,'partly_ready');
    assert.equal(detail.items[0].work_status,'working');
    assert.equal(Number(detail.items[0].ready_case_quantity),10);
    assert.equal(Number(detail.items[1].ready_case_quantity),0);
    await assert.rejects(amend('sales',detail.header.revision-1,items(13)),/更新/);
    await assert.rejects(amend('sales',detail.header.revision,items(12)),/変更された/);
    detail=await amend('sales',detail.header.revision,items(8));
    assert.equal(Number(detail.items[0].ready_case_quantity),8);
    assert.equal(detail.items[0].line_progress,'ready');
    const shipment={shipped_on:'2026-10-22',carrier_id:s.carrier.id,tracking_no:'A-001',notes:'',items:[{item_id:s.itemId,quantity:4}]};
    detail=await rpc('sales','orders_ship',{p_order_id:s.orderId,p_revision:detail.header.revision,p_shipment_id:crypto.randomUUID(),p_data:shipment});
    assert.equal(detail.header.progress,'partial');
    const original=detail;
    const updateHeader=p_header=>rpc('sales','orders_amend',{p_order_id:s.orderId,p_revision:detail.header.revision,
      p_items:items(8),p_header});
    const otherCarrier=(await rpc('admin','orders_save_master',{p_kind:'carriers',p_id:null,p_revision:0,
      p_data:{code:'D002',name:'変更先配送業者'}})).carriers.find(carrier=>carrier.code==='D002');
    const disabledCarrier=(await rpc('admin','orders_save_master',{p_kind:'carriers',p_id:null,p_revision:0,
      p_data:{code:'D003',name:'無効配送業者',active:false}})).carriers.find(carrier=>carrier.code==='D003');
    await assert.rejects(updateHeader({planned_carrier_id:disabledCarrier.id}),/配送業者が利用できません/);
    await assert.rejects(updateHeader({planned_carrier_id:crypto.randomUUID()}),/配送業者が利用できません/);
    detail=await updateHeader({planned_carrier_id:otherCarrier.id,planned_carrier_name:'偽の名称'});
    assert.equal(detail.header.planned_carrier_id,otherCarrier.id);
    assert.equal(detail.header.planned_carrier_name,otherCarrier.name);
    assert.deepEqual(detail.items,original.items);
    assert.deepEqual(detail.shipments,original.shipments);
    const changedCarrier=detail.events.find(event=>event.kind==='amended').detail;
    assert.equal(changedCarrier.header_before.planned_carrier_id,s.carrier.id);
    assert.equal(changedCarrier.header_after.planned_carrier_id,otherCarrier.id);
    detail=await updateHeader({planned_carrier_id:''});
    assert.equal(detail.header.planned_carrier_id,null);
    assert.equal(detail.header.planned_carrier_name,'');
    const other=(await rpc('admin','orders_save_master',{p_kind:'clients',p_id:null,p_revision:0,
      p_data:{name:'変更できない納品先'}})).clients.find(c=>c.id!==s.client.id);
    await assert.rejects(updateHeader({delivery_id:other.id,notes:'保存しない'}),/取引先に登録された納品先/);
    await assert.rejects(updateHeader({requested_ship_date:''}),/出荷日を入力/);
    detail=await updateHeader({delivery_id:s.client.id,requested_ship_date:'2026-10-30',arrival_date:'2026-11-01',notes:'午後着',
      delivery_name:'偽の名称'});
    assert.deepEqual([detail.header.delivery_id,detail.header.delivery_name,detail.header.requested_ship_date,detail.header.arrival_date,detail.header.notes],
      [s.client.id,s.client.name,'2026-10-30','2026-11-01','午後着']);
    assert.deepEqual(detail.items,original.items);
    assert.deepEqual(detail.shipments,original.shipments);
    const change=detail.events.find(event=>event.kind==='amended').detail;
    assert.equal(change.header_before.delivery_id,s.delivery.id);
    assert.equal(change.header_after.delivery_id,s.client.id);
    detail=await updateHeader({arrival_date:'',notes:''});
    assert.equal(detail.header.arrival_date,null);
    assert.equal(detail.header.notes,'');
    await assert.rejects(amend('sales',detail.header.revision,items(3)),/出荷済み数量/);
    await assert.rejects(amend('sales',detail.header.revision,[{id:blackId,product_id:s.black.id,quantity:2}]),/出荷履歴/);
    detail=await amend('sales',detail.header.revision,items(5,false));
    assert.equal(detail.items.length,1);
    assert.equal(Number(detail.items[0].shipped_quantity),4);
    assert.equal(Number(detail.items[0].ready_case_quantity),1);
    assert.equal(detail.shipments.length,1);
    assert.equal(detail.header.progress,'partial');
    assert.ok(detail.events.some(event=>event.kind==='amended'));
  }finally{await db.close();}
});
