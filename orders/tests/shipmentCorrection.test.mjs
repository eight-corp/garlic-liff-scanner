import test from 'node:test';
import assert from 'node:assert/strict';
import {database,seed} from './database.mjs';
import {shipmentCorrectionDeploymentSql} from './deployment.mjs';

test('shipment reductions preserve the original and return only the selected quantity to preparation',async()=>{
  const {db,rpc}=await database();
  try{
    await db.exec(shipmentCorrectionDeploymentSql());
    const s=await seed(rpc,{linkBlack:true});
    const blackId=crypto.randomUUID();
    let order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:true,p_header:s.header,
      p_items:[{...s.items[0],loose_quantity:3},{id:blackId,product_id:s.black.id,quantity:2}]});
    const params=()=>({p_order_id:s.orderId,p_revision:order.header.revision});
    order=await rpc('office','orders_approve',params());
    order=await rpc('sales','orders_save_progress',{...params(),p_changes:[
      {item_id:s.itemId,status:'working',prepared_cases:10,prepared_loose:3},
      {item_id:blackId,status:'working',prepared_cases:2,prepared_loose:0}
    ]});
    const originalId=crypto.randomUUID();
    order=await rpc('sales','orders_ship',{...params(),p_shipment_id:originalId,p_data:{
      shipped_on:'2026-10-25',carrier_id:s.carrier.id,tracking_no:'TEST-001',
      items:[{item_id:s.itemId,quantity:10,loose_quantity:3},{item_id:blackId,quantity:2}]
    }});
    assert.equal(order.header.progress,'shipped');
    const original=order.shipments[0];
    const correct=(fields={},actor='sales')=>rpc(actor,'orders_correct_shipment_quantity',{...params(),
      p_shipment_id:originalId,p_item_id:s.itemId,p_cases:8,p_loose:1,p_reason:'数量確認',...fields});
    await assert.rejects(correct({},'viewer'),/権限/);
    await assert.rejects(correct({p_cases:11}),/元の出荷数量以内/);
    order=await correct({p_reason:''});
    const active=order.shipments.find(record=>!record.voided_at);
    assert.equal(active.created_at,original.created_at);
    assert.equal(active.tracking_no,original.tracking_no);
    assert.deepEqual(order.shipments.find(record=>record.id===originalId).items,original.items);
    assert.deepEqual(order.items.map(row=>[row.line_progress,row.shipped_quantity,row.shipped_loose_quantity,row.ready_case_quantity,row.ready_loose_quantity]),
      [['partial',8,1,2,2],['shipped',2,0,0,0]]);
    assert.equal(order.events[0].kind,'shipment_corrected');
    assert.equal(order.events[0].actor_id,'sales');
    assert.equal(order.events[0].detail.reason,'');
    assert.equal(order.shipments.find(record=>record.id===originalId).void_reason,'数量訂正');
    await assert.rejects(correct(),/訂正できる出荷記録/);
    const yamato=(await rpc('admin','orders_save_master',{p_kind:'carriers',p_id:null,p_revision:0,
      p_data:{code:'Y01',name:'ヤマト運輸'}})).carriers.find(row=>row.code==='Y01');
    const editRecord=(p_shipment_id,p_data,actor='sales')=>rpc(actor,'orders_correct_shipment',{...params(),
      p_shipment_id,p_item_id:s.itemId,p_cases:8,p_loose:1,p_reason:'',p_data});
    await assert.rejects(editRecord(active.id,{shipped_on:'2026-10-20'}),/注文日以降/);
    await assert.rejects(editRecord(active.id,{carrier_id:crypto.randomUUID()}),/利用できません/);
    await assert.rejects(editRecord(active.id,{carrier_id:yamato.id}),/伝票番号/);
    const mod7=prefix=>prefix+(Number(prefix)%7);
    const tracking=[mod7('12345678901'),mod7('12345678902')];
    const changes={shipped_on:'2026-10-26',carrier_id:yamato.id,tracking_numbers:tracking};
    await assert.rejects(editRecord(active.id,changes,'viewer'),/権限/);
    order=await editRecord(active.id,changes);
    const corrected=order.shipments.find(row=>!row.voided_at);
    assert.deepEqual([corrected.shipped_on,corrected.carrier_id,corrected.carrier_name,corrected.tracking_no],
      [changes.shipped_on,yamato.id,yamato.name,tracking.join('\n')]);
    assert.deepEqual(corrected.items.map(row=>[row.item_id,row.quantity,row.loose_quantity]),
      active.items.map(row=>[row.item_id,row.quantity,row.loose_quantity]));
    assert.equal(corrected.created_at,original.created_at);
    assert.equal(order.events[0].detail.previous_tracking_no,active.tracking_no);
    order=await editRecord(corrected.id,{tracking_numbers:[]});
    const cleared=order.shipments.find(row=>!row.voided_at);
    assert.equal(cleared.tracking_no,'');
    assert.deepEqual(cleared.items.map(row=>row.quantity),corrected.items.map(row=>row.quantity));
    order=await correct({p_shipment_id:cleared.id,p_cases:0,p_loose:0});
    assert.deepEqual(order.items.map(row=>[row.line_progress,row.shipped_quantity,row.ready_case_quantity]),
      [['ready',0,10],['shipped',2,0]]);
    const remaining=order.shipments.filter(record=>!record.voided_at);
    assert.equal(remaining.length,1);
    assert.deepEqual(remaining[0].items.map(row=>row.item_id),[blackId]);
  }finally{await db.close();}
});
