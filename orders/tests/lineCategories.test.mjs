import assert from 'node:assert/strict';
import test from 'node:test';
import {database,seed} from './database.mjs';
import {batchProgressDeploymentSql,lineCategoriesDeploymentSql,lineStatusDeploymentSql,saveAndShipDeploymentSql,shipmentReadinessDeploymentSql,shippedTotalDeploymentSql} from './deployment.mjs';

test('mixed product categories are not stored on the order and work in lists, updates and split shipments',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc,{linkBlack:true});
    const legacy=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items});
    await db.query("update orders_orders set department='dry' where id=$1",[s.orderId]);
    await db.exec('alter table orders_orders alter column department set not null');
    await db.exec(lineCategoriesDeploymentSql());
    await db.exec(shippedTotalDeploymentSql());
    await db.exec(shipmentReadinessDeploymentSql());
    await db.exec(batchProgressDeploymentSql());
    await db.exec(lineStatusDeploymentSql());
    await db.exec(saveAndShipDeploymentSql());
    const existing=await rpc('viewer','orders_detail',{p_order_id:s.orderId});
    assert.equal(existing.items[0].department,'dry');
    assert.equal(existing.header.revision,legacy.header.revision);
    assert.equal((await db.query('select department from orders_orders where id=$1',[s.orderId])).rows[0].department,'dry');
    const {department,...header}=s.header,id=crypto.randomUUID();
    const items=[{...s.items[0],id:crypto.randomUUID(),department:'dry'},{id:crypto.randomUUID(),product_id:s.black.id,department:'black',quantity:6}];
    const save=(p_items,p_revision=0,p_submit=false)=>rpc('sales','orders_save',{p_order_id:id,p_revision,p_header:header,p_items,p_submit});
    assert.equal((await rpc('viewer','orders_list')).total,1);
    let mixed=await save([{...items[0],department:undefined},{...items[1],department:'dry'}]);
    assert.deepEqual(mixed.items.map(i=>i.department),['dry','black']);
    assert.deepEqual(mixed.header.departments,['dry','black']);
    assert.equal((await db.query('select department from orders_orders where id=$1',[id])).rows[0].department,null);
    const list=p_filters=>rpc('viewer','orders_list',{p_filters});
    assert.equal((await list({department:'dry'})).total,2);
    assert.deepEqual((await list({department:'black'})).rows.map(o=>o.id),[id]);
    assert.deepEqual((await list({columns:{department:{include:['black']}}})).rows.map(o=>o.id),[id]);
    assert.deepEqual((await list({columns:{department:{exclude:['dry']}}})).rows.map(o=>o.id),[id]);
    assert.equal((await list({columns:{department:{include:['processed']}}})).total,0);
    assert.deepEqual((await list({facet:'department'})).values,['black','dry']);
    assert.deepEqual((await list({facet:'shipped_quantity_total'})).values,['0']);
    mixed=await save([{...items[0],quantity:1500},{...items[1],quantity:7}],mixed.header.revision,true);
    const params=()=>({p_order_id:id,p_revision:mixed.header.revision});
    mixed=await rpc('office','orders_approve',params());
    const status=(item,status)=>rpc('sales','orders_progress',{...params(),p_item_id:item.id,p_status:status});
    const shipBlack=(quantity=7,shipmentId=crypto.randomUUID())=>rpc('sales','orders_ship',{...params(),p_shipment_id:shipmentId,
      p_data:{shipped_on:'2026-10-25',items:[{item_id:items[1].id,quantity}]}});
    await assert.rejects(shipBlack(),/作業中または出荷準備完了/);
    const batch=(p_changes,actor='sales',revision=mixed.header.revision)=>rpc(actor,'orders_save_progress',{
      p_order_id:id,p_revision:revision,p_changes,
    });
    const readyBlack={item_id:items[1].id,status:'ready',note:'黒の作業備考'};
    await assert.rejects(batch([readyBlack],'viewer'),/権限/);
    await assert.rejects(batch([readyBlack,{item_id:crypto.randomUUID(),status:'working',note:'保存されない'}]),/未出荷の明細/);
    const unchanged=await rpc('sales','orders_detail',{p_order_id:id});
    assert.equal(unchanged.header.revision,mixed.header.revision);
    assert.ok(unchanged.items.every(item=>item.work_status==='unstarted'&&!item.work_note));
    await assert.rejects(batch([readyBlack,readyBlack]),/明細が不正/);
    const previousRevision=mixed.header.revision;
    const dates={requested_ship_date:'2026-10-28',arrival_date:'2026-10-29'};
    const saveDetail=(p_changes,p_dates,actor='sales')=>rpc(actor,'orders_save_progress',{...params(),p_changes,p_dates});
    await assert.rejects(saveDetail([],dates,'viewer'),/権限/);
    await assert.rejects(saveDetail([readyBlack],{...dates,requested_ship_date:''}),/出荷日/);
    await assert.rejects(saveDetail([{...readyBlack,item_id:crypto.randomUUID()}],dates),/未出荷の明細/);
    assert.equal((await rpc('viewer','orders_detail',{p_order_id:id})).header.requested_ship_date,header.requested_ship_date);
    mixed=await saveDetail([readyBlack,{item_id:items[0].id,status:'working',note:'乾燥の作業備考'}],dates);
    assert.equal(mixed.header.requested_ship_date,dates.requested_ship_date);
    assert.equal(mixed.header.arrival_date,dates.arrival_date);
    assert.equal(mixed.events.find(event=>event.kind==='schedule').detail.previous_ship_date,header.requested_ship_date);
    mixed=await saveDetail([],{...dates,arrival_date:''});
    assert.equal(mixed.header.arrival_date,null);
    assert.deepEqual(mixed.items.map(item=>[item.work_status,item.work_note]),[
      ['working','乾燥の作業備考'],['ready','黒の作業備考'],
    ]);
    await assert.rejects(batch([readyBlack],'sales',previousRevision),/更新しました/);
    assert.equal(mixed.header.progress,'partly_ready');
    assert.deepEqual((await list({status:'partly_ready'})).rows.map(row=>row.id),[id]);
    const detailList=filters=>list({detail_rows:true,...filters});
    const mixedRows=async()=> (await detailList({})).rows.filter(row=>row.id===id).map(row=>[row.line_id,row.line_progress]);
    assert.deepEqual(await mixedRows(),[[items[0].id,'working'],[items[1].id,'ready']]);
    assert.deepEqual((await detailList({columns:{progress:{include:['ready']}}})).rows.map(row=>row.line_id),[items[1].id]);
    assert.deepEqual((await detailList({status:'working'})).rows.map(row=>row.line_id),[items[0].id]);
    assert.deepEqual((await detailList({facet:'progress'})).values,['draft','ready','working']);
    assert.deepEqual((await list({facet:'progress'})).values,['draft','partly_ready']);
    mixed=await status(items[0],'ready');
    assert.equal(mixed.header.progress,'ready');
    mixed=await status(items[1],'working');
    assert.equal(mixed.header.progress,'partly_ready');
    await assert.rejects(shipBlack(),/準備済み数量/);
    const prepareBlack={...readyBlack,status:'working',prepared_cases:6,prepared_loose:0};
    await assert.rejects(batch([{...prepareBlack,prepared_cases:8}]),/未出荷残数/);
    const combinedId=crypto.randomUUID();
    const combined={...params(),p_shipment_id:combinedId,p_dates:null,p_changes:[prepareBlack],
      p_data:{shipped_on:'2026-10-25',items:[{item_id:items[1].id,quantity:3}]}};
    await assert.rejects(rpc('viewer','orders_save_and_ship',combined),/権限/);
    await assert.rejects(rpc('sales','orders_save_and_ship',{...combined,
      p_data:{...combined.p_data,items:[{item_id:items[1].id,quantity:7}]}}),/準備済み数量/);
    const afterFailure=await rpc('sales','orders_detail',{p_order_id:id});
    assert.equal(afterFailure.header.revision,mixed.header.revision);
    assert.equal(Number(afterFailure.items[1].ready_case_quantity),0);
    assert.equal(afterFailure.shipments.length,0);
    mixed=await rpc('sales','orders_save_and_ship',combined);
    assert.equal(Number(mixed.items[1].ready_case_quantity),3);
    assert.equal(Number(mixed.items[1].shipped_quantity),3);
    const replay=await rpc('sales','orders_save_and_ship',combined);
    assert.equal(replay.header.revision,mixed.header.revision);
    assert.equal(replay.shipments.length,1);
    await assert.rejects(rpc('sales','orders_save_and_ship',{...combined,p_changes:[{...prepareBlack,prepared_cases:5}]}),/出荷IDが重複/);
    mixed=await rpc('office','orders_void_shipment',{...params(),p_shipment_id:combinedId,p_reason:'出荷訂正'});
    assert.equal(Number(mixed.items[1].ready_case_quantity),6);
    mixed=await batch([prepareBlack]);
    assert.equal(Number(mixed.items[1].ready_case_quantity),6);
    assert.equal(mixed.items[1].line_progress,'partly_ready');
    assert.deepEqual(await mixedRows(),[[items[0].id,'ready'],[items[1].id,'partly_ready']]);
    await assert.rejects(shipBlack(),/準備済み数量/);
    const cancelledBlack=crypto.randomUUID();
    mixed=await shipBlack(6,cancelledBlack);
    assert.equal(Number(mixed.items[1].ready_case_quantity),0);
    assert.deepEqual(await mixedRows(),[[items[0].id,'ready'],[items[1].id,'partial']]);
    await assert.rejects(shipBlack(1),/準備済み数量/);
    mixed=await rpc('office','orders_void_shipment',{...params(),p_shipment_id:cancelledBlack,p_reason:'数量訂正'});
    assert.equal(Number(mixed.items[1].ready_case_quantity),6);
    mixed=await batch([{...prepareBlack,prepared_cases:7}]);
    assert.equal(mixed.items[1].work_status,'ready');
    assert.equal(mixed.header.progress,'ready');
    mixed=await shipBlack();
    assert.equal(mixed.header.progress,'partial');
    assert.deepEqual(mixed.items.map(i=>[i.department,Number(i.shipped_quantity)]),[['dry',0],['black',7]]);
    assert.equal(mixed.header.shipped_quantity_total,'7 ケース');
    assert.deepEqual(await mixedRows(),[[items[0].id,'ready'],[items[1].id,'shipped']]);
    assert.deepEqual((await detailList({open:true})).rows.filter(row=>row.id===id).map(row=>row.line_id),[items[0].id]);
    assert.deepEqual((await list({department:'black'})).rows.map(o=>o.id),[id]);
    mixed=await rpc('sales','orders_progress',{...params(),p_item_id:items[0].id,p_status:'ready'});
    const firstPartial=crypto.randomUUID();
    for(const [shipmentId,quantity] of [[firstPartial,1234.125],[crypto.randomUUID(),0.125]]){
      mixed=await rpc('sales','orders_ship',{...params(),p_shipment_id:shipmentId,
        p_data:{shipped_on:'2026-10-25',items:[{item_id:items[0].id,quantity}]}});
    }
    const total='1,241.25 ケース';
    assert.equal((await list({sort:'shipping_priority',department:'black'})).rows[0].shipped_quantity_total,total);
    assert.deepEqual((await list({facet:'shipped_quantity_total',facet_text:'１，２４１'})).values,[total]);
    assert.deepEqual((await list({columns:{shipped_quantity_total:{include:[total]}}})).rows.map(o=>o.id),[id]);
    mixed=await rpc('office','orders_void_shipment',{...params(),p_shipment_id:firstPartial,p_reason:'数量訂正'});
    assert.equal(mixed.header.shipped_quantity_total,'7.125 ケース');
  }finally{await db.close();}
});
