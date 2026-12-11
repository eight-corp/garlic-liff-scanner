import test from 'node:test';
import assert from 'node:assert/strict';
import {database,seed} from './database.mjs';
import {clientNotesDeploymentSql,deploymentSql,packingMethodsDeploymentSql,productPhotoSwapDeploymentSql} from './deployment.mjs';

test('product photo rotation and swaps preserve image bytes and require admin access',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const image='/9j/AA==';
    const save=(product,fields)=>rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,
      p_revision:product.revision,p_data:{...product,...fields}});
    await assert.rejects(save(s.product,{swap_photos:true}),/商品写真が2枚/);
    let boot=await save(s.product,{photo_data:image,photo_data_2:'/9j/AQ=='});
    let product=boot.products.find(p=>p.id===s.product.id);
    await db.exec(deploymentSql({photoRotation:true}));
    await db.exec(productPhotoSwapDeploymentSql());
    const rotate=(actor,rotation,revision=product.revision)=>rpc(actor,'orders_rotate_product_photo',{
      p_product_id:product.id,p_revision:revision,p_rotation:rotation
    });
    assert.equal(product.photo_rotation,0);
    await assert.rejects(rotate('sales',90),/権限/);
    await assert.rejects(rotate('admin',45),/角度/);
    const updated=await rotate('admin',90);
    assert.deepEqual(updated,{revision:product.revision+1,photo_rotation:90});
    await assert.rejects(rotate('admin',180),/更新/);
    boot=await rpc('viewer','orders_bootstrap');
    product=boot.products.find(p=>p.id===s.product.id);
    assert.equal(product.photo_rotation,90);
    assert.equal(await rpc('viewer','orders_product_photo',{p_product_id:product.id}),image);
    assert.equal(await rpc('viewer','orders_product_photo_two',{p_product_id:product.id}),'/9j/AQ==');
    const second=await rpc('admin','orders_rotate_product_photo_slot',{
      p_product_id:product.id,p_revision:product.revision,p_rotation:270,p_slot:2
    });
    product.revision=second.revision;
    await assert.rejects(rpc('sales','orders_save_master',{p_kind:'products',p_id:product.id,
      p_revision:product.revision,p_data:{...product,swap_photos:true}}),/権限/);
    const swapped=(await save(product,{swap_photos:true})).products.find(p=>p.id===product.id);
    assert.equal(swapped.revision,product.revision+1);
    assert.equal(swapped.photo_rotation,270);
    assert.equal(swapped.photo_rotation_2,90);
    assert.equal(await rpc('viewer','orders_product_photo',{p_product_id:product.id}),'/9j/AQ==');
    assert.equal(await rpc('viewer','orders_product_photo_two',{p_product_id:product.id}),image);
    await assert.rejects(save(product,{swap_photos:true}),/更新/);
    const replacement=await save(swapped,{photo_data:image});
    assert.equal(replacement.products.find(p=>p.id===product.id).photo_rotation,0);
    assert.equal(replacement.products.find(p=>p.id===product.id).photo_rotation_2,90);
  }finally{await db.close();}
});

test('packing imports preserve photos, leave classification open, and keep existing order quantities',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const key='7'.repeat(64);
    const input={p_key:key,p_data:{name:'取込商品',case_format:'100g×24袋',pack_size:24,parcel_case_limit:3,packing_limits:{outer_box:[6],band:[3]}},p_photo:'/9j/AA=='};
    await assert.rejects(rpc('sales','orders_import_product',input),/権限/);
    assert.equal(await rpc('admin','orders_import_product',input),true);
    assert.equal(await rpc('admin','orders_import_product',input),false);
    const newer={...input,p_key:'8'.repeat(64),p_data:{...input.p_data,legacy_keys:[key]}};
    assert.equal(await rpc('admin','orders_import_product',newer),false);
    await assert.rejects(rpc('admin','orders_import_product',{...newer,p_data:{...newer.p_data,legacy_keys:[null]}}),/照合情報/);
    let boot=await rpc('admin','orders_bootstrap');
    const product=boot.products.find(row=>row.import_key===key);
    assert.deepEqual([product.department,product.case_format,product.pack_size,product.parcel_case_limit,product.packing_method,product.has_photo],['unclassified','100g×24袋',24,3,null,true]);
    assert.deepEqual(product.packing_limits,{outer_box:[6],band:[3]});
    assert.equal(await rpc('viewer','orders_product_photo',{p_product_id:product.id}),input.p_photo);
    assert.equal((await db.query("select has_table_privilege('anon','orders_product_photos','select') allowed")).rows[0].allowed,false);
    assert.deepEqual(boot.clients[0].product_ids,[s.product.id]);
    const save=(row,change)=>rpc('admin','orders_save_master',{p_kind:'products',p_id:row.id,p_revision:row.revision,p_data:{...row,...change}});
    boot=await save(product,{department:'black',packing_method:'band'});
    assert.equal(boot.products.find(row=>row.id===product.id).department,'black');
    const replacement='/9j/AQ==';
    boot=await save(boot.products.find(row=>row.id===product.id),{photo_data:replacement});
    assert.equal(boot.products.find(row=>row.id===product.id).import_key,key);
    assert.equal(await rpc('viewer','orders_product_photo',{p_product_id:product.id}),replacement);
    assert.equal(await rpc('admin','orders_import_product',input),false);
    const original=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:true});
    await save(s.product,{department:'processed'});
    const order=await rpc('sales','orders_detail',{p_order_id:s.orderId});
    assert.equal(order.items[0].department,'processed');
    assert.equal(order.items[0].quantity,original.items[0].quantity);
    assert.equal(order.items[0].unit,original.items[0].unit);
    const version=(await rpc('admin','orders_version')).version;
    await db.query('update orders_products set active=false,archived_at=now() where id=any($1::uuid[])',[[product.id,s.product.id]]);
    boot=await rpc('admin','orders_bootstrap');
    assert.notEqual(boot.version,version);
    assert.equal((await rpc('admin','orders_version')).version,boot.version);
    assert.equal((await rpc('sales','orders_detail',{p_order_id:s.orderId})).items[0].product_id,s.product.id);
    assert.equal(await rpc('admin','orders_import_product',input),true);
    assert.equal(await rpc('admin','orders_import_product',input),false);
    assert.equal(await rpc('viewer','orders_product_photo',{p_product_id:product.id}),replacement);
  }finally{await db.close();}
});

test('workbook client import keeps independent product settings and is safe to repeat',async()=>{
  const {db,rpc}=await database();
  try{
    const importProduct=key=>rpc('admin','orders_import_product',{p_key:key,p_data:{name:'共通商品',pack_size:12},p_photo:null});
    const keys=['a'.repeat(64),'b'.repeat(64)];
    for(const key of keys)await importProduct(key);
    const entry={name:'取込取引先',products:[
      {product_key:keys[0],carrier_name:'福山通運',shipping_instructions:'午前着',handling_notes:'休日不可',delivery_slip:'貼付け'},
      {product_key:keys[1],carrier_name:'佐川急便'},
      {product_key:'c'.repeat(64),carrier_name:'佐川急便'},
    ]};
    const run=actor=>rpc(actor,'orders_import_clients',{p_rows:[entry]});
    await assert.rejects(run('sales'),/権限/);
    assert.deepEqual(await run('admin'),{added:1,links:2,missing:1,failures:[]});
    let boot=await rpc('admin','orders_bootstrap');
    const client=boot.clients[0],id=boot.products.find(p=>p.import_key===keys[0]).id;
    assert.equal(client.deliveries[0].name,entry.name);
    assert.equal(client.product_packing[id].delivery_slip,'貼付け');
    assert.equal(boot.carriers.find(c=>c.id===client.product_packing[id].carrier_id).name,'福山通運');
    assert.notEqual(client.product_packing[client.product_ids.find(p=>p!==id)].carrier_id,client.product_packing[id].carrier_id);
    await rpc('admin','orders_save_master',{p_kind:'clients',p_id:client.id,p_revision:client.revision,
      p_data:{...client,product_packing:{[id]:{handling_notes:'手入力'}}}});
    assert.deepEqual(await run('admin'),{added:0,links:0,missing:1,failures:[]});
    boot=await rpc('admin','orders_bootstrap');
    assert.equal(boot.clients[0].product_packing[id].handling_notes,'手入力');
    assert.equal(boot.clients[0].product_packing[id].shipping_instructions,'午前着');
  }finally{await db.close();}
});

test('photo editions import as separate products and populate the notes',async()=>{
  const {db,rpc}=await database();
  try{
    for(const [key,edition] of [['a','新'],['b','旧']]){
      assert.equal(await rpc('admin','orders_import_product',{
        p_key:key.repeat(64),p_data:{name:'同名の商品',photo_edition:edition},p_photo:'/9j/AA==',
      }),true);
    }
    const {products}=await rpc('admin','orders_bootstrap');
    assert.deepEqual(products.map(p=>[p.photo_edition,p.notes]).sort(),[['新','新'],['旧','旧']]);
    assert.equal(products[0].photo_digest,products[1].photo_digest);
    await assert.rejects(rpc('admin','orders_import_product',{
      p_key:'c'.repeat(64),p_data:{name:'同名の商品',photo_edition:'その他'},p_photo:null,
    }),/新旧区分/);
  }finally{await db.close();}
});

test('bulk product import rejects unauthorized users, skips duplicates and preserves successful rows',async()=>{
  const {db,rpc}=await database();
  try{
    const row=(key,name,edition)=>({key:key.repeat(64),data:{name,photo_edition:edition},photo:'/9j/AA=='});
    const first=row('a','同じ商品','新'),old=row('b','同じ商品','旧');
    const invalid=row('c','異常な商品','その他');
    const bulk=(actor,rows)=>rpc(actor,'orders_import_products',{p_rows:rows});
    await assert.rejects(bulk('sales',[first]),/権限/);
    await assert.rejects(bulk('admin',Array(21).fill(first)),/20件/);
    assert.equal((await bulk('admin',[first])).added,1);
    const result=await bulk('admin',[first,invalid,old]);
    assert.equal(result.added,1);
    assert.deepEqual(result.failures,[{key:invalid.key,message:'写真セルの新旧区分が不正です。'}]);
    assert.deepEqual(await bulk('admin',[first,old]),{added:0,failures:[]});
    assert.deepEqual((await rpc('admin','orders_bootstrap')).products.map(p=>p.notes).sort(),['新','旧']);
  }finally{await db.close();}
});

test('manual product photos can be added and only unreferenced products can be deleted',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const remove=(row,actor='admin')=>rpc(actor,'orders_delete_product',{p_product_id:row.id,p_revision:row.revision});
    const save=(row,data)=>rpc('admin','orders_save_master',{p_kind:'products',p_id:row.id,p_revision:row.revision,p_data:{...row,...data}});
    assert.equal(s.black.can_delete,true);
    const photo='/9j/AA==';
    let boot=await save(s.black,{photo_data:photo});
    const black=boot.products.find(p=>p.id===s.black.id);
    assert.equal(black.has_photo,true);
    assert.equal(black.import_key,null);
    await assert.rejects(save(black,{photo_data:'aGVsbG8='}),/JPEG/);
    assert.equal(await rpc('viewer','orders_product_photo',{p_product_id:black.id}),photo);
    await assert.rejects(remove(s.black),/更新/);
    await assert.rejects(remove(black,'sales'),/権限/);
    await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:true});
    boot=await rpc('admin','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:s.client.revision,p_data:{...s.client,product_ids:[black.id]}});
    for(const id of [s.product.id,black.id]){
      const product=boot.products.find(p=>p.id===id);
      assert.equal(product.can_delete,false);
      await assert.rejects(remove(product),/使用されている/);
    }
    const client=boot.clients.find(c=>c.id===s.client.id);
    await rpc('admin','orders_save_master',{p_kind:'clients',p_id:client.id,p_revision:client.revision,p_data:{...client,product_ids:[]}});
    boot=await remove(black);
    assert.equal(boot.products.some(p=>p.id===black.id),false);
    assert.equal((await db.query('select product_id from orders_product_photos where product_id=$1',[black.id])).rows.length,0);
  }finally{await db.close();}
});

test('bulk product deletion checks permission, current references, and the confirmed snapshot',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const saveProduct=(data,row)=>rpc('admin','orders_save_master',{
      p_kind:'products',p_id:row?.id??null,p_revision:row?.revision??0,
      p_data:{...row,department:'black',...data},
    });
    await saveProduct({name:'写真付き商品',photo_data:'/9j/AA=='});
    await saveProduct({name:'無効の商品',active:false});
    await saveProduct({name:'確認後に更新する商品'});
    const archived=(await saveProduct({name:'アーカイブ済み'})).products.find(p=>p.name==='アーカイブ済み');
    await db.query('update orders_products set active=false,archived_at=now() where id=$1',[archived.id]);
    const {products}=await rpc('admin','orders_bootstrap');
    const targets=products.map(({id,revision})=>({id,revision}));
    const remove=(actor='admin')=>rpc(actor,'orders_delete_unused_products',{p_products:targets});
    await assert.rejects(remove('sales'),/権限/);
    await assert.rejects(remove('viewer'),/権限/);
    const edited=products.find(p=>p.name==='確認後に更新する商品');
    await saveProduct({notes:'更新済み'},edited);
    await saveProduct({name:'確認後に追加した商品'});
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:true});
    await rpc('admin','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:s.client.revision,p_data:{...s.client,product_ids:[s.black.id]}});
    const result=await remove();
    assert.deepEqual([result.deleted,result.skipped],[2,4]);
    assert.deepEqual(result.boot.products.map(p=>p.name).sort(),
      ['乾燥にんにく','黒にんにく','確認後に更新する商品','確認後に追加した商品','アーカイブ済み'].sort());
    assert.equal((await db.query('select count(*)::integer as n from orders_product_photos')).rows[0].n,0);
    assert.deepEqual(await rpc('sales','orders_detail',{p_order_id:s.orderId}),order);
    assert.deepEqual(result.boot.clients[0].product_ids,[s.black.id]);
    const retried=await remove();
    assert.deepEqual([retried.deleted,retried.skipped],[0,targets.length]);
    assert.equal(retried.boot.version,result.boot.version);
  }finally{await db.close();}
});

test('packing belongs to the client product and saved order calculations retain the original setting',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const saveClient=(client,fields)=>rpc('admin','orders_save_master',{
      p_kind:'clients',p_id:client.id,p_revision:client.revision,p_data:{...client,...fields},
    });
    const pack={pack_size:12,case_format:'12P×12ネット',parcel_case_limit:3,packing_method:'band'};
    const config=(client,packing)=>saveClient(client,{
      product_ids:[s.product.id],product_packing:{[s.product.id]:packing},
    });
    await assert.rejects(config(s.client,{...pack,pack_size:'0'}),/入数/);
    let boot=await config(s.client,pack);
    const client=boot.clients.find(c=>c.id===s.client.id);
    assert.deepEqual(client.product_packing[s.product.id],pack);
    assert.equal(boot.products.find(p=>p.id===s.product.id).pack_size,null);
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:false});
    assert.equal(order.items[0].effective_pack_size,12);
    await config(client,{...pack,pack_size:20});
    const edited=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:order.header.revision,p_header:s.header,p_items:s.items,p_submit:true});
    assert.equal(edited.items[0].effective_pack_size,12);
    assert.equal((await rpc('sales','orders_list',{p_filters:{detail_rows:true}})).rows[0].packed_quantity,'120');
    const next=await rpc('sales','orders_save',{p_order_id:crypto.randomUUID(),p_revision:0,p_header:s.header,
      p_items:[{...s.items[0],id:crypto.randomUUID()}],p_submit:false});
    assert.equal(next.items[0].effective_pack_size,20);
    boot=await rpc('admin','orders_save_master',{p_kind:'clients',p_id:null,p_revision:0,p_data:{name:'別の取引先',code:'CLIENT2',
      product_ids:[s.product.id],product_packing:{[s.product.id]:{pack_size:5}}}});
    const second=boot.clients.find(c=>c.name==='別の取引先');
    const different=await rpc('sales','orders_save',{p_order_id:crypto.randomUUID(),p_revision:0,
      p_header:{...s.header,client_id:second.id,delivery_id:second.id},p_items:[{...s.items[0],id:crypto.randomUUID()}],p_submit:false});
    assert.equal(different.items[0].effective_pack_size,5);
  }finally{await db.close();}
});

test('master packaging, customer stores, product selections and carrier defaults are persisted safely',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const save=(kind,row,data,actor='admin')=>rpc(actor,'orders_save_master',{p_kind:kind,p_id:row.id,p_revision:row.revision,p_data:{...row,...data}});
    let boot=await save('products',s.product,{code:'0490123456789',pack_size:'12',case_pack_size:'4'});
    let product=boot.products.find(p=>p.id===s.product.id);
    assert.equal(product.code,'0490123456789');assert.equal(product.pack_size,12);assert.equal(product.case_pack_size,4);assert.equal(product.unit,'袋');
    for(const bad of ['0','-1','1.5','text','1000000'])await assert.rejects(save('products',product,{pack_size:bad}),/入数/);
    await assert.rejects(save('products',product,{case_pack_size:'2.5'}),/大箱入数/);
    boot=await save('clients',s.client,{store_name:'本店',postal_code:'０１２３４５６',default_carrier_id:s.carrier.id,product_ids:[product.id,s.black.id,product.id]});
    let client=boot.clients.find(c=>c.id===s.client.id);
    assert.equal(client.store_name,'本店');assert.equal(client.postal_code,'012-3456');assert.equal(client.default_carrier_id,s.carrier.id);
    assert.deepEqual([...client.product_ids].sort(),[product.id,s.black.id].sort());
    const before=JSON.stringify((await db.query('select to_jsonb(c) c from orders_clients c')).rows);
    await assert.rejects(save('clients',client,{postal_code:'123'}),/郵便番号/);
    await assert.rejects(save('clients',client,{product_ids:[crypto.randomUUID()]}),/取扱商品/);
    await assert.rejects(save('clients',client,{default_carrier_id:crypto.randomUUID()}),/配送業者/);
    await assert.rejects(save('clients',client,{product_ids:'bad'}),/取扱商品/);
    await assert.rejects(save('clients',client,{store_name:'改変'},'sales'),/権限/);
    assert.equal(JSON.stringify((await db.query('select to_jsonb(c) c from orders_clients c')).rows),before);
    const legacyPayload={code:client.code,name:client.name,contact_name:client.contact_name,phone:client.phone,address:client.address,active:true};
    boot=await rpc('admin','orders_save_master',{p_kind:'clients',p_id:client.id,p_revision:client.revision,p_data:legacyPayload});
    client=boot.clients.find(c=>c.id===client.id);
    assert.equal(client.store_name,'本店');assert.equal(client.postal_code,'012-3456');assert.equal(client.default_carrier_id,s.carrier.id);assert.equal(client.product_ids.length,2);
    await assert.rejects(save('clients',s.client,{product_ids:[]}),/更新/);
    boot=await save('products',s.black,{active:false});
    boot=await save('clients',client,{product_ids:[product.id,s.black.id]});
    client=boot.clients.find(c=>c.id===client.id);
    boot=await save('clients',client,{product_ids:[product.id]});client=boot.clients.find(c=>c.id===client.id);
    await assert.rejects(save('clients',client,{product_ids:[product.id,s.black.id]}),/取扱商品/);
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:true});
    assert.equal(order.header.client_name,'テスト取引先 本店');assert.equal(order.items[0].unit,'袋');
    const oldUnit=product.unit;
    const {unit,...newProductPayload}=product;
    boot=await rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,p_data:{...newProductPayload,pack_size:'24',case_pack_size:''}});
    product=boot.products.find(p=>p.id===product.id);
    assert.equal(product.unit,oldUnit);assert.equal(product.pack_size,24);assert.equal(product.case_pack_size,null);
    const old=await rpc('sales','orders_detail',{p_order_id:s.orderId});
    assert.equal(old.items[0].quantity,order.items[0].quantity);assert.equal(old.items[0].unit,'袋');
    boot=await save('clients',client,{product_ids:[]});assert.deepEqual(boot.clients.find(c=>c.id===client.id).product_ids,[]);
    assert.equal((await db.query("select has_table_privilege('anon','orders_client_products','select') allowed")).rows[0].allowed,false);
  }finally{await db.close();}
});

test('upgrading legacy master rows adds empty fields without changing any existing columns or orders',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:true});
    await db.exec(`drop table orders_client_products;
      alter table orders_products drop column pack_size,drop column case_pack_size,drop column band_box_count,drop column notes;
      drop index orders_products_code_lookup;
      alter table orders_products drop constraint orders_products_code_check;
      alter table orders_products add constraint orders_products_code_check check(length(code) between 1 and 40),add constraint orders_products_code_key unique(code);
      alter table orders_clients drop column store_name,drop column postal_code,drop column default_carrier_id;`);
    await db.exec(deploymentSql());
    const boot=await rpc('admin','orders_bootstrap');
    assert.equal(boot.products.find(p=>p.id===s.product.id).unit,'袋');
    assert.equal(boot.products.find(p=>p.id===s.product.id).pack_size,null);
    assert.equal(boot.products.find(p=>p.id===s.product.id).band_box_count,null);
    assert.equal(boot.products.find(p=>p.id===s.product.id).notes,'');
    assert.equal(boot.clients[0].store_name,'');assert.equal(boot.clients[0].postal_code,'');assert.equal(boot.clients[0].default_carrier_id,null);assert.deepEqual(boot.clients[0].product_ids,[]);
    assert.deepEqual(await rpc('sales','orders_detail',{p_order_id:s.orderId}),order);
    await db.exec(deploymentSql());
  }finally{await db.close();}
});

test('optional JAN and band box counts preserve order snapshots and master protections',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const create=data=>rpc('admin','orders_save_master',{p_kind:'products',p_id:null,p_revision:0,p_data:{name:'JANなし',department:'dry',pack_size:'24',case_pack_size:'4',...data}});
    const save=(row,data)=>rpc('admin','orders_save_master',{p_kind:'products',p_id:row.id,p_revision:row.revision,p_data:{...row,...data}});
    let boot=await create({band_box_count:'2',notes:'24入の箱を2箱で1個口'});
    let product=boot.products.find(p=>p.name==='JANなし');
    assert.equal(product.code,'');assert.equal(product.pack_size,24);assert.equal(product.case_pack_size,4);assert.equal(product.band_box_count,2);assert.equal(product.notes,'24入の箱を2箱で1個口');
    boot=await create({name:'別のJANなし',code:'  '});
    assert.equal(boot.products.filter(p=>p.code==='').length,2);
    for(const bad of ['0','-1','1.5','text','1000000'])await assert.rejects(save(product,{band_box_count:bad}),/バンド/);
    await assert.rejects(create({name:''}),/商品名/);
    await assert.rejects(save(product,{notes:'a'.repeat(2001)}),/備考/);
    await assert.rejects(save(product,{code:'a'.repeat(41)}),/JANコード/);
    boot=await save(product,{code:'0490123456789'});product=boot.products.find(p=>p.id===product.id);
    boot=await create({code:product.code});assert.equal(boot.warnings.length,1);assert.match(boot.warnings[0],/重複/);
    boot=await create({code:'  '+product.code+'  '});assert.equal(boot.products.filter(p=>p.code===product.code).length,3);assert.match(boot.warnings[0],/2商品/);
    boot=await save(product,{code:''});product=boot.products.find(p=>p.id===product.id);
    const {band_box_count,notes,...legacy}=product;
    boot=await rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,p_data:{...legacy,name:'旧クライアント編集'}});
    product=boot.products.find(p=>p.id===product.id);
    assert.equal(product.band_box_count,band_box_count);assert.equal(product.notes,notes);
    await rpc('admin','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:s.client.revision,
      p_data:{...s.client,product_ids:[s.product.id,product.id]}});
    const items=[{id:crypto.randomUUID(),product_id:product.id,quantity:48}];
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:items,p_submit:true});
    assert.equal(order.items[0].product_code,'');assert.equal(order.items[0].quantity,48);
    boot=await save(product,{band_box_count:'',notes:''});product=boot.products.find(p=>p.id===product.id);
    assert.equal(product.band_box_count,null);assert.equal(product.notes,'');
    assert.deepEqual(await rpc('sales','orders_detail',{p_order_id:s.orderId}),order);
    await assert.rejects(rpc('sales','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,p_data:product}),/権限/);
    await assert.rejects(rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:1,p_data:product}),/更新/);
    await db.exec(deploymentSql());
    assert.deepEqual(await rpc('sales','orders_detail',{p_order_id:s.orderId}),order);
    await assert.rejects(rpc('admin','orders_save_master',{p_kind:'clients',p_id:null,p_revision:0,p_data:{code:'任意',name:''}}),/取引先名/);
    await assert.rejects(rpc('admin','orders_save_master',{p_kind:'carriers',p_id:null,p_revision:0,p_data:{code:'',name:'配送'}}),/コード/);
  }finally{await db.close();}
});

test('an unused client and its settings can be deleted without reusing its code',async()=>{
  const {db,rpc}=await database();
  try{
    const s=await seed(rpc);
    const save=data=>rpc('admin','orders_save_master',{p_kind:'clients',p_id:null,p_revision:0,p_data:data});
    const fresh=await save({name:'削除対象',product_ids:[s.black.id],deliveries:[{id:crypto.randomUUID(),name:'別倉庫'}]});
    const client=fresh.clients.find(c=>c.name==='削除対象');
    assert.equal(client.can_delete,true);
    assert.equal(client.code,'0002');
    const remove=(row,actor='admin')=>rpc(actor,'orders_delete_client',{p_client_id:row.id,p_revision:row.revision});
    await assert.rejects(remove(client,'sales'),/権限/);
    await assert.rejects(remove({...client,revision:0}),/更新/);
    const order=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_header:s.header,p_items:s.items,p_submit:false});
    assert.equal((await rpc('admin','orders_bootstrap')).clients.find(c=>c.id===s.client.id).can_delete,false);
    await assert.rejects(remove(s.client),/注文で使用/);
    const result=await remove(client);
    assert.equal(result.clients.some(c=>c.id===client.id),false);
    assert.equal(result.products.some(p=>p.id===s.black.id),true);
    assert.deepEqual((await db.query('select (select count(*)::int from orders_client_products where client_id=$1) products,(select count(*)::int from orders_client_deliveries where client_id=$1) deliveries',[client.id])).rows[0],{products:0,deliveries:0});
    assert.deepEqual(await rpc('sales','orders_detail',{p_order_id:s.orderId}),order);
    await db.exec(deploymentSql());
    assert.equal((await save({name:'次の取引先'})).clients.find(c=>c.name==='次の取引先').code,'0003');
  }finally{await db.close();}
});

test('client codes increment automatically, survive edits and expand beyond four digits',async()=>{
  const {db,rpc}=await database();
  try{
    await db.exec(clientNotesDeploymentSql());
    const save=(data,client)=>rpc('admin','orders_save_master',{p_kind:'clients',p_id:client?.id??null,
      p_revision:client?.revision??0,p_data:data});
    await assert.rejects(save({name:'失敗',product_ids:[crypto.randomUUID()]}),/取扱商品/);
    const notes='午前中に連絡\n受付は東口';
    let {clients}=await save({name:'新しい取引先',code:'任意設定',notes});
    assert.equal(clients[0].code,'0001');
    ({clients}=await save({name:'改名した取引先',code:'1234'},clients[0]));
    assert.equal(clients[0].code,'0001');
    assert.equal(clients[0].notes,notes);
    ({clients}=await save({name:clients[0].name,notes:''},clients[0]));
    assert.equal(clients[0].notes,'');
    await db.query("update orders_clients set code='9999',active=false where id=$1",[clients[0].id]);
    ({clients}=await save({name:'次の取引先'}));
    assert.deepEqual(clients.map(c=>c.code),['9999','10000']);
  }finally{await db.close();}
});

test('single-case parcels use a limit of one and survive schema reapplication',async()=>{
  const {db,rpc}=await database();
  try{
    const {product}=await seed(rpc);
    const boot=await rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,
      p_data:{...product,packing_method:'single',parcel_case_limit:6}});
    const updated=boot.products.find(row=>row.id===product.id);
    assert.equal(updated.packing_method,'single');
    assert.equal(updated.parcel_case_limit,1);
    await db.exec(packingMethodsDeploymentSql());
    await assert.rejects(db.query('update public.orders_products set parcel_case_limit=2 where id=$1',[product.id]),/orders_products_packing_method_check/);
    const saved=(await rpc('viewer','orders_bootstrap')).products.find(row=>row.id===product.id);
    assert.equal(saved.parcel_case_limit,1);
  }finally{await db.close();}
});
