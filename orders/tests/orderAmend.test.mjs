import assert from 'node:assert/strict';
import test from 'node:test';
import {database,seed} from './database.mjs';

test('confirmed orders can add, reduce and remove unshipped lines without losing prepared or shipped quantities',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc,{linkBlack:true});
    const initial=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:true});
    await assert.rejects(rpc('sales','orders_amend',{p_order_id:s.orderId,p_revision:initial.header.revision,p_items:s.items}),/確定済み/);
    let detail=await rpc('office','orders_approve',{p_order_id:s.orderId,p_revision:initial.header.revision});
    detail=await rpc('sales','orders_progress',{p_order_id:s.orderId,p_revision:detail.header.revision,p_item_id:s.itemId,p_status:'ready',p_note:''});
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
    const shipment={shipped_on:'2026-10-22',carrier_id:s.carrier.id,tracking_no:'A-001',notes:'',items:[{item_id:s.itemId,quantity:4}]};
    detail=await rpc('sales','orders_ship',{p_order_id:s.orderId,p_revision:detail.header.revision,p_shipment_id:crypto.randomUUID(),p_data:shipment});
    assert.equal(detail.header.progress,'partial');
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
