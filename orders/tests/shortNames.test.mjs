import assert from 'node:assert/strict';
import test from 'node:test';
import {database,seed} from './database.mjs';
import {shortNamesDeploymentSql} from './deployment.mjs';

test('products and destinations default to their names and use edited short names for existing orders',async()=>{
  const {db,rpc}=await database();
  try {
    const s=await seed(rpc);
    assert.equal(s.product.short_name,s.product.name);
    assert.deepEqual(s.client.deliveries.map(d=>d.short_name),s.client.deliveries.map(d=>d.name));
    await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:true,p_header:s.header,p_items:s.items});
    const productShort='乾燥１kg';
    const destinationShort='試験倉庫';
    const destinationAlias='直接指定テスト';
    await rpc('admin','orders_save_master',{p_kind:'products',p_id:s.product.id,p_revision:s.product.revision,
      p_data:{...s.product,short_name:productShort}});
    const changed=await rpc('admin','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:s.client.revision,
      p_data:{...s.client,default_delivery_short_name:'試験本店',
        deliveries:[{...s.delivery,short_name:destinationShort,alias:destinationAlias}]}});
    const client=changed.clients.find(c=>c.id===s.client.id);
    assert.equal(client.deliveries[0].short_name,'試験本店');
    assert.equal(client.deliveries.find(d=>d.id===s.delivery.id).alias,destinationAlias);

    await db.exec(shortNamesDeploymentSql());
    const detail=await rpc('sales','orders_detail',{p_order_id:s.orderId});
    assert.equal(detail.items[0].product_name,s.product.name);
    assert.equal(detail.items[0].product_short_name,productShort);
    assert.equal(detail.header.delivery_name,s.delivery.name);
    assert.equal(detail.header.delivery_short_name,destinationShort);
    const list=filters=>rpc('sales','orders_list',{p_filters:filters});
    const combined=s.client.name+' / '+destinationShort;
    const rows=(await list({progress_only:true,detail_rows:true,columns:{
      product_name:{include:[productShort]},delivery_display:{include:[combined]}}})).rows;
    assert.equal(rows.length,1);
    assert.equal(rows[0].product_short_name,productShort);
    assert.equal(rows[0].delivery_short_name,destinationShort);
    assert.deepEqual((await list({progress_only:true,detail_rows:true,facet:'product_name'})).values,[productShort]);
    assert.deepEqual((await list({progress_only:true,detail_rows:true,facet:'delivery_display'})).values,[combined]);
    for(const q of [productShort,s.product.name,destinationShort,s.delivery.name])assert.equal((await list({q})).total,1);

    await db.query('update public.orders_orders set delivery_id=null where id=$1',[s.orderId]);
    assert.equal((await rpc('sales','orders_detail',{p_order_id:s.orderId})).header.delivery_short_name,destinationShort);
    const currentProduct=changed.products.find(p=>p.id===s.product.id);
    const reset=await rpc('admin','orders_save_master',{p_kind:'products',p_id:s.product.id,p_revision:currentProduct.revision,
      p_data:{...currentProduct,short_name:''}});
    assert.equal(reset.products.find(p=>p.id===s.product.id).short_name,s.product.name);
  }finally{await db.close();}
});
