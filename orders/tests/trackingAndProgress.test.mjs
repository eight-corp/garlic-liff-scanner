import test from 'node:test';
import assert from 'node:assert/strict';
import {database,seed} from './database.mjs';
import {dualProgressDeploymentSql,trackingNumberDeploymentSql} from './deployment.mjs';

test('validates and normalizes tracking numbers before shipping and exposes both applicable line statuses',async()=>{
  const {db,rpc}=await database();
  try{
    await db.exec(trackingNumberDeploymentSql());
    await db.exec(dualProgressDeploymentSql());
    const checked=async (carrier,number)=>(await db.query(
      'select orders_private.checked_tracking_number($1,$2) as number',[carrier,number]
    )).rows[0].number;
    const mod7=prefix=>prefix+(Number(prefix)%7);
    const domestic=mod7('01234567890');
    assert.equal(await checked('佐川急便',domestic),domestic);
    assert.equal(await checked('佐川急便','1234567890'),'1234567890');
    assert.equal(await checked('日本郵便',mod7('0123456789')),mod7('0123456789'));
    assert.equal(await checked('日本郵便','ee473124829jp'),'EE473124829JP');
    await assert.rejects(checked('日本郵便','EE473124828JP'),/チェックデジット/);
    assert.equal(await checked('福山通運','０１２３－４５６７８９０'),'01234567890');
    await assert.rejects(checked('福山通運','123456789012'),/10桁または11桁/);
    assert.equal(await checked('別の業者','TEST-001'),'TEST-001');
    assert.equal(await checked('ヤマト運輸','　'),'');
    const access=await db.query("select has_function_privilege('anon','orders_private.checked_tracking_number(text,text)','EXECUTE') allowed");
    assert.equal(access.rows[0].allowed,false);

    const s=await seed(rpc);
    const boot=await rpc('admin','orders_save_master',{p_kind:'carriers',p_revision:0,p_id:null,p_data:{name:'ヤマト運輸',code:'T01'}});
    const carrier=boot.carriers.find(row=>row.name==='ヤマト運輸');
    let order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:true,p_header:s.header,p_items:s.items});
    order=await rpc('office','orders_approve',{p_order_id:s.orderId,p_revision:order.header.revision});
    order=await rpc('sales','orders_save_progress',{p_order_id:s.orderId,p_revision:order.header.revision,
      p_changes:[{item_id:s.itemId,status:'working',prepared_cases:6,prepared_loose:0}]});
    const shipmentId=crypto.randomUUID();
    const ship=tracking=>rpc('sales','orders_ship',{p_order_id:s.orderId,p_revision:order.header.revision,
      p_shipment_id:shipmentId,p_data:{shipped_on:'2026-10-25',carrier_id:carrier.id,
        ...(Array.isArray(tracking)?{tracking_numbers:tracking}:{tracking_no:tracking}),items:[{item_id:s.itemId,quantity:2}]}});
    await assert.rejects(ship(domestic.slice(0,-1)+'9'),/チェックデジット/);
    await assert.rejects(ship([domestic,domestic.slice(0,-1)+'9']),/チェックデジット/);
    await assert.rejects(ship([domestic,12345678901]),/伝票番号/);
    assert.equal((await rpc('sales','orders_detail',{p_order_id:s.orderId})).shipments.length,0);
    const input=domestic.replace(/[0-9]/g,digit=>String.fromCharCode(digit.charCodeAt(0)+0xfee0)).replace(/(.{4})(.{4})/u,'$1－$2　');
    const second=mod7('12345678901'),tracking=[input,'',second];
    const shipped=await ship(tracking);
    assert.equal(shipped.shipments[0].tracking_no,domestic+'\n'+second);
    assert.deepEqual((await ship(tracking)).shipments,shipped.shipments);

    const list=filters=>rpc('viewer','orders_list',{p_filters:{detail_rows:true,progress_only:true,...filters}});
    for(const value of ['partial','partly_ready']){
      const result=await list({columns:{progress:{include:[value]}}});
      assert.equal(result.total,1);
      assert.deepEqual(result.rows[0].line_statuses,['partial','partly_ready']);
    }
    assert.deepEqual((await list({facet:'progress'})).values,['partial','partly_ready']);
  }finally{await db.close();}
});
