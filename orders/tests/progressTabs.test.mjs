import test from 'node:test';
import assert from 'node:assert/strict';
import {database,seed} from './database.mjs';
import {progressTabsDeploymentSql} from './deployment.mjs';

test('shared workshop tabs filter mixed orders by line before approval and after approval',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc,{linkBlack:true});
    const initial=await rpc('admin','orders_bootstrap');
    await db.exec(progressTabsDeploymentSql());
    const blackTab={id:crypto.randomUUID(),name:'黒にんにく作業場',categories:['black']};
    const sharedTab={id:crypto.randomUUID(),name:'共用作業場',categories:['black','dry']};
    const save=(actor,revision,tabs)=>rpc(actor,'orders_save_progress_tabs',{p_revision:revision,p_tabs:tabs});
    await assert.rejects(save('sales',initial.progress_tabs_revision,[blackTab]),/権限/);
    await assert.rejects(save('admin',initial.progress_tabs_revision,[{...blackTab,categories:[]}]),/カテゴリ/);
    await assert.rejects(save('admin',initial.progress_tabs_revision,[{...blackTab,categories:['unknown']}]),/カテゴリ/);
    const configured=await save('admin',initial.progress_tabs_revision,[sharedTab,blackTab]);
    assert.deepEqual(configured.progress_tabs,[sharedTab,blackTab]);
    assert.notEqual(configured.version,initial.version);
    assert.equal((await rpc('viewer','orders_version')).version,configured.version);
    assert.deepEqual((await rpc('viewer','orders_bootstrap')).progress_tabs,[sharedTab,blackTab]);
    await assert.rejects(save('admin',initial.progress_tabs_revision,[]),/別の担当者/);

    const items=[...s.items,{id:crypto.randomUUID(),product_id:s.black.id,quantity:3}];
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:true,p_header:s.header,p_items:items});
    const list=(tab,facet)=>rpc('viewer','orders_list',{p_filters:{
      detail_rows:true,progress_only:true,hide_cancelled:true,progress_tab:tab,facet
    }});
    assert.deepEqual((await list(blackTab.id)).rows.map(row=>row.line_id),[items[1].id]);
    assert.deepEqual((await list(sharedTab.id)).rows.map(row=>row.line_id),items.map(item=>item.id));
    assert.equal((await list()).total,2);
    assert.deepEqual((await list(blackTab.id,'product_name')).values,[s.black.name]);
    assert.deepEqual((await list(blackTab.id,'department')).values,['black']);
    assert.deepEqual((await list(blackTab.id,'progress')).values,['pending']);

    await rpc('office','orders_approve',{p_order_id:s.orderId,p_revision:order.header.revision});
    assert.deepEqual((await list(blackTab.id)).rows.map(row=>row.line_progress),['confirmed']);
    const removed=await save('admin',configured.progress_tabs_revision,[sharedTab]);
    assert.deepEqual(removed.progress_tabs,[sharedTab]);
    assert.equal((await list(blackTab.id)).total,0);
    assert.equal((await list()).total,2);
    const acl=await db.query(`select has_table_privilege('anon','orders_private.progress_settings','SELECT,UPDATE') allowed`);
    assert.equal(acl.rows[0].allowed,false);
  }finally{await db.close();}
});
