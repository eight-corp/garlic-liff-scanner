import assert from 'node:assert/strict';
import test from 'node:test';
import {summarizeDailyShipping} from '../daily-shipping.js';
import {database,seed} from './database.mjs';
import {dailyShippingDeploymentSql} from './deployment.mjs';

test('daily shipping totals use retail packs, nested nets and explicit conversions',()=>{
  const line={category:'dry',status:'ready',specification:'',case_format:'',cases:1,loose:0,pack_size:10};
  const report=summarizeDailyShipping([
    {...line,name:'にんにく2Lサイズ 1玉',case_format:'12P×10ネット',cases:2,loose:1},
    {...line,name:'にんにく2Lサイズ',case_format:'1kg×10ネット'},
    {...line,name:'にんにくA品 Lサイズ',bulbs_per_unit:5,grams_per_unit:150,status:'working'},
    {...line,name:'黒の極 160g3パックセット 化粧箱',category:'black',pack_size:8,status:'pending'},
    {...line,name:'極黒 500g',category:'black',pack_size:12,loose:2,status:'pending'},
    {...line,name:'極黒 500g',category:'black',pack_size:null,status:'shipped'},
    {...line,name:'取消',status:'cancelled'},
  ]);
  assert.deepEqual(report.statuses,['pending','working','ready','shipped']);
  assert.equal(report.categories.black.total.statuses.pending.grams,10840);
  assert.equal(report.categories.black.total.total.missingWeight,1);
  assert.equal(report.categories.black.total.total.units,22);
  assert.equal(report.categories.black.total.total.missingUnits,1);
  assert.deepEqual(report.categories.dry.rows.find(row=>row.label==='2L').total,
    {lines:2,grams:10000,units:31,bulbs:252,missingWeight:1,missingUnits:0,missingBulbs:1,missingMeasureUnit:2});
  assert.deepEqual(report.categories.dry.rows.find(row=>row.label==='A品 L').total,
    {lines:1,grams:1500,units:10,bulbs:50,missingWeight:0,missingUnits:0,missingBulbs:0,missingMeasureUnit:1});
});

test('daily shipping accepts thousands separators and leaves weight ranges unset',()=>{
  const line={category:'dry',status:'ready',cases:1,loose:0,pack_size:2};
  const report=summarizeDailyShipping([
    {...line,specification:'2L',name:'にんにく 1,200g'},
    {...line,specification:'M',name:'にんにく 100～120g 2～3玉'},
  ]);
  const rows=report.categories.dry.rows;
  assert.equal(rows.find(row=>row.label==='2L').total.grams,2400);
  assert.equal(rows.find(row=>row.label==='M').total.missingWeight,1);
  assert.equal(rows.find(row=>row.label==='M').total.units,2);
  assert.equal(rows.find(row=>row.label==='M').total.missingBulbs,1);
});

test('grams and kilograms are combined, and the other units and categories remain separate',()=>{
  const report=summarizeDailyShipping([
    {category:'dry',status:'ready',name:'にんにく 500g',specification:'',cases:1,loose:0,pack_size:2,measure_unit:'kg'},
    {category:'dry',status:'ready',name:'にんにく 500g',specification:'',cases:1,loose:1,pack_size:2,measure_unit:'g'},
    {category:'dry',status:'ready',name:'にんにく 500g',specification:'',cases:0,loose:3,pack_size:2,measure_unit:'袋'},
    {category:'rice',status:'ready',name:'米 125g',specification:'',cases:0,loose:2,measure_unit_id:'g',measure_unit:'グラム'},
  ]);
  assert.deepEqual(report.categories.dry.total.total.measures,{
    kg:{value:2.5,missing:0,lines:2},袋:{value:3,missing:0,lines:1},
  });
  assert.deepEqual(report.categories.rice.rows[0].total.measures,{kg:{value:0.25,missing:0,lines:1}});
  assert.equal(report.categories.rice.rows[0].total.units,2);
});

test('progress shipping includes every date and uses order progress and saved pack counts',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc,{linkBlack:true});
    await db.exec(dailyShippingDeploymentSql());
    const {day,next_day}= (await db.query("select ((now() at time zone 'Asia/Tokyo')::date)::text as day, ((now() at time zone 'Asia/Tokyo')::date+1)::text next_day")).rows[0];
    const saveProduct=(product,fields)=>rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,p_data:{...product,...fields}});
    const boot=await saveProduct(s.product,{pack_size:10,dispatch_grams_per_unit:'120.125',dispatch_bulbs_per_unit:12});
    const product=boot.products.find(row=>row.id===s.product.id);
    const order=(shipDate,items,p_submit=false)=>rpc('sales','orders_save',{
      p_order_id:crypto.randomUUID(),p_revision:0,p_header:{...s.header,requested_ship_date:shipDate},
      p_items:items.map(item=>({...item,id:crypto.randomUUID()})),p_submit,
    });
    await order(day,[{product_id:product.id,quantity:2,loose_quantity:1}],true);
    await order(day,[{product_id:s.black.id,quantity:0,loose_quantity:5}]);
    await order(next_day,[{product_id:s.black.id,quantity:0,loose_quantity:99}]);
    const cancelled=await order(day,[{product_id:s.black.id,quantity:0,loose_quantity:30}],true);
    await rpc('office','orders_decide',{p_order_id:cancelled.header.id,p_revision:cancelled.header.revision,p_action:'cancel',p_reason:'テスト'});
    const extra=(await rpc('admin','orders_save_master',{p_kind:'products',p_id:null,p_revision:0,
      p_data:{name:'分類待ちの商品',department:'unclassified'}}));
    const unclassified=extra.products.find(product=>product.name==='分類待ちの商品');
    const client=extra.clients.find(row=>row.id===s.client.id);
    await rpc('admin','orders_save_master',{p_kind:'clients',p_id:client.id,p_revision:client.revision,
      p_data:{...client,product_ids:[...client.product_ids,unclassified.id]}});
    const unclassifiedOrder=()=>order(day,[{product_id:unclassified.id,quantity:0,loose_quantity:1}],true);
    const confirmed=await unclassifiedOrder();
    await rpc('office','orders_approve',{p_order_id:confirmed.header.id,p_revision:confirmed.header.revision});
    const returned=await unclassifiedOrder();
    await rpc('office','orders_decide',{p_order_id:returned.header.id,p_revision:returned.header.revision,p_action:'return',p_reason:'確認待ち'});
    await saveProduct(product,{pack_size:20});
    await assert.rejects(rpc('outsider','orders_daily_shipping'),/権限/);
    const daily=await rpc('viewer','orders_daily_shipping');
    assert.equal(daily.day,day);
    assert.equal(daily.lines.length,2);
    assert.deepEqual(daily.status_counts,{
      draft:{orders:1,unclassified:0},pending:{orders:1,unclassified:0},
      confirmed:{orders:1,unclassified:1},returned:{orders:1,unclassified:1},
    });
    assert.equal(daily.unclassified_count,2);
    const tomorrow=await rpc('viewer','orders_daily_shipping',{p_day:next_day});
    assert.equal(tomorrow.day,next_day);
    assert.deepEqual(tomorrow.status_counts,{draft:{orders:1,unclassified:0}});
    assert.equal(tomorrow.lines[0].loose,99);
    await assert.rejects(rpc('outsider','orders_progress_shipping'),/権限/);
    const report=await rpc('viewer','orders_progress_shipping');
    const progress=await rpc('viewer','orders_list',{p_filters:{hide_cancelled:true}});
    assert.equal(Object.values(report.status_counts).reduce((sum,state)=>sum+state.orders,0),progress.total);
    assert.deepEqual(report.status_counts,{...daily.status_counts,draft:{orders:2,unclassified:0}});
    assert.equal(report.lines.length,5);
    assert.equal(report.lines.filter(line=>line.category==='unclassified').length,2);
    assert.deepEqual(report.lines.filter(line=>line.category==='black').map(line=>line.loose).sort((a,b)=>a-b),[5,99]);
    const progressToday=await rpc('viewer','orders_progress_shipping',{p_day:day});
    assert.equal(progressToday.day,day);
    assert.deepEqual(progressToday.status_counts,daily.status_counts);
    assert.equal(progressToday.lines.length,4);
    assert.equal(progressToday.lines.filter(line=>line.category==='unclassified').length,2);
    const progressTomorrow=await rpc('viewer','orders_progress_shipping',{p_day:next_day});
    assert.deepEqual(progressTomorrow.status_counts,tomorrow.status_counts);
    assert.equal(progressTomorrow.lines[0].loose,99);
    await assert.rejects(rpc('outsider','orders_progress_shipping',{p_day:day}),/権限/);
    const dry=daily.lines.find(line=>line.category==='dry');
    assert.equal(dry.status,'pending');
    assert.equal(dry.pack_size,10);
    assert.equal(dry.grams_per_unit,120.125);
    const totals=summarizeDailyShipping(daily.lines);
    assert.equal(totals.categories.dry.total.total.bulbs,252);
    assert.equal(totals.categories.black.total.statuses.draft.grams,1000);
  }finally{await db.close();}
});
