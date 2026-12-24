import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {database,seed} from './database.mjs';

const root=path.resolve('..');
const {db,rpc}=await database();
const browser=await chromium.launch({channel:'chrome',headless:true});
const screenshot=process.argv[2];
try {
  const s=await seed(rpc);
  const today=(await db.query("select ((now() at time zone 'Asia/Tokyo')::date)::text as day")).rows[0].day;
  await rpc('sales','orders_save',{p_order_id:s.orderId,p_revision:0,p_submit:true,p_header:{...s.header,requested_ship_date:today},p_items:s.items});
  for(const width of [1440,390]) {
    const context=await browser.newContext({viewport:{width,height:width===1440?900:844},timezoneId:'Asia/Tokyo',serviceWorkers:'block'});
    let migrationRequired=true,invitationReady=false;
    const requests=[];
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
        requests.push(name);
        try {
          const body=name==='business_session'?{ok:true,workerId:'sales',workerName:'確認用ユーザー',permissions:{black_garlic_shipping:'operator'},loginMigrationRequired:migrationRequired,loginInvitationReady:invitationReady}:await rpc('sales',name,route.request().postDataJSON());
          return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
        } catch(error){return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:error.message})});}
      });
      const page=await context.newPage();
      await page.goto('https://orders.test/orders/');
      const notice=page.getByRole('dialog',{name:'新しいログインへの切り替え案内'});
      await notice.waitFor();
      await page.locator('#order-list-rows tr[data-order]').waitFor({state:'visible'});
      assert.match(await notice.innerText(),/グループLINEではなく久保宛てまたはSMS/);
      assert.equal(await notice.getByRole('link',{name:'初回登録の案内を見る'}).getAttribute('href'),'https://eight-corp.github.io/garlic-liff-scanner/menu.html?guide=login');
      assert.equal(await notice.evaluate(el=>{const box=el.getBoundingClientRect();return box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight;}),true);
      if(width===1440&&screenshot)await page.screenshot({path:screenshot});
      await notice.getByRole('button',{name:'後で行う'}).click();
      await page.reload();
      await page.locator('#order-list-rows tr[data-order]').waitFor();
      assert.equal(await notice.count(),0,'同じ日に繰り返し案内しない');
      await page.evaluate(()=>localStorage.removeItem('business.migrationReminder.v1.sales'));
      invitationReady=true;
      await page.reload();
      await notice.waitFor();assert.match(await notice.innerText(),/招待メールのURL/);
      await notice.getByRole('button',{name:'後で行う'}).click();
      await page.evaluate(()=>localStorage.removeItem('business.migrationReminder.v1.sales'));
      migrationRequired=false;
      await page.reload();await page.locator('#order-list-rows tr[data-order]').waitFor();
      assert.equal(await notice.count(),0,'移行済みユーザーには表示しない');
      assert.equal(requests.includes('business_mfa_status'),false,'追加の認証通信を行わない');
      console.log(`PASS migration reminder at ${width}px`);
    }finally{await context.close();}
  }
}finally{await browser.close();await db.close();}
