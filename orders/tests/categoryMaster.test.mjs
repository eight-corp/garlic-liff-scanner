import assert from 'node:assert/strict'
import test from 'node:test'
import { database, seed } from './database.mjs'
import { categoryMasterDeploymentSql, categoryOrderDeploymentSql } from './deployment.mjs'

test('category master supports rice, custom categories, permissions, and stable references', async () => {
  const {db,rpc}=await database()
  try {
    const s=await seed(rpc)
    await db.exec(`alter table public.orders_products drop constraint orders_products_category_fkey;
      alter table public.orders_products add constraint orders_products_department_check
        check(department in ('dry','black','processed','unclassified'));
      drop table public.orders_categories;`)
    await db.exec(categoryMasterDeploymentSql())
    const save=(p_changes,actor='admin')=>rpc(actor,'orders_save_categories',{p_changes})
    const bootstrap=actor=>rpc(actor,'orders_bootstrap')
    const before=await bootstrap('viewer')
    assert.deepEqual(before.categories.map(({id,name})=>[id,name]),[
      ['dry','乾燥にんにく'],['black','黒にんにく'],['processed','にんにく加工品'],['rice','米'],['unclassified','未分類'],
    ])
    await assert.rejects(save([{name:'野菜'}],'sales'),/権限/)
    await assert.rejects(save([{name:'野菜'}],'viewer'),/権限/)
    await assert.rejects(save([{name:'　　'}]),/1～60文字/)
    await assert.rejects(save([{name:'米'},{name:'登録されない項目'}]),/同じ名前/)
    const updated=await save([{name:'野菜'},{id:'dry',revision:1,name:'乾燥にんにく類'}])
    const newCategory=updated.categories.find(category=>category.name==='野菜')
    assert.ok(newCategory?.id)
    assert.notEqual(updated.version,before.version)
    assert.equal((await rpc('viewer','orders_version')).version,updated.version)
    assert.equal(updated.products.find(product=>product.id===s.product.id).department,'dry')
    await assert.rejects(save([{id:'dry',revision:1,name:'古い画面から変更'}]),/開き直して/)
    const product=(await rpc('admin','orders_save_master',{p_kind:'products',p_id:null,p_revision:0,
      p_data:{name:'米の商品',department:'rice'}})).products.find(row=>row.name==='米の商品')
    const changed=await rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,
      p_data:{...product,department:newCategory.id}})
    assert.equal(changed.products.find(row=>row.id===product.id).department,newCategory.id)
    await assert.rejects(rpc('admin','orders_save_master',{p_kind:'products',p_id:null,p_revision:0,
      p_data:{name:'無効な分類',department:'missing'}}),/カテゴリを選択/)
    await save([{id:'rice',revision:1,name:'米穀'}])
    await db.exec(categoryOrderDeploymentSql())
    const current=(await bootstrap('viewer')).categories
    const rice=current.find(category=>category.id==='rice')
    const order=[rice,...current.filter(category=>category.id!=='rice')]
      .map(({id,revision})=>({id,revision}))
    const reordered=await rpc('admin','orders_save_categories',{p_category_order:order,
      p_changes:[{id:'rice',revision:rice.revision,name:'米穀'}, {name:'魚'}]})
    assert.deepEqual(reordered.categories.slice(0,-1).map(category=>category.id),order.map(category=>category.id))
    assert.equal(reordered.categories.at(-1).name,'魚')
    await assert.rejects(rpc('viewer','orders_save_categories',{p_category_order:order,p_changes:[]}),/権限/)
    await assert.rejects(rpc('admin','orders_save_categories',{p_category_order:order,p_changes:[]}),/開き直して/)
    await db.exec(categoryMasterDeploymentSql())
    const reapplied=await bootstrap('viewer')
    assert.equal(reapplied.categories[0].name,'米穀')
    assert.equal(reapplied.categories.find(row=>row.id===newCategory.id).name,'野菜')
    const privileges=await db.query("select has_table_privilege('anon','public.orders_categories','SELECT,INSERT,UPDATE,DELETE') as exposed, relrowsecurity from pg_class where oid='public.orders_categories'::regclass")
    assert.deepEqual(privileges.rows,[{exposed:false,relrowsecurity:true}])
  } finally { await db.close() }
})
