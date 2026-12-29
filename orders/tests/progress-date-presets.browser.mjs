import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {database,seed} from './database.mjs';

const root=path.resolve('..');
const {db,rpc}=await database();
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const s=await seed(rpc);
  const imagePage=await browser.newPage();
  const jpeg=await imagePage.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=20;
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  await imagePage.close();
  const product=(await rpc('admin','orders_bootstrap')).products.find(product=>product.id===s.product.id);
  await rpc('admin','orders_save_master',{p_kind:'products',p_id:product.id,p_revision:product.revision,p_data:{...product,photo_data:jpeg}});
  const today=(await db.query("select ((now() at time zone 'Asia/Tokyo')::date)::text as day")).rows[0].day;
  const tomorrow=new Date(Date.parse(today)+86400000).toISOString().slice(0,10);
  const dateLabel=value=>value.replaceAll('-','/');
  for(const [day,submit] of [[today,true],[tomorrow,true],[today,false]]){
    await rpc('sales','orders_save',{p_order_id:crypto.randomUUID(),p_revision:0,p_submit:submit,
      p_header:{...s.header,requested_ship_date:day},p_items:[{...s.items[0],id:crypto.randomUUID()}]});
  }
  const yesterday=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
  const item={...s.items[0],id:crypto.randomUUID()};
  let overdue=await rpc('sales','orders_save',{p_order_id:crypto.randomUUID(),p_revision:0,p_submit:true,
    p_header:{...s.header,requested_ship_date:yesterday},p_items:[item]});
  overdue=await rpc('office','orders_approve',{p_order_id:overdue.header.id,p_revision:overdue.header.revision});
  await rpc('sales','orders_save_progress',{p_order_id:overdue.header.id,p_revision:overdue.header.revision,
    p_changes:[{item_id:item.id,status:'working',prepared_cases:4,prepared_loose:0}]});
  let completed=await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:true,
    p_header:{...s.header,requested_ship_date:today},p_items:s.items});
  const shipmentOrder=()=>({p_order_id:s.orderId,p_revision:completed.header.revision});
  completed=await rpc('office','orders_approve',shipmentOrder());
  completed=await rpc('sales','orders_save_progress',{...shipmentOrder(),p_changes:[{item_id:s.itemId,status:'working',prepared_cases:10,prepared_loose:0}]});
  await rpc('sales','orders_ship',{...shipmentOrder(),p_shipment_id:crypto.randomUUID(),p_data:{shipped_on:today,carrier_id:s.carrier.id,tracking_no:'TEST-001',items:[{item_id:s.itemId,quantity:10}]}});
  for(const width of [1440,1200,820,390,320]){
    const context=await browser.newContext({viewport:{width,height:900},timezoneId:'Asia/Tokyo',serviceWorkers:'block'});
    try {
      await context.addInitScript(()=>localStorage.setItem('business.session.v1','mock-session'));
      await context.route('**/*',route=>route.abort());
      await context.route('https://orders.test/**',route=>{
        const pathname=new URL(route.request().url()).pathname;
        if(pathname==='/shared/business-config.js')return route.fulfill({contentType:'application/javascript',body:"window.BusinessConfig={url:'https://db.test',key:'test'}"});
        const file=path.join(root,pathname.endsWith('/')?pathname+'index.html':pathname);
        const contentType={'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'text/plain';
        return fs.existsSync(file)?route.fulfill({path:file,contentType}):route.fulfill({status:404});
      });
      await context.route('https://db.test/rest/v1/rpc/**',async route=>{
        const name=new URL(route.request().url()).pathname.split('/').at(-1);
        try{
          const body=name==='business_session'?{ok:true,workerId:'sales',workerName:'営業担当',permissions:{black_garlic_shipping:'operator'}}:await rpc('sales',name,route.request().postDataJSON());
          return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
        }catch(error){return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:error.message})});}
      });
      const page=await context.newPage();
      await page.clock.install({time:new Date(today+'T12:00:00+09:00')});
      await page.goto('https://orders.test/orders/');
      const rows=page.locator('#order-list-rows tr[data-order]');
      const dates=rows.locator('[data-progress-column="requested_ship_date"]');
      const summary=page.locator('#progress-filter-summary');
      const waitRows=count=>page.waitForFunction(n=>document.querySelectorAll('#order-list-rows tr[data-order]').length===n,count);
      await waitRows(5);
      const desktop=width>=1200;
      const layout=async expected=>assert.equal(await page.evaluate(()=>{
        const sidebar=document.querySelector('.order-sidebar'),nav=document.querySelector('.main-nav');
        const view=document.querySelector('#view'),table=document.querySelector('#progress-column-table').parentElement;
        const tools=document.querySelector('#order-sidebar-tools');
        if(getComputedStyle(nav).position==='fixed'){
          return !tools.children.length&&view.contains(document.querySelector('.progress-flow'))?'bottom':'invalid';
        }
        const buttons=[...nav.querySelectorAll('button')].map(button=>button.getBoundingClientRect());
        return buttons.every((box,index)=>index===0||box.top>=buttons[index-1].bottom)
          &&sidebar.getBoundingClientRect().right<=table.getBoundingClientRect().left
          &&sidebar.contains(document.querySelector('#progress-tabs'))
          &&sidebar.contains(document.querySelector('.progress-quick-filters'))
          &&sidebar.contains(document.querySelector('.progress-layout-switch'))
          &&sidebar.contains(document.querySelector('#progress-card-filters'))
          &&table.getBoundingClientRect().top-view.getBoundingClientRect().top<100
          ?'left':'invalid';
      }),expected);
      await layout(desktop?'left':'bottom');
      assert.deepEqual(await page.locator('#progress-column-table thead th span').allTextContents(),['状態','出荷日','納品先','商品名・画像','準備残数','出荷可能数','出荷済数','合計注文数']);
      const overdueRow=rows.filter({has:page.locator('.progress-overdue-date')});
      assert.equal(await overdueRow.locator('.progress-overdue-date').innerText(),dateLabel(yesterday));
      assert.equal(await overdueRow.locator('.progress-overdue-date').evaluate(el=>getComputedStyle(el).color),'rgb(173, 40, 41)');
      assert.equal(await overdueRow.locator('.progress-preparation-remaining').first().evaluate(el=>getComputedStyle(el).color),'rgb(173, 40, 41)');
      assert.equal(await overdueRow.locator('.progress-ready-to-ship').first().evaluate(el=>getComputedStyle(el).color),'rgb(23, 107, 59)');
      assert.match(await overdueRow.locator('.progress-preparation-remaining.progress-quantity-breakdown').innerText(),/6 ケース/);
      assert.match(await overdueRow.locator('.progress-ready-to-ship.progress-quantity-breakdown').innerText(),/4 ケース/);
      const todayButton=page.getByRole('button',{name:'今日出荷分',exact:true});
      const tomorrowButton=page.getByRole('button',{name:'明日出荷分',exact:true});
      const menu=page.locator('#progress-column-menu');
      await page.getByRole('button',{name:'状態を絞り込む',exact:true}).click();
      await menu.getByRole('checkbox',{name:'すべて',exact:true}).uncheck();
      await menu.getByRole('checkbox',{name:'事務確認待ち',exact:true}).check();
      await waitRows(2);
      await menu.getByRole('searchbox').press('Escape');
      await todayButton.click();await waitRows(1);
      assert.equal(await todayButton.getAttribute('aria-pressed'),'true');
      assert.deepEqual(await dates.allTextContents(),[dateLabel(today)]);
      assert.deepEqual(await summary.locator('span').allTextContents(),['状態　事務確認待ち',`出荷日　今日出荷分（${dateLabel(today)}）`]);
      await tomorrowButton.click();await waitRows(2);
      assert.deepEqual(await dates.allTextContents(),[dateLabel(today),dateLabel(tomorrow)]);
      assert.equal(await todayButton.getAttribute('aria-pressed'),'true');
      assert.equal(await tomorrowButton.getAttribute('aria-pressed'),'true');
      assert.deepEqual(await summary.locator('span').allTextContents(),['状態　事務確認待ち',`出荷日　今日出荷分（${dateLabel(today)}）`,`出荷日　明日出荷分（${dateLabel(tomorrow)}）`]);
      await page.reload();await waitRows(2);
      assert.equal(await todayButton.getAttribute('aria-pressed'),'true');
      assert.equal(await tomorrowButton.getAttribute('aria-pressed'),'true');
      assert.match(await summary.innerText(),/事務確認待ち/);
      await todayButton.click();await waitRows(1);
      assert.equal(await todayButton.getAttribute('aria-pressed'),'false');
      assert.equal(await tomorrowButton.getAttribute('aria-pressed'),'true');
      assert.deepEqual(await dates.allTextContents(),[dateLabel(tomorrow)]);
      await page.getByRole('button',{name:'出荷日を絞り込む',exact:true}).click();
      await menu.getByRole('checkbox',{name:'すべて',exact:true}).uncheck();
      await menu.getByRole('checkbox',{name:dateLabel(today),exact:true}).check();
      await waitRows(0);
      await menu.getByRole('searchbox').press('Escape');
      await tomorrowButton.click();await waitRows(1);
      assert.deepEqual(await dates.allTextContents(),[dateLabel(today)]);
      const clear=page.getByRole('button',{name:'絞り込み解除',exact:true});
      await clear.click();await waitRows(5);
      assert.equal(await summary.innerText(),'絞り込みなし');
      const work=page.getByRole('group',{name:'作業状況の絞り込み'});
      await work.getByRole('button',{name:'出荷可能',exact:true}).click();await waitRows(1);
      assert.deepEqual(await dates.allTextContents(),[dateLabel(yesterday)]);
      await work.getByRole('button',{name:'出荷済み',exact:true}).click();await waitRows(2);
      const cards=page.locator('.progress-card');
      const waitCards=count=>page.waitForFunction(n=>document.querySelectorAll('.progress-card').length===n,count);
      const cardMode=page.getByRole('button',{name:'カード形式',exact:true});
      await cardMode.click();await waitCards(2);
      assert.equal(await page.locator('#progress-column-table').isVisible(),false);
      const todayDate=cards.locator('.progress-card-today');
      assert.equal(await todayDate.innerText(),dateLabel(today));
      assert.equal(await todayDate.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 223, 118)');
      const overdueCard=cards.filter({has:page.locator('.progress-overdue-date')});
      assert.match(await overdueCard.innerText(),/乾燥にんにく/);
      assert.match(await overdueCard.innerText(),/テスト納品先/);
      assert.equal(await overdueCard.locator('.progress-overdue-date').innerText(),dateLabel(yesterday));
      assert.equal(await overdueCard.locator('.progress-card-header').evaluate(header=>{
        const status=header.querySelector('.progress-status-badges').getBoundingClientRect();
        const shipDate=header.querySelector('.progress-card-date').getBoundingClientRect();
        return status.right<=shipDate.left&&Math.abs(status.top-shipDate.top)<1&&shipDate.right<=header.getBoundingClientRect().right;
      }),true);
      assert.match(await overdueCard.locator('.progress-preparation-remaining.progress-quantity-breakdown').innerText(),/6 ケース/);
      assert.match(await overdueCard.locator('.progress-ready-to-ship.progress-quantity-breakdown').innerText(),/4 ケース/);
      const cardQuantities=overdueCard.locator('.progress-card-quantities dd');
      assert.equal(await cardQuantities.count(),2);
      assert.ok(await cardQuantities.evaluateAll(quantities=>quantities.every(quantity=>{
        const right=quantity.getBoundingClientRect().right;
        return [...quantity.children].every(value=>{
          const text=document.createRange();
          text.selectNodeContents(value);
          return Math.abs(text.getBoundingClientRect().right-right)<1;
        });
      })),`Card quantities and their breakdowns align right at ${width}px`);
      await overdueCard.locator('.product-thumbnail img').waitFor();
      assert.equal(await overdueCard.locator('.product-thumbnail img').evaluate(img=>img.naturalWidth),20);
      assert.equal(await overdueCard.locator('.product-thumbnail').evaluate(el=>el.offsetWidth),108);
      if(width>=390)assert.ok((await overdueCard.boundingBox()).width>=360);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.reload();await waitCards(2);
      assert.equal(await cardMode.getAttribute('aria-pressed'),'true');
      assert.match(await summary.innerText(),/出荷可能 または 出荷済み/);
      await todayButton.click();await waitCards(1);
      assert.equal(await cards.first().getAttribute('data-order'),s.orderId);
      const cardFilters=page.getByRole('group',{name:'項目別の絞り込み'});
      await cardFilters.getByRole('button',{name:'出荷日を絞り込む',exact:true}).click();
      await menu.getByRole('checkbox',{name:'すべて',exact:true}).uncheck();
      await menu.getByRole('checkbox',{name:dateLabel(today),exact:true}).check();
      await waitCards(1);
      await menu.getByRole('searchbox').press('Escape');
      await page.getByRole('button',{name:'表形式',exact:true}).click();await waitRows(1);
      assert.equal(await rows.first().getAttribute('data-order'),s.orderId);
      assert.match(await summary.innerText(),new RegExp(dateLabel(today)));
      if(desktop){
        await page.setViewportSize({width:820,height:900});
        await page.waitForFunction(()=>document.querySelector('#view').contains(document.querySelector('#progress-tabs')));
        await layout('bottom');
        await page.setViewportSize({width,height:900});
        await page.waitForFunction(()=>document.querySelector('.order-sidebar').contains(document.querySelector('#progress-tabs')));
        await layout('left');
        assert.equal(await rows.first().getAttribute('data-order'),s.orderId);
      }
      await clear.click();await waitRows(5);
      await todayButton.click();await waitRows(3);
      await work.getByRole('button',{name:'準備残あり',exact:true}).click();await waitRows(0);
      await todayButton.click();await waitRows(1);
      assert.deepEqual(await dates.allTextContents(),[dateLabel(yesterday)]);
      await clear.click();await waitRows(5);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.evaluate(()=>localStorage.setItem('orders.progress.preferences.v1.sales',JSON.stringify({tab:'',columns:{},shipDatePreset:'tomorrow'})));
      await page.reload();await waitRows(1);
      assert.equal(await tomorrowButton.getAttribute('aria-pressed'),'true');
      assert.equal(await todayButton.getAttribute('aria-pressed'),'false');
      await page.getByRole('button',{name:'出荷集計',exact:true}).click();
      const shippingNav=page.locator('#shipping-nav');
      const report=page.getByRole('region',{name:'ステータス別の出荷集計'});
      const total=()=>report.locator('tbody td').last();
      await report.waitFor();
      assert.equal(await shippingNav.getByRole('button',{name:'全部',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await total().innerText(),'5');
      await shippingNav.getByRole('button',{name:'当日分',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.daily-status-counts tbody td:last-child')?.textContent==='3');
      assert.match(await page.locator('#shipping-period-label').innerText(),new RegExp(dateLabel(today)));
      await shippingNav.getByRole('button',{name:'明日分',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.daily-status-counts tbody td:last-child')?.textContent==='1');
      assert.match(await page.locator('#shipping-period-label').innerText(),new RegExp(dateLabel(tomorrow)));
      assert.equal(await shippingNav.getByRole('button',{name:'明日分',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await shippingNav.evaluate((nav,desktop)=>{
        const main=document.querySelector('.main-nav').getBoundingClientRect();
        const box=nav.getBoundingClientRect();
        return desktop?box.top>=main.bottom&&box.left>=main.left:Math.abs(box.bottom-main.top)<1;
      },desktop),true);
      await shippingNav.getByRole('button',{name:'全部',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.daily-status-counts tbody td:last-child')?.textContent==='5');
      await page.getByRole('button',{name:'進捗一覧',exact:true}).click();
      assert.equal(await shippingNav.isVisible(),false);
      if(width===320){
        const updatedProduct=(await rpc('admin','orders_bootstrap')).products.find(p=>p.id===s.product.id);
        await rpc('admin','orders_save_master',{p_kind:'products',p_id:s.product.id,p_revision:updatedProduct.revision,
          p_data:{...updatedProduct,short_name:'乾燥１kg'}});
        await rpc('admin','orders_save_master',{p_kind:'clients',p_id:s.client.id,p_revision:s.client.revision,
          p_data:{...s.client,deliveries:[{...s.delivery,short_name:'試験倉庫'}]}});
        await page.reload();await waitRows(1);
        await rows.getByText('乾燥１kg',{exact:true}).waitFor();
        await cardMode.click();await waitCards(1);
        await cards.getByText('乾燥１kg',{exact:true}).waitFor();
        await cards.getByRole('button',{name:s.client.name+' / 試験倉庫の注文を開く',exact:true}).click();
        const detail=page.getByRole('dialog',{name:'注文詳細',exact:true});
        await detail.getByText('乾燥１kg',{exact:true}).waitFor();
        await detail.getByText('試験倉庫',{exact:true}).waitFor();
      }
      console.log(`PASS progress date filters at ${width}px`);
    }finally{await context.close();}
  }
}finally{await browser.close();await db.close();}
