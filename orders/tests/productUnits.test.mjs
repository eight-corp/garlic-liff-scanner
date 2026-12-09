import assert from 'node:assert/strict';
import test from 'node:test';
import {database,seed} from './database.mjs';

test('product shipping units are inferred, editable and restricted to admins',async()=>{
  const {db,rpc}=await database();
  try{
    const example=await seed(rpc);
    const before=await rpc('admin','orders_bootstrap');
    assert.equal(before.products.find(p=>p.id===example.product.id).measure_unit_id,'kg');
    await assert.rejects(rpc('viewer','orders_save_product_units',{p_changes:[{name:'俵'}],p_unit_order:null}),/権限/);
    const changed=await rpc('admin','orders_save_product_units',{p_changes:[{name:'ケース'}],p_unit_order:null});
    const added=changed.product_units.find(unit=>unit.name==='ケース');
    assert.ok(added);
    const product=changed.products.find(p=>p.id===example.product.id);
    const saved=await rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,
      p_data:{...product,measure_unit_id:added.id}});
    assert.equal(saved.products.find(p=>p.id===product.id).measure_unit_id,added.id);
    assert.equal((await rpc('viewer','orders_bootstrap')).product_units.find(unit=>unit.id===added.id).name,'ケース');
  }finally{await db.close();}
});
