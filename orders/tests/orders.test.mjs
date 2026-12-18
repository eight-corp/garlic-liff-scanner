import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import {database,seed} from './database.mjs'
import {deploymentSql,optionalCancellationReasonDeploymentSql,progressQuantitiesDeploymentSql} from './deployment.mjs'

test('loose pieces are saved, shipped separately and restored by shipment cancellation',async()=>{
  const {db,rpc}=await database()
  try{
    const s=await seed(rpc)
    const save=(p_items,p_revision=0,p_submit=false)=>rpc('sales','orders_save',{
      p_order_id:s.orderId,p_header:s.header,p_items,p_revision,p_submit
    })
    const line={...s.items[0],quantity:0,loose_quantity:5}
    await assert.rejects(save([{...line,loose_quantity:2.5}]),/整数/)
    await assert.rejects(save([{...line,loose_quantity:0}]),/数量/)
    let detail=await save([line])
    await db.exec(deploymentSql({caseCounts:true}))
    await db.exec(progressQuantitiesDeploymentSql())
    assert.equal(Number(detail.items[0].loose_quantity),5)
    const cases={...s.items[0],quantity:2}
    detail=await save([cases],detail.header.revision)
    assert.equal(Number(detail.items[0].loose_quantity),5,'Older clients preserve the loose quantity')
    detail=await save([line],detail.header.revision,true)
    const getList=(filters={})=>rpc('viewer','orders_list',{p_filters:{detail_rows:true,...filters}})
    const list=await getList()
    const amounts=({packed_quantity,unprepared_quantity,ready_quantity,shipped_quantity})=>
      [packed_quantity,unprepared_quantity,ready_quantity,shipped_quantity]
    assert.deepEqual(amounts(list.rows[0]),['5','5','0','0'])
    assert.equal(list.rows[0].product_id,s.product.id)
    assert.equal(list.rows[0].packed_quantity,'5','Loose-only lines have an exact total without a pack size')
    const args=()=>({p_order_id:s.orderId,p_revision:detail.header.revision})
    detail=await rpc('office','orders_approve',args())
    await assert.rejects(rpc('sales','orders_progress',{...args(),p_item_id:s.itemId,p_status:'ready'}),/自動で設定/)
    await assert.rejects(rpc('sales','orders_save_progress',{...args(),p_changes:[{item_id:s.itemId,status:'ready',prepared_cases:0,prepared_loose:1}]}),/自動で設定/)
    detail=await rpc('sales','orders_save_progress',{...args(),p_changes:[{item_id:s.itemId,status:'working',prepared_cases:0,prepared_loose:5}]})
    assert.equal(detail.header.progress,'ready')
    assert.deepEqual(amounts((await getList()).rows[0]),['5','0','5','0'])
    const readyRow=(await getList()).rows[0]
    assert.deepEqual([readyRow.ready_cases,readyRow.ready_loose],[0,5])
    const ship=(loose,shipmentId=crypto.randomUUID())=>rpc('sales','orders_ship',{...args(),p_shipment_id:shipmentId,
      p_data:{shipped_on:'2026-10-25',items:[{item_id:s.itemId,quantity:0,loose_quantity:loose}]}})
    await assert.rejects(ship(6),/未出荷残数/)
    detail=await ship(2)
    assert.equal(detail.header.progress,'partial')
    assert.equal(detail.header.shipped_quantity_total,'2 個')
    assert.deepEqual(amounts((await getList()).rows[0]),['5','0','3','2'])
    assert.deepEqual((await getList({facet:'ready_quantity'})).values,['3'])
    const filteredReady=await getList({columns:{ready_quantity:{include:['3']}}})
    assert.equal(filteredReady.total,1)
    assert.deepEqual([filteredReady.rows[0].ready_cases,filteredReady.rows[0].ready_loose],[0,3])
    assert.deepEqual([filteredReady.rows[0].shipped_cases,filteredReady.rows[0].shipped_loose],[0,2])
    assert.equal((await getList({columns:{shipped_quantity:{include:['2']}}})).total,1)
    assert.equal((await getList({columns:{unprepared_quantity:{include:['3']}}})).total,0)
    const shipmentId=crypto.randomUUID()
    detail=await ship(3,shipmentId)
    assert.equal(detail.header.progress,'shipped')
    assert.equal(Number(detail.items[0].shipped_loose_quantity),5)
    assert.deepEqual(amounts((await getList()).rows[0]),['5','0','0','5'])
    detail=await rpc('office','orders_void_shipment',{...args(),p_shipment_id:shipmentId,p_reason:'バラを訂正'})
    assert.equal(detail.header.progress,'partial')
    assert.equal(Number(detail.items[0].shipped_loose_quantity),2)
    assert.deepEqual(amounts((await getList()).rows[0]),['5','0','3','2'])
  }finally{await db.close()}
})

test('arrival date survives older edits and cancelled orders can be found and permanently deleted',async()=>{
  const {db,rpc}=await database()
  try{
    const s=await seed(rpc)
    const save=(p_header,revision=0,p_submit=false)=>rpc('sales','orders_save',{
      p_order_id:s.orderId,p_revision:revision,p_header,p_items:s.items,p_submit
    })
    const args=()=>({p_order_id:s.orderId,p_revision:detail.header.revision})
    let detail=await save(s.header)
    assert.equal(detail.header.arrival_date,null)
    await db.exec(deploymentSql({orderWorkflow:true}))
    await db.exec(optionalCancellationReasonDeploymentSql())
    detail=await save({...s.header,arrival_date:'2026-10-27'},detail.header.revision)
    detail=await save({...s.header,notes:'旧画面で更新'},detail.header.revision)
    assert.equal(detail.header.arrival_date,'2026-10-27')
    detail=await save({...s.header,arrival_date:''},detail.header.revision)
    assert.equal(detail.header.arrival_date,null)
    const attachment={id:crypto.randomUUID(),name:'注文画像.jpg',data:'/9j/2Q=='}
    detail=await save({...s.header,arrival_date:'2026-10-28',attachments:[attachment]},detail.header.revision,true)
    assert.equal(detail.header.arrival_date,'2026-10-28')
    await assert.rejects(rpc('admin','orders_delete_order',args()),/登録担当者/)
    detail=await rpc('office','orders_approve',args())
    await assert.rejects(rpc('admin','orders_delete_order',args()),/取消済み/)
    detail=await rpc('sales','orders_save_progress',{...args(),p_changes:[{item_id:s.itemId,status:'working',prepared_cases:10,prepared_loose:0}]})
    const shipmentId=crypto.randomUUID()
    detail=await rpc('sales','orders_ship',{...args(),p_shipment_id:shipmentId,p_data:{
      shipped_on:'2026-10-25',items:[{item_id:s.itemId,quantity:1}]
    }})
    detail=await rpc('office','orders_void_shipment',{...args(),p_shipment_id:shipmentId,p_reason:null})
    assert.ok(detail.shipments.find(shipment=>shipment.id===shipmentId).voided_at)
    assert.equal(detail.shipments.find(shipment=>shipment.id===shipmentId).void_reason,'')
    detail=await rpc('office','orders_decide',{...args(),p_action:'cancel'})
    assert.equal(detail.events.find(event=>event.kind==='cancelled').detail.reason,'')
    const filters=p_filters=>rpc('viewer','orders_list',{p_filters})
    assert.equal((await filters({hide_cancelled:true,detail_rows:true})).total,0)
    assert.deepEqual((await filters({hide_cancelled:true,facet:'product_name'})).values,[])
    assert.equal((await filters({status:'cancelled'})).total,1)
    await assert.rejects(rpc('office','orders_delete_order',args()),/権限/)
    await assert.rejects(rpc('admin','orders_delete_order',{...args(),p_revision:0}),/更新/)
    const previousVersion=(await rpc('viewer','orders_version')).version
    assert.equal(await rpc('admin','orders_delete_order',args()),true)
    assert.equal((await filters({status:'cancelled'})).total,0)
    await assert.rejects(rpc('viewer','orders_detail',{p_order_id:s.orderId}),/見つかりません/)
    assert.notEqual((await rpc('viewer','orders_version')).version,previousVersion)
    const removed=await db.query(`select
      (select count(*)::int from orders_items) items,
      (select count(*)::int from orders_shipments) shipments,
      (select count(*)::int from orders_shipment_items) shipment_items,
      (select count(*)::int from orders_attachments) attachments,
      (select count(*)::int from orders_events where order_id is not null) order_events`)
    assert.deepEqual(removed.rows,[{items:0,shipments:0,shipment_items:0,attachments:0,order_events:0}])
    assert.equal((await db.query("select count(*)::int total from orders_events where kind='delete_order' and order_id is null")).rows[0].total,1)
  }finally{await db.close()}
})

test('only the registered operator can edit or delete an order awaiting office review',async()=>{
  const {db,rpc}=await database()
  try{
    const s=await seed(rpc)
    const attachment={id:crypto.randomUUID(),name:'注文画像.jpg',data:'/9j/2Q=='}
    const save=(actor,revision,items=s.items,header=s.header,submit=false,worker=actor)=>rpc(actor,'orders_save',{
      p_worker_id:worker,p_order_id:s.orderId,p_revision:revision,p_header:header,p_items:items,p_submit:submit
    })
    const initial=await save('sales',0,s.items,{...s.header,attachments:[attachment]},true)
    const revision=initial.header.revision
    const remove=(actor,p_revision=revision,worker=actor)=>rpc(actor,'orders_delete_order',{p_worker_id:worker,p_order_id:s.orderId,p_revision})
    for(const actor of ['other','office','admin']){
      await assert.rejects(save(actor,revision),/登録担当者/)
      await assert.rejects(remove(actor),/登録担当者/)
    }
    await assert.rejects(save('viewer',revision),/権限/)
    await assert.rejects(remove('viewer'),/権限/)
    await assert.rejects(remove('other',revision,'sales'),/権限/)
    await assert.rejects(save('other',revision,s.items,s.header,false,'sales'),/権限/)
    const edited=await save('sales',revision,[{...s.items[0],quantity:7}],{...s.header,notes:'確認待ちで修正'})
    assert.equal(edited.header.status,'pending')
    assert.equal(edited.header.submitted_at,initial.header.submitted_at)
    assert.equal(edited.header.created_by,'sales')
    assert.equal(edited.header.notes,'確認待ちで修正')
    assert.equal(Number(edited.items[0].quantity),7)
    assert.equal(edited.attachments.length,1)
    assert.equal(edited.events.find(event=>event.kind==='saved').actor_id,'sales')
    await assert.rejects(rpc('office','orders_approve',{p_order_id:s.orderId,p_revision:revision}),/更新/)
    await assert.rejects(remove('sales'),/更新/)
    assert.equal(await remove('sales',edited.header.revision),true)
    assert.equal((await rpc('sales','orders_list',{p_filters:{status:'pending'}})).total,0)
    assert.equal((await db.query('select count(*)::int total from orders_attachments where order_id=$1',[s.orderId])).rows[0].total,0)
    assert.equal((await db.query("select count(*)::int total from orders_events where kind='delete_order' and actor_id='sales'")).rows[0].total,1)
  }finally{await db.close()}
})

test('orders follow approval, progress and partial shipment rules without changing shared permissions',async t=>{
  const {db,rpc}=await database()
  try {
    const s=await seed(rpc)
    let detail
    const save=(actor='sales',changes={})=>rpc(actor,'orders_save',{p_order_id:s.orderId,p_revision:detail?.header.revision??0,p_header:s.header,p_items:s.items,p_submit:false,...changes})
    const decision=(actor,action,reason='')=>rpc(actor,'orders_decide',{p_order_id:s.orderId,p_revision:detail.header.revision,p_action:action,p_reason:reason})
    const snapshot=async()=>JSON.stringify((await db.query("select (select jsonb_agg(to_jsonb(o)) from orders_orders o) orders,(select jsonb_agg(to_jsonb(i)) from orders_items i) items,(select jsonb_agg(to_jsonb(s)) from orders_shipments s) shipments,(select jsonb_agg(to_jsonb(si)) from orders_shipment_items si) shipment_items,(select jsonb_agg(to_jsonb(e)) from orders_events e) events")).rows)
    await t.test('explicit common approval permission is required, including for app admins',async()=>{
      assert.equal((await rpc('office','orders_bootstrap')).canApprove,true)
      assert.equal((await rpc('admin','orders_bootstrap')).canApprove,false)
      assert.equal((await rpc('sales','orders_bootstrap')).canApprove,false)
      await assert.rejects(rpc('outsider','orders_bootstrap'),/権限/)
      await assert.rejects(rpc('sales','orders_bootstrap',{p_worker_id:'office'}),/権限/)
      await assert.rejects(save('viewer'),/権限/)
    })
    await t.test('client product validation, owner checks and concurrent edit protection are atomic',async()=>{
      detail=await save()
      const before=await snapshot()
      await assert.rejects(save('sales',{p_items:[{...s.items[0],product_id:s.black.id}]}),/取扱商品/)
      await assert.rejects(save('other'),/登録担当者/)
      await assert.rejects(save('sales',{p_revision:0}),/更新/)
      await assert.rejects(save('sales',{p_items:[{...s.items[0],quantity:0}]}),/数量/)
      assert.equal(await snapshot(),before)
      const list=await rpc('viewer','orders_list',{p_filters:{q:'乾燥にんにく'}})
      assert.equal(list.total,1)
      assert.equal((await rpc('viewer','orders_list',{p_filters:{q:'J-000001'}})).total,1)
    })
    await t.test('submission, return and resubmission do not expose drafts to progress updates',async()=>{
      await assert.rejects(rpc('sales','orders_progress',{p_order_id:s.orderId,p_revision:detail.header.revision,p_item_id:s.itemId,p_status:'working',p_note:''}),/確定済み/)
      detail=await save('sales',{p_submit:true})
      await assert.rejects(decision('sales','approve'),/承認/)
      await assert.rejects(decision('office','return',''),/理由を入力/)
      await assert.rejects(decision('admin','approve'),/承認/)
      await assert.rejects(decision('office','return'),/理由/)
      detail=await decision('office','return','数量を確認')
      assert.equal(detail.header.status,'returned')
      detail=await save('sales',{p_submit:true})
      detail=await decision('office','approve')
      assert.equal(detail.header.status,'confirmed')
      await assert.rejects(save(),/書き換え/)
      detail=await rpc('sales','orders_save_progress',{p_order_id:s.orderId,p_revision:detail.header.revision,
        p_changes:[{item_id:s.itemId,status:'working',prepared_cases:10,prepared_loose:0,note:'完了'}]})
    })
    const shipmentId=crypto.randomUUID()
    const shipment={shipped_on:'2026-10-22',carrier_id:s.carrier.id,tracking_no:'A-001',notes:'分納',items:[{item_id:s.itemId,quantity:4}]}
    const ship=(id=shipmentId,data=shipment,revision=detail.header.revision)=>rpc('sales','orders_ship',{p_order_id:s.orderId,p_revision:revision,p_shipment_id:id,p_data:data})
    await t.test('partial shipments track remaining quantity, retries never double count, over-shipping rolls back',async()=>{
      const rev=detail.header.revision
      detail=await ship()
      assert.equal(Number(detail.items[0].shipped_quantity),4)
      assert.equal(detail.header.progress,'partial')
      detail=await ship(shipmentId,shipment,rev)
      assert.equal(detail.shipments.length,1)
      const before=await snapshot()
      await assert.rejects(ship(crypto.randomUUID(),{...shipment,items:[{item_id:s.itemId,quantity:7}]}),/数量/)
      assert.equal(await snapshot(),before)
      await assert.rejects(ship(crypto.randomUUID(),shipment,rev),/更新/)
      await assert.rejects(ship(crypto.randomUUID(),{...shipment,items:[...shipment.items,...shipment.items]}),/duplicate|重複|数量/)
      assert.equal(await snapshot(),before)
      detail=await ship(crypto.randomUUID(),{...shipment,items:[{item_id:s.itemId,quantity:6}]})
      assert.equal(detail.header.progress,'shipped')
      assert.equal(Number(detail.items[0].shipped_quantity),10)
      await assert.rejects(decision('office','cancel','中止'),/出荷記録/)
    })
    await t.test('shipment corrections are audited and approval-only, original records remain',async()=>{
      const args={p_order_id:s.orderId,p_revision:detail.header.revision,p_shipment_id:shipmentId,p_reason:'訂正'}
      await assert.rejects(rpc('sales','orders_void_shipment',args),/承認/)
      detail=await rpc('office','orders_void_shipment',args)
      assert.equal(Number(detail.items[0].shipped_quantity),6)
      assert.equal(detail.header.progress,'partial')
      assert.equal(detail.shipments.length,2)
      assert.ok(detail.shipments.find(x=>x.id===shipmentId).voided_at)
    })
    await t.test('master changes retain past names and units and allow reclassification',async()=>{
      await rpc('admin','orders_save_master',{p_kind:'products',p_id:s.product.id,p_revision:s.product.revision,p_data:{...s.product,name:'新名称'}})
      detail=await rpc('sales','orders_detail',{p_order_id:s.orderId})
      assert.equal(detail.items[0].product_name,'乾燥にんにく')
      await assert.rejects(rpc('admin','orders_save_master',{p_kind:'products',p_id:s.product.id,p_revision:s.product.revision+1,p_data:{...s.product,unit:'変更不可'}}),/使用済み/)
      await rpc('admin','orders_save_master',{p_kind:'products',p_id:s.product.id,p_revision:s.product.revision+1,p_data:{...s.product,name:'新名称',department:'processed'}})
      detail=await rpc('sales','orders_detail',{p_order_id:s.orderId})
      assert.equal(detail.items[0].department,'processed')
      assert.equal(detail.items[0].product_name,'乾燥にんにく')
      await assert.rejects(rpc('sales','orders_save_master',{p_kind:'clients',p_id:null,p_revision:0,p_data:{code:'NO',name:'NO'}}),/権限/)
      assert.equal((await db.query("select has_table_privilege('anon','orders_orders','select') allowed")).rows[0].allowed,false)
      assert.equal((await db.query("select has_function_privilege('anon','orders_private.event(uuid,text,text,jsonb)','execute') allowed")).rows[0].allowed,false)
    })
    await t.test('date and department searches paginate server-side, reinstall preserves data and grants',async()=>{
      assert.equal((await rpc('viewer','orders_list',{p_filters:{department:'black'}})).total,0)
      assert.equal((await rpc('viewer','orders_list',{p_filters:{start:'2026-10-22'}})).total,0)
      assert.equal((await rpc('viewer','orders_list',{p_filters:{offset:50}})).rows.length,0)
      const before=await snapshot(),permissions=(await db.query('select * from business_private.permissions order by worker_id,app_id')).rows
      await db.exec(fs.readFileSync(new URL('../schema.sql',import.meta.url),'utf8'))
      assert.equal(await snapshot(),before)
      assert.deepEqual((await db.query('select * from business_private.permissions order by worker_id,app_id')).rows,permissions)
      await db.exec(deploymentSql())
      assert.equal(await snapshot(),before)
      assert.deepEqual((await db.query('select * from business_private.permissions order by worker_id,app_id')).rows,permissions)
    })
    await t.test('revoked approval and operator permissions apply to already open sessions',async()=>{
      await db.exec("delete from business_private.permissions where worker_id='office' and app_id='order_approval'")
      assert.equal((await rpc('office','orders_version')).canApprove,false)
      await assert.rejects(decision('office','cancel','中止'),/承認/)
      await db.exec("delete from business_private.permissions where worker_id='sales'")
      await assert.rejects(ship(),/権限/)
      await assert.rejects(rpc('sales','orders_detail',{p_order_id:s.orderId}),/権限/)
    })
  } finally {await db.close()}
})
