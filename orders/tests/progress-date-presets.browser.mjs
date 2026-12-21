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
  const today=(await db.query("select ((now() at time zone 'Asia/Tokyo')::date)::text as day")).rows[0].day;
  const tomorrow=new Date(Date.parse(today)+86400000).toISOString().slice(0,10);
  const dateLabel=value=>value.replaceAll('-','/');
  for(const [day,submit] of [[today,true],[tomorrow,true],[today,false]]){
    await rpc('sales','orders_save',{p_order_id:crypto.randomUUID(),p_revision:0,p_submit:submit,
      p_header:{...s.header,requested_ship_date:day},p_items:[{...s.items[0],id:crypto.randomUUID()}]});
  }
  for(const width of [1440,820,390,320]){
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
      const summary=page.locator('#progress-filter-summary');
      const waitRows=count=>page.waitForFunction(n=>document.querySelectorAll('#order-list-rows tr[data-order]').length===n,count);
      await waitRows(3);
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
      assert.deepEqual(await rows.locator('td:nth-child(3)').allTextContents(),[dateLabel(today)]);
      assert.deepEqual(await summary.locator('span').allTextContents(),['状態　事務確認待ち',`出荷日　今日出荷分（${dateLabel(today)}）`]);
      await tomorrowButton.click();await waitRows(2);
      assert.deepEqual(await rows.locator('td:nth-child(3)').allTextContents(),[dateLabel(today),dateLabel(tomorrow)]);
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
      assert.deepEqual(await rows.locator('td:nth-child(3)').allTextContents(),[dateLabel(tomorrow)]);
      await page.getByRole('button',{name:'出荷日を絞り込む',exact:true}).click();
      await menu.getByRole('checkbox',{name:'すべて',exact:true}).uncheck();
      await menu.getByRole('checkbox',{name:dateLabel(today),exact:true}).check();
      await waitRows(0);
      await menu.getByRole('searchbox').press('Escape');
      await tomorrowButton.click();await waitRows(1);
      assert.deepEqual(await rows.locator('td:nth-child(3)').allTextContents(),[dateLabel(today)]);
      await page.getByRole('button',{name:'絞り込み解除',exact:true}).click();await waitRows(3);
      assert.equal(await summary.innerText(),'絞り込みなし');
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
      assert.equal(await total().innerText(),'3');
      await shippingNav.getByRole('button',{name:'当日分',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.daily-status-counts tbody td:last-child')?.textContent==='2');
      assert.match(await page.locator('#shipping-period-label').innerText(),new RegExp(dateLabel(today)));
      await shippingNav.getByRole('button',{name:'明日分',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.daily-status-counts tbody td:last-child')?.textContent==='1');
      assert.match(await page.locator('#shipping-period-label').innerText(),new RegExp(dateLabel(tomorrow)));
      assert.equal(await shippingNav.getByRole('button',{name:'明日分',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('#shipping-nav').evaluate(nav=>Math.abs(nav.getBoundingClientRect().bottom-document.querySelector('.main-nav').getBoundingClientRect().top)<1),true);
      await shippingNav.getByRole('button',{name:'全部',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.daily-status-counts tbody td:last-child')?.textContent==='3');
      await page.getByRole('button',{name:'進捗一覧',exact:true}).click();
      assert.equal(await shippingNav.isVisible(),false);
      console.log(`PASS progress date filters at ${width}px`);
    }finally{await context.close();}
  }
}finally{await browser.close();await db.close();}
