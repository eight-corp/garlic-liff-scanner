import {summarizeDailyShipping} from './daily-shipping.js?v=20261210-kg-and-pieces';
import {departments,statuses,workStatuses,eventNames,esc,number,remaining,remainingLoose,orderNumber,today,date,time,orderAmounts,matchesOrderChoice,packedQuantity,formatPackedQuantity,productNameKey,productTextKey} from './model.js?v=shipment-record-correction';

const auth=window.BusinessAuth;
auth.init(window.BusinessConfig.url,window.BusinessConfig.key);
const $=id=>document.getElementById(id);
const icon=name=>`<svg aria-hidden="true"><use href="./icons.svg?v=20261124-column-filters#${name}"></use></svg>`;
const badge=status=>`<span class="badge ${esc(status)}">${esc(statuses[status]||workStatuses[status]||status)}</span>`;
const progressBadges=states=>`<span class="progress-status-badges">${states.map(badge).join('')}</span>`;
const button=(action,text,svg='edit',kind='secondary',extra='')=>`<button type="button" class="${kind}" data-action="${action}" ${extra}>${icon(svg)}${esc(text)}</button>`;
const options=(values,value,empty='選択してください')=>`<option value="">${esc(empty)}</option>`+values.map(v=>`<option value="${esc(v.id)}" ${v.id===value?'selected':''}>${esc(v.label??v.name)}</option>`).join('');
const shortName=record=>record?.short_name||record?.name||'';
const lineProductName=line=>line.product_short_name||line.product_name||'';
const orderDeliveryName=order=>order.delivery_short_name||order.delivery_name||'';
const categoryOptions=()=>state.boot?.categories??Object.entries(departments).map(([id,name])=>({id,name}));
const categoryName=id=>categoryOptions().find(category=>category.id===id)?.name;
const productNameCollator=new Intl.Collator('ja',{numeric:true,sensitivity:'base'});
const compareProductNames=(left,right)=>productNameCollator.compare(left.name,right.name)
  ||productNameCollator.compare(left.case_format??'',right.case_format??'');
const tableRegion=(label,extraClass='')=>`<div class="table-wrap${extraClass?' '+extraClass:''}" tabindex="0" role="region" aria-label="${esc(label)}">`;
const field=(label,name,value='',type='text',extra='')=>`<label>${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const entryMasterLabels={clients:'取引先',deliveries:'納品先',products:'商品'};
let openDraftPicker=null;
let entryPicker=null;
let clientProductReturn=null;
const maxAttachments=5;
let previewUrl='';
let photoEdit=null;
let productImport=null;
const importPhotoUrls=new Map();
const statusColumn=['progress','状態',statuses];
const shipmentProgressColumn=['shipment_progress','出荷済明細'];
const searchColumns=[
  ['client_name','取引先'],['delivery_name','納品先'],['requested_ship_date','出荷日'],statusColumn,
  shipmentProgressColumn,['creator_name','登録担当者'],['updated_at','更新日時']
];
const {cancelled:cancelledLabel,...progressStatuses}=statuses;
const progressColumns=[['progress','状態',progressStatuses],['requested_ship_date','出荷日'],['delivery_display','納品先'],
  ['product_name','商品名・画像'],['unprepared_quantity','準備残数'],['ready_quantity','出荷可能数'],['shipped_quantity','出荷済数'],['packed_quantity','合計注文数']];
const numericListColumns=new Set(['shipment_progress','packed_quantity','unprepared_quantity','ready_quantity','shipped_quantity']);
const productColumns=[['category','カテゴリ'],['name','商品名'],['specification','規格'],['measure_unit','出荷集計の単位'],['pack_size','入数'],
  ['packing','1個口の荷姿'],['code','JANコード'],['notes','備考'],['clients','取扱取引先'],['conversion','集計数量'],['active','有効']];
const clientColumns=[['code','コード'],['name','取引先名'],['deliveries','納品先名'],['products','取扱商品'],['notes','備考'],['active','有効']];
const masterFilterColumns={products:productColumns,clients:clientColumns};
let columnMenu=null,columnRefresh=0;
const syncInterval=60_000;
const dayMillis=86_400_000;
const tokyoOffsetMillis=32_400_000;
const tokyoDay=()=>Math.floor((Date.now()+tokyoOffsetMillis)/dayMillis);
const headerClockSyncInterval=60*60*1000;
const headerClockFormat=new Intl.DateTimeFormat('ja-JP',{
  timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
});
let headerClockAnchor,headerClockTimer;
function synchronizedTime(){
  return headerClockAnchor
    ?headerClockAnchor.epoch+performance.now()-headerClockAnchor.measuredAt
    :Date.now();
}
const todayInTokyo=(offset=0)=>new Date(synchronizedTime()+tokyoOffsetMillis+offset*dayMillis).toISOString().slice(0,10);
const shipmentDatePresets={today:'今日出荷分',tomorrow:'明日出荷分'};
const workPresets={unprepared:'準備残あり',ready:'出荷可能',shipped:'出荷済み'};
const progressPresets={'ship-date-preset':shipmentDatePresets,'work-preset':workPresets};
const presetFields={'ship-date-preset':'shipDatePresets','work-preset':'workPresets'};
const presetDate=preset=>date(todayInTokyo(preset==='tomorrow'?1:0));
function updateHeaderClock(){
  const now=new Date(synchronizedTime());
  const clock=$('header-clock');
  clock.dateTime=now.toISOString();
  clock.textContent=headerClockFormat.format(now);
  clearTimeout(headerClockTimer);
  headerClockTimer=setTimeout(updateHeaderClock,1000-(now.getTime()%1000)+5);
}
function syncHeaderClock(serverTime,startedAt){
  const measuredAt=(startedAt+performance.now())/2;
  if(headerClockAnchor&&measuredAt-headerClockAnchor.measuredAt<headerClockSyncInterval)return;
  const epoch=Date.parse(serverTime);
  if(!Number.isFinite(epoch))return;
  headerClockAnchor={epoch,measuredAt};
  $('header-clock').title='日本時間（サーバー同期）';
  updateHeaderClock();
}

const state={progressTab:'',shippingPeriod:'all',progressDay:null,lastVersionCheck:null,session:null,boot:null,view:'progress',settingsView:'master',master:'products',masterQuery:'',list:{rows:[],total:0},version:0,load:0,detail:null,draft:null,entryDraft:null,entryDirty:false,entrySaving:false,progressCategoryDirty:false,progressCategorySaving:false,dirty:false,actionDirty:false,progressDrafts:new Map(),detailNotice:'',syncing:false,filters:{
  progress:{columns:{},shipDatePresets:[],workPresets:[],offset:0},
  products:{columns:{}},
  clients:{columns:{}},
  search:{q:'',department:'',status:'',start:'',end:'',mine:false,open:false,offset:0}
}};
function notice(text,error=false,warning=false){$('notice').hidden=!text;$('notice').className=error?'error':warning?'warning':'';$('notice').innerHTML=`<span>${esc(text)}</span><button type="button" class="icon-button" data-action="dismiss-notice" title="閉じる" aria-label="通知を閉じる">${icon('close')}</button>`;}
function showError(id,error){const box=$(id);box.hidden=false;box.textContent=error.message||String(error);box.scrollIntoView({block:'nearest'});}
async function rpc(name,args={}){
  const startedAt=performance.now();
  const data=await auth.rpc(name,{p_worker_id:state.session.workerId,...args});
  if(name==='orders_bootstrap'||name==='orders_version')syncHeaderClock(data?.server_time,startedAt);
  return data;
}
async function busy(root,fn,errorId){const controls=[...root.querySelectorAll('button,input,select,textarea')].map(el=>[el,el.disabled]);controls.forEach(([el])=>el.disabled=true);root.setAttribute('aria-busy','true');if(errorId)$(errorId).hidden=true;try{return await fn();}catch(error){if(errorId)showError(errorId,error);else notice(error.message,true);return null;}finally{controls.forEach(([el,disabled])=>{if(el.isConnected)el.disabled=disabled;});root.removeAttribute('aria-busy');}}
function capabilities(){return state.boot||{};}
let stockMaterials=[];
let stockRequest=0;
async function refreshMaterialStock(){
  const request=++stockRequest;
  try{
    const rows=await rpc('business_material_stock');
    if(request!==stockRequest||!Array.isArray(rows))return;
    stockMaterials=rows;
    window.renderMaterialReorder($('material-reorder'),rows);
  }catch{}
}
function syncLabel(offline=false){$('sync').classList.toggle('offline',offline);$('sync').textContent=offline?'接続できません':'同期 '+new Date().toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'});}
async function bootstrap(){state.boot=await rpc('orders_bootstrap');state.version=state.boot.version;document.querySelector('[data-view="input"]').disabled=!state.boot.canOperate;document.querySelector('[data-view="progress-categories"]').hidden=!canEditProgressCategories();refreshPackTotals('entry-form',state.entryDraft);refreshPackTotals('draft-form',state.draft);}
function canEditProgressCategories(){return capabilities().canMaster&&Array.isArray(state.boot.progress_tabs);}
const columnText=(value,text)=>String(value).normalize('NFKC').toLowerCase().includes(text.normalize('NFKC').trim().toLowerCase());
const selectedColumnValue=(filter,value)=>filter.include?filter.include.includes(value):!filter.exclude?.includes(value);
const progressPreferencesKey=()=>`orders.progress.preferences.v1.${state.session.workerId}`;
let progressLayout='table';
function saveProgressPreferences(){
  try{
    const {columns,shipDatePresets,workPresets}=state.filters.progress;
    localStorage.setItem(progressPreferencesKey(),JSON.stringify({tab:state.progressTab,columns,shipDatePresets,workPresets,progressLayout}));
  }catch{}
}
function restoreProgressPreferences(){
  try{
    const saved=JSON.parse(localStorage.getItem(progressPreferencesKey())||'null');
    if(!saved)return;
    progressLayout=saved.progressLayout==='cards'?'cards':'table';
    const columns={};
    for(const [key] of progressColumns){
      const stored=saved.columns?.[key];
      if(!stored||typeof stored!=='object')continue;
      const filter={};
      if(typeof stored.text==='string'&&stored.text.trim())filter.text=stored.text;
      for(const mode of ['include','exclude']){
        if(Array.isArray(stored[mode])&&stored[mode].every(value=>typeof value==='string')&&(mode==='include'||stored[mode].length))filter[mode]=stored[mode];
      }
      if(Object.keys(filter).length)columns[key]=filter;
    }
    state.progressTab=typeof saved.tab==='string'?saved.tab:'';
    const storedPresets=Array.isArray(saved.shipDatePresets)?saved.shipDatePresets:[saved.shipDatePreset];
    const shipDatePresets=Object.keys(shipmentDatePresets).filter(preset=>storedPresets.includes(preset));
    const savedWork=Array.isArray(saved.workPresets)?saved.workPresets:[];
    state.filters.progress={columns,shipDatePresets,workPresets:Object.keys(workPresets).filter(preset=>savedWork.includes(preset)),offset:0};
  }catch{}
}
function listFilters(){
  const {shipDatePresets,workPresets:selectedWork,...filters}=state.filters[state.view];
  if(state.view==='progress'){
    filters.sort='shipping_priority';
    filters.detail_rows=true;
    filters.hide_cancelled=true;
    filters.progress_only=true;
    if(selectedWork.length)filters.work_presets=selectedWork;
    if(state.progressTab)filters.progress_tab=state.progressTab;
    filters.columns=Object.fromEntries(progressColumns.flatMap(([key,,choices])=>{
      const filter=filters.columns[key];
      if(!filter)return [];
      if(choices&&filter.text)return [[key,{include:Object.entries(choices).filter(([id,label])=>selectedColumnValue(filter,id)&&columnText(label,filter.text)).map(([id])=>id)}]];
      return [[key,filter]];
    }));
    if(shipDatePresets.length){
      const selectedDates=shipDatePresets.map(presetDate);
      const dateFilter=filters.columns.requested_ship_date||{};
      filters.columns.requested_ship_date={...dateFilter,include:dateFilter.include?dateFilter.include.filter(value=>selectedDates.includes(value)):selectedDates};
    }
  }
  return filters;
}
function filterForm(){const f=state.filters.search;return `<form id="filter-form" class="filters">
  <label class="wide">検索<input name="q" type="search" value="${esc(f.q)}" placeholder="注文番号・取引先・納品先・商品" maxlength="120"></label>
  <label>カテゴリ<select aria-label="カテゴリ" name="department">${options(categoryOptions(),f.department,'全カテゴリ')}</select></label>
  <label>状態<select aria-label="状態" name="status">${options(Object.entries(statuses).map(([id,name])=>({id,name})),f.status,'すべて')}</select></label>
  ${field('注文日から','start',f.start,'date')}${field('注文日まで','end',f.end,'date')}
  <label class="check"><input type="checkbox" name="open" ${f.open?'checked':''}>未完了のみ</label>
  <div class="row filter-actions"><button class="primary" type="submit">${icon('search')}検索</button><button type="button" class="icon-button" data-action="clear-filters" title="絞り込みをクリア" aria-label="絞り込みをクリア">${icon('reset')}</button></div>
  </form>`;}
function progressQuantityDisplay(total,cases,loose,highlight=''){
  if(total==null)return '—';
  const amount=total==='未設定'?'個数未設定':esc(total)+' 個';
  const emphasis=highlight&&(Number(cases)>0||Number(loose)>0)?' '+highlight:'';
  return `<strong class="progress-quantity-total${emphasis}">${amount}</strong>
    ${cases==null?'':`<small class="progress-quantity-breakdown${emphasis}">${number(cases)} ケース / バラ ${number(loose)} 個</small>`}`;
}
function progressDeliveryLabel(order){
  const {client_name:client,delivery_name:delivery}=order;
  const name=orderDeliveryName(order);
  return client&&delivery&&client!==delivery?client+' / '+name:name||client||'';
}
function orderLink(order,label){
  return `<button type="button" class="order-link" data-action="open-order" data-id="${esc(order.id)}" aria-label="${esc(label)}の注文を開く">${esc(label)}</button>`;
}
function progressShipDate(order,currentDate){
  const shipDate=date(order.requested_ship_date);
  const status=order.line_progress??order.progress;
  if(order.requested_ship_date&&order.requested_ship_date<currentDate&&status!=='shipped'&&status!=='cancelled')
    return `<strong class="progress-overdue-date">${shipDate}</strong>`;
  return order.requested_ship_date===currentDate?`<strong>${shipDate}</strong>`:shipDate;
}
function progressCards(){
  const products=new Map(state.boot.products.map(product=>[product.id,product]));
  const currentDate=todayInTokyo();
  return state.list.rows.map(order=>`<article class="progress-card" data-order="${esc(order.id)}">
    <div class="progress-card-header">
      ${progressBadges(order.line_statuses??[order.line_progress??order.progress])}
      <dl class="progress-card-date"><dt>出荷日</dt><dd${order.requested_ship_date===currentDate?' class="progress-card-today"':''}>${progressShipDate(order,currentDate)}</dd></dl>
    </div>
    <div class="progress-card-product">${lineProductWithPhotos(products.get(order.product_id),esc(lineProductName(order)||'—'))}</div>
    <dl class="progress-card-delivery">
      <div><dt>納品先</dt><dd>${orderLink(order,progressDeliveryLabel(order)||'—')}</dd></div>
    </dl>
    <dl class="progress-card-quantities">
      <div><dt>準備残数</dt><dd>${progressQuantityDisplay(order.unprepared_quantity,order.unprepared_cases,order.unprepared_loose,'progress-preparation-remaining')}</dd></div>
      <div><dt>出荷可能数</dt><dd>${progressQuantityDisplay(order.ready_quantity,order.ready_cases,order.ready_loose,'progress-ready-to-ship')}</dd></div>
    </dl>
  </article>`).join('');
}
function listRows(columns,progress){
  const products=progress?new Map(state.boot.products.map(product=>[product.id,product])):null;
  const currentDate=progress?todayInTokyo():null;
  return state.list.rows.map((o,index,rows)=>{
    const startsOrder=progress&&index>0&&rows[index-1].id!==o.id;
    const lineProgress=o.line_progress??o.progress;
    const cells={
      client_name:orderLink(o,o.client_name),
      delivery_display:orderLink(o,progressDeliveryLabel(o)),
      delivery_name:esc(orderDeliveryName(o)),
      requested_ship_date:progress?progressShipDate(o,currentDate):date(o.requested_ship_date),
      progress:progress?progressBadges(o.line_statuses??[lineProgress]):badge(o.progress),
      product_name:progress?lineProductWithPhotos(products.get(o.product_id),esc(lineProductName(o)||'—')):'',
      packed_quantity:progressQuantityDisplay(o.packed_quantity,o.ordered_cases,o.ordered_loose),
      unprepared_quantity:progressQuantityDisplay(o.unprepared_quantity,o.unprepared_cases,o.unprepared_loose,'progress-preparation-remaining'),
      ready_quantity:progressQuantityDisplay(o.ready_quantity,o.ready_cases,o.ready_loose,'progress-ready-to-ship'),
      shipped_quantity:progressQuantityDisplay(o.shipped_quantity,o.shipped_cases,o.shipped_loose),
      shipment_progress:`${o.shipped_item_count} / ${o.item_count}`,creator_name:esc(o.creator_name),
      updated_at:time(o.updated_at,progress?'Asia/Tokyo':undefined)
    };
    return `<tr data-order="${o.id}"${startsOrder?' class="order-group-start"':''}>${columns.map(([key])=>`<td${progress?` data-progress-column="${key}"`:''}${numericListColumns.has(key)?' class="numeric"':''}>${cells[key]}</td>`).join('')}</tr>`;
  }).join('');
}
function renderProgressTabs(){
  const group=$('progress-tabs');
  const revision=String(state.boot.progress_tabs_revision??'');
  if(group.dataset.revision!==revision){
    const tabs=[{id:'',name:'全体'},...(state.boot.progress_tabs??[])];
    group.innerHTML=tabs.map(({id,name})=>
      `<button type="button" data-action="select-progress-tab" data-id="${esc(id)}">${esc(name)}</button>`).join('');
    group.dataset.revision=revision;
  }
  for(const button of group.querySelectorAll('button')){
    button.setAttribute('aria-pressed',String(button.dataset.id===state.progressTab));
  }
}

function setProgressTab(id){
  state.progressTab=id;
  state.filters.progress.offset=0;
  saveProgressPreferences();
  clearTimeout(columnRefresh);
  $('progress-column-menu').hidePopover();
}

function progressPresetButtons(action,label){
  return `<div class="progress-quick-filters" role="group" aria-label="${label}">${Object.entries(progressPresets[action]).map(([id,text])=>`<button type="button" class="secondary" data-action="${action}" data-preset="${id}" aria-pressed="false">${text}</button>`).join('')}</div>`;
}

const desktopSidebar=matchMedia('screen and (min-width: 1200px) and (hover: hover) and (pointer: fine)');
const sidebarTools=new Map();
function restoreSidebarTools(){
  for(const [element,anchor] of sidebarTools)anchor.replaceWith(element);
  sidebarTools.clear();
}
function placeSidebarTools(){
  const active=document.activeElement;
  restoreSidebarTools();
  if(desktopSidebar.matches){
    const selectors={
      progress:['#progress-tabs','.progress-heading > .row','.progress-filter-area','#progress-card-filters','.progress-flow','.pager'],
      search:['#filter-form','.pager'],
      master:['.page-heading > .row','#master-filter']
    };
    for(const selector of selectors[state.view]??[]){
      const element=$('view').querySelector(selector);
      if(!element||element.matches('.row:empty'))continue;
      const anchor=document.createComment('sidebar control position');
      element.before(anchor);
      sidebarTools.set(element,anchor);
      $('order-sidebar-tools').append(element);
    }
  }
  if($('progress-card-filters'))$('progress-card-filters').hidden=!desktopSidebar.matches&&progressLayout!=='cards';
  if(active?.isConnected&&active!==document.body&&active!==document.activeElement)active.focus({preventScroll:true});
}
desktopSidebar.addEventListener('change',()=>{
  $('progress-column-menu').hidePopover();
  placeSidebarTools();
});

function renderList(){
  const progress=state.view==='progress',columns=progress?progressColumns:searchColumns;
  if(!progress||!$('progress-column-table')){
    restoreSidebarTools();
    unobserveProductPhotos($('view'));
    $('view').innerHTML=`<div class="page-heading${progress?' progress-heading':''}"><div><h2>${progress?'進捗一覧':'過去注文検索'}</h2><div id="order-list-count" class="muted"></div></div>
      ${progress?`<div class="progress-filter-area">${progressPresetButtons('ship-date-preset','出荷日の絞り込み')}${progressPresetButtons('work-preset','作業状況の絞り込み')}<div id="progress-filter-summary" class="progress-filter-summary" aria-label="現在の絞り込み条件"></div></div><div class="row">
      ${button('clear-filters','絞り込み解除','reset')}<div class="progress-layout-switch" role="group" aria-label="進捗一覧の表示形式">
        <button type="button" data-action="progress-layout" data-layout="table" aria-pressed="false">表形式</button>
        <button type="button" data-action="progress-layout" data-layout="cards" aria-pressed="false">カード形式</button>
      </div></div>`:''}</div>
    ${progress?`${progressFlow()}<div id="progress-tabs" class="progress-tabs" role="group" aria-label="進捗一覧のタブ"></div>`:filterForm()}${tableRegion(progress?'進捗一覧の表':'注文検索結果の表')}<table class="list-table" ${progress?'id="progress-column-table"':''}><thead><tr>
      ${columns.map(([key,label])=>progress?columnHeading(key,label):`<th>${label}</th>`).join('')}
    </tr></thead><tbody id="order-list-rows"></tbody></table></div>
    ${progress?`<div id="progress-card-filters" class="progress-card-filters" role="group" aria-label="項目別の絞り込み" hidden>${columns.map(([key,label])=>columnFilterButton(key,label,true)).join('')}</div>
      <div id="progress-cards" class="progress-cards" role="region" aria-label="進捗一覧のカード" hidden></div>`:''}
    <div id="order-list-empty" class="empty" hidden>該当する注文はありません</div>
    <div class="pager"><span id="order-list-page"></span><button class="icon-button" type="button" data-action="previous-page" title="前のページ" aria-label="前のページ">${icon('left')}</button><button class="icon-button" type="button" data-action="next-page" title="次のページ" aria-label="次のページ">${icon('right')}</button></div>`;
    placeSidebarTools();
  }
  const offset=state.filters[state.view].offset,total=state.list.total;
  $('order-list-count').textContent=number(total)+'件';
  const tableRows=$('order-list-rows'),cards=$('progress-cards');
  const showCards=progress&&progressLayout==='cards';
  const rows=showCards?cards:tableRows;
  const visiblePhotos=new Map([...$('view').querySelectorAll('[data-photo-digest]:not([data-photo-digest=""]) img[src]:not([hidden])')]
    .map(img=>[img.closest('[data-photo-digest]').dataset.photoDigest,img.src]));
  unobserveProductPhotos(tableRows);
  unobserveProductPhotos(cards);
  rows.innerHTML=showCards?progressCards():listRows(columns,progress);
  if(progress){
    $('progress-column-table').parentElement.hidden=showCards;
    $('progress-card-filters').hidden=!showCards&&!desktopSidebar.matches;
    cards.hidden=!showCards;
    (showCards?tableRows:cards).replaceChildren();
    $('order-workspace').querySelectorAll('[data-action="progress-layout"]').forEach(control=>{
      control.setAttribute('aria-pressed',String(control.dataset.layout===progressLayout));
    });
    for(const thumbnail of rows.querySelectorAll('[data-photo-digest]')){
      const src=visiblePhotos.get(thumbnail.dataset.photoDigest);
      if(!src)continue;
      const img=thumbnail.querySelector('img');
      img.src=src;
      img.hidden=false;
      thumbnail.querySelector('span').hidden=true;
    }
    observeProductPhotos(rows);
  }
  $('order-list-empty').hidden=state.list.rows.length>0;
  $('order-list-page').textContent=total?`${number(offset+1)}–${number(Math.min(offset+50,total))} / ${number(total)}件`:'0件';
  $('order-workspace').querySelector('[data-action="previous-page"]').disabled=offset===0;
  $('order-workspace').querySelector('[data-action="next-page"]').disabled=offset+50>=total;
  if(progress){renderProgressTabs();updateColumnIndicators();}
}
function columnHeading(key,label){
  return `<th scope="col"><div class="progress-column-heading"><span>${label}</span>${columnFilterButton(key,label)}</div></th>`;
}
function columnFilterButton(key,label,showLabel=false){
  return `<button type="button" class="column-filter-toggle"
    data-action="column-filter" data-column="${key}" aria-expanded="false" aria-controls="progress-column-menu"
    title="${label}を絞り込む" aria-label="${label}を絞り込む">${showLabel?label:''}${icon('filter')}</button>`;
}
function updateProgressFilterSummary(){
  const summary=$('progress-filter-summary');
  if(!summary)return;
  const conditions=[];
  const tab=state.boot.progress_tabs?.find(item=>item.id===state.progressTab);
  if(tab)conditions.push(['表示タブ',tab.name]);
  for(const [key,label,choices] of progressColumns){
    const filter=state.filters.progress.columns[key];
    if(!filter)continue;
    const describe=values=>values.map(value=>choices?.[value]??(value||'空欄')).join('、');
    const parts=[];
    if(filter.text?.trim())parts.push(`「${filter.text.trim()}」を含む`);
    if(filter.include)parts.push(filter.include.length?describe(filter.include):'選択なし');
    if(filter.exclude?.length)parts.push(`${describe(filter.exclude)}を除外`);
    conditions.push([label,parts.join(' ／ ')]);
  }
  const filters=state.filters.progress;
  for(const preset of filters.shipDatePresets)conditions.push(['出荷日',`${shipmentDatePresets[preset]}（${presetDate(preset)}）`]);
  if(filters.workPresets.length)conditions.push(['作業状況',filters.workPresets.map(preset=>workPresets[preset]).join(' または ')]);
  $('order-workspace').querySelectorAll('.progress-quick-filters button').forEach(control=>{
    control.setAttribute('aria-pressed',String(filters[presetFields[control.dataset.action]].includes(control.dataset.preset)));
  });
  const html=conditions.length?conditions.map(([label,value])=>`<span><strong>${esc(label)}</strong>　${esc(value)}</span>`).join(''):'<strong>絞り込みなし</strong>';
  if(summary.innerHTML!==html)summary.innerHTML=html;
}
function updateColumnIndicators(){
  const table=$('view').querySelector('table[data-filter-scope]')||$('progress-column-table');
  if(!table)return;
  const filters=state.filters[table.dataset.filterScope||'progress'].columns;
  const controls=table.id==='progress-column-table'?$('order-workspace'):table;
  controls.querySelectorAll('[data-column]').forEach(el=>{
    el.classList.toggle('filtered',!!filters[el.dataset.column]);
    el.setAttribute('aria-expanded',String(columnMenu?.trigger===el&&$('progress-column-menu').matches(':popover-open')));
  });
  const progress=state.filters.progress;
  $('order-workspace').querySelector('[data-action="clear-filters"],[data-action="clear-master-filters"]').disabled=!Object.keys(filters).length&&!(table.id==='progress-column-table'&&(progress.shipDatePresets.length||progress.workPresets.length));
  if(table.id==='progress-column-table')updateProgressFilterSummary();
}
function placeColumnMenu(){
  if(!columnMenu)return;
  const menu=$('progress-column-menu'),sidebar=columnMenu.trigger.closest('.order-sidebar');
  const container=sidebar||columnMenu.trigger.closest('.table-wrap,.progress-card-filters');
  if(!container||!columnMenu.trigger.isConnected){menu.hidePopover();return;}
  const rect=columnMenu.trigger.getBoundingClientRect(),wrap=container.getBoundingClientRect();
  const viewport=window.visualViewport,x=viewport?.offsetLeft??0,y=viewport?.offsetTop??0,w=viewport?.width??innerWidth,h=viewport?.height??innerHeight;
  const anchorVisible=rect.right>Math.max(x,wrap.left)&&rect.left<Math.min(x+w,wrap.right)
    &&rect.bottom>Math.max(y,wrap.top)&&rect.top<Math.min(y+h,wrap.bottom);
  const editing=menu.contains(document.activeElement);
  if(!anchorVisible&&!editing){menu.hidePopover();return;}
  const gutter=8,gap=4;
  const width=Math.min(250,w-2*gutter),height=h-2*gutter;
  const below=y+h-rect.bottom-gutter-gap,above=rect.top-y-gutter-gap;
  const up=below<210&&above>below;
  const space=up?above:below;
  const maxHeight=Math.min(330,height,Math.max(space,Math.min(170,height)));
  const anchorTop=up?rect.top-gap-maxHeight:rect.bottom+gap;
  const top=Math.max(y+gutter,Math.min(anchorTop,y+h-gutter-maxHeight));
  const anchorLeft=sidebar?wrap.right+gap:rect.left;
  Object.assign(menu.style,{width:width+'px',left:Math.min(Math.max(anchorLeft,x+gutter),x+w-width-gutter)+'px',
    top:top+'px',bottom:'auto',maxHeight:maxHeight+'px'});
}
function refreshColumnChecks(menu){
  const filter=state.filters[menu.scope].columns[menu.key]||{};
  const all=$('progress-column-all');
  if(menu.scope!=='progress'){
    const entries=menu.entries??[];
    const count=entries.filter(([value])=>selectedColumnValue(filter,value)).length;
    all.checked=entries.length>0&&count===entries.length;
    all.indeterminate=count>0&&count<entries.length;
    all.disabled=!entries.length;
  }else{
    all.checked=!filter.include&&!filter.exclude?.length;
    all.indeterminate=!!(filter.include?.length||filter.exclude?.length);
    all.disabled=false;
  }
  $('progress-column-all-label').textContent=menu.scope!=='progress'&&filter.text?.trim()?'一致した候補をすべて選択':'すべて';
  $('progress-column-options').querySelectorAll('input').forEach(el=>el.checked=selectedColumnValue(filter,el.value));
}
async function loadColumnChoices(menu){
  const request=++menu.request,term=state.filters[menu.scope].columns[menu.key]?.text||'',list=$('progress-column-options');
  try{
    let entries;
    if(menu.scope!=='progress')entries=menu.values.filter(value=>columnText(value,term.trim())).map(value=>[value,value]);
    else if(menu.choices)entries=Object.entries(menu.choices).filter(([,label])=>columnText(label,term));
    else{
      const result=await rpc('orders_list',{p_filters:{facet:menu.key,facet_text:term,hide_cancelled:true,detail_rows:true,progress_only:true,progress_tab:state.progressTab}});
      entries=result.values.map(value=>[value,value]);
    }
    if(columnMenu!==menu||request!==menu.request||!$('progress-column-menu').matches(':popover-open'))return;
    menu.loadedTerm=term;
    menu.entries=menu.scope!=='progress'?entries:entries.slice(0,120);
    list.innerHTML=menu.entries.map(([value,label])=>`<label class="check"><input type="checkbox" data-column-value value="${esc(value)}"><span>${esc(label||'（空白）')}</span></label>`).join('')
      +(entries.length===0?'<p class="muted">一致する候補がありません</p>':entries.length>menu.entries.length?'<p class="muted">先頭120件</p>':'');
    refreshColumnChecks(menu);
  }catch(error){if(columnMenu===menu&&request===menu.request&&$('progress-column-menu').matches(':popover-open'))list.textContent=error.message;}
}
function openColumnMenu(trigger){
  const popover=$('progress-column-menu');
  if(columnMenu?.trigger===trigger&&popover.matches(':popover-open')){popover.hidePopover();return;}
  const table=trigger.closest('table'),scope=table?.dataset.filterScope||'progress';
  const columns=masterFilterColumns[scope]||progressColumns;
  const [key,label,choices]=columns.find(([key])=>key===trigger.dataset.column);
  const menu=columnMenu={key,label,choices,scope,trigger,request:0};
  if(scope!=='progress'){
    const index=columns.findIndex(([column])=>column===key);
    const positions=new Map(scope==='products'&&key==='category'?categoryOptions().map(({name},position)=>[name,position]):[]);
    menu.values=[...new Set([...table.tBodies[0].rows].flatMap(row=>JSON.parse(row.dataset.columnValues)[index]))]
      .sort((a,b)=>(positions.get(a)??positions.size)-(positions.get(b)??positions.size)||a.localeCompare(b,'ja',{numeric:true}));
  }
  $('progress-column-title').textContent=label;
  const input=$('progress-column-text');
  input.value=state.filters[scope].columns[key]?.text||'';
  input.setAttribute('aria-label',label+'を文字で絞り込む');
  $('progress-column-options').textContent='読み込み中…';
  if(!popover.matches(':popover-open'))popover.showPopover({source:trigger});
  placeColumnMenu();updateColumnIndicators();refreshColumnChecks(menu);void loadColumnChoices(menu);
}
function changeColumnFilter(menu,filter,typing=false){
  const f=state.filters[menu.scope];
  if(filter.text?.trim()||filter.include||filter.exclude?.length)f.columns[menu.key]=filter;
  else delete f.columns[menu.key];
  if(menu.scope!=='progress'){
    updateMasterRows();
    if(menu.loadedTerm!==(filter.text||''))void loadColumnChoices(menu);else refreshColumnChecks(menu);
    return;
  }
  f.offset=0;saveProgressPreferences();state.load++;updateColumnIndicators();refreshColumnChecks(menu);
  clearTimeout(columnRefresh);
  if(typing){
    menu.request++;
    columnRefresh=setTimeout(()=>{if(state.view==='progress')void loadList();if(columnMenu===menu)void loadColumnChoices(menu);},180);
  }else{void loadList();if(menu.loadedTerm!==(filter.text||''))void loadColumnChoices(menu);}
}
async function loadList(){
  if(state.view==='input'){
    state.load++;$('view').removeAttribute('aria-busy');
    if(!$('entry-form')||!capabilities().canOperate)renderInput();
    return;
  }
  if(state.view==='master'){state.load++;$('view').removeAttribute('aria-busy');renderMaster();return;}
  if(state.view==='shipping')return loadProgressShipping();
  if(state.view==='progress-categories'){
    state.load++;
    $('view').removeAttribute('aria-busy');
    if(!canEditProgressCategories()){
      state.progressCategoryDirty=false;
      return activateView('progress');
    }
    if(!state.progressCategorySaving&&!state.progressCategoryDirty)renderProgressCategorySettings();
    return;
  }
  if(state.view==='progress'&&state.progressTab&&!state.boot.progress_tabs?.some(tab=>tab.id===state.progressTab))setProgressTab('');
  const token=++state.load;
  const filters=listFilters();
  const day=tokyoDay();
  $('view').setAttribute('aria-busy','true');
  try{
    const result=await rpc('orders_list',{p_filters:filters});
    if(token!==state.load)return;
    if(filters.progress_only&&filters.offset>0&&filters.offset>=result.total){
      state.filters.progress.offset=Math.max(0,Math.floor((result.total-1)/50)*50);
      return loadList();
    }
    state.list=result;
    if(filters.progress_only)state.progressDay=day;
    renderList();
  }catch(error){if(token===state.load)notice(error.message,true);}
  finally{if(token===state.load)$('view').removeAttribute('aria-busy');}
}
function activateView(view,kind){
  if(!state.boot||state.entrySaving||state.progressCategorySaving)return;
  if(view==='settings'){
    view=state.settingsView==='progress-categories'&&canEditProgressCategories()?'progress-categories':'master';
    kind=state.master;
  }
  if(view==='progress-categories'&&!canEditProgressCategories())return;
  if(state.view==='progress-categories'&&view!=='progress-categories'&&state.progressCategoryDirty){
    if(!confirm('未保存の進捗カテゴリ設定を破棄しますか？'))return;
    state.progressCategoryDirty=false;
  }
  if($('progress-column-menu').matches(':popover-open'))$('progress-column-menu').hidePopover();
  clearTimeout(columnRefresh);
  state.view=view;
  const settings=view==='master'||view==='progress-categories';
  if(settings)state.settingsView=view;
  $('settings-nav').hidden=!settings;
  $('shipping-nav').hidden=view!=='shipping';
  if(view==='master'&&kind!==state.master){state.master=kind;state.masterQuery='';}
  document.querySelectorAll('[data-view]').forEach(el=>{
    const active=el.dataset.view==='settings'?settings:el.dataset.view===view&&(view!=='master'||el.dataset.kind===state.master);
    el.classList.toggle('active',active);
    if(active){el.setAttribute('aria-current','page');el.scrollIntoView({block:'nearest',inline:'nearest'});}else el.removeAttribute('aria-current');
  });
  return loadList();
}

function orderHeading(){const h=state.detail?.header;$('order-title').textContent=state.draft?(h?'注文を変更':'注文を追加'):'注文詳細';$('order-subtitle').textContent=state.draft?'':statuses[h.progress];$('order-error').hidden=true;document.querySelector('[data-action="detail-refresh"]').hidden=!!state.draft;}
function newDraftItem(){return {id:crypto.randomUUID(),product_id:'',quantity:'',loose_quantity:''};}
function newDraft(){return {id:crypto.randomUUID(),revision:0,header:{client_id:'',delivery_id:'',delivery_name:'',delivery_address:'',delivery_phone:'',requested_ship_date:today(),arrival_date:'',notes:''},items:[newDraftItem()],attachments:[]};}
function setDelivery(header,delivery){header.delivery_id=delivery?.id||'';header.delivery_name=delivery?.name||'';header.delivery_address=[delivery?.postal_code,delivery?.address].filter(Boolean).join(' ');header.delivery_phone=delivery?.phone||'';}
function clientProducts(clientId){
  const client=state.boot.clients.find(client=>client.id===clientId);
  const linked=new Set(client?.product_ids||[]);
  return state.boot.products.filter(p=>p.active&&!p.archived_at&&linked.has(p.id)&&client.product_active?.[p.id]!==false);
}
function setDraftClient(draft,client){
  const id=client?.id||'';
  if(draft.header.client_id===id)return;
  draft.header.client_id=id;
  setDelivery(draft.header,client?.deliveries.find(delivery=>delivery.active));
  const available=new Set(clientProducts(id).map(product=>product.id));
  for(const item of draft.items)if(!available.has(item.product_id))item.product_id='';
}
const aliasField=(label,name,value)=>field(label,name,value??'','text','maxlength="80"');
const aliasKey=value=>String(value??'').normalize('NFKC').toLowerCase().trim();
const draftChoiceId=(target,kind,itemId='')=>`${target}-choice-${kind}${itemId?'-'+itemId:''}`;
function savedDraftDelivery(draft){
  const saved=state.detail?.header;
  return saved?.id===draft.id&&saved.client_id===draft.header.client_id&&saved.delivery_name?saved:null;
}
function matchingDelivery(deliveries,saved){
  const matches=deliveries.filter(delivery=>delivery.name===saved.delivery_name);
  return matches.find(delivery=>delivery.id===saved.delivery_id)??(matches.length===1?matches[0]:null);
}
function draftChoiceField(target,kind,{itemId='',id='',value='',placeholder,disabled=false}){
  const product=kind==='products',label=product?'品名':entryMasterLabels[kind];
  const control=draftChoiceId(target,kind,itemId);
  return `<div class="choice-field">${product?'':`<label for="${control}">${label}</label>`}
    <input id="${control}" type="text" role="combobox" aria-label="${label}" ${product?'aria-haspopup="dialog" readonly':'aria-autocomplete="list"'} aria-required="true"
      aria-expanded="false" aria-controls="${control}-options" autocomplete="off" maxlength="240"
      data-draft-choice="${kind}" data-choice-id="${esc(id)}"${itemId?` data-product="${itemId}"`:''}
      value="${esc(value)}" placeholder="${placeholder}" ${disabled?'disabled':''}>
    ${product?`<div id="${control}-options" class="draft-choice-menu" role="dialog" aria-label="品名を選択" popover="manual">
      <label class="draft-product-search">品名を検索<input type="search" role="combobox" aria-expanded="true" aria-autocomplete="list"
        aria-controls="${control}-list" autocomplete="off" maxlength="240" placeholder="商品名・規格・JANコード"></label>
      <div id="${control}-list" role="listbox" aria-label="品名の候補"></div>
    </div>`:`<div id="${control}-options" class="draft-choice-menu" role="listbox" aria-label="${label}の候補" popover="manual"></div>`}
  </div>`;
}
function deliverySelect(draft,target){
  const h=draft.header,client=state.boot.clients.find(c=>c.id===h.client_id),saved=savedDraftDelivery(draft);
  const deliveries=(client?.deliveries||[]).filter(d=>d.active);
  const unchanged=saved&&(h.delivery_id||'')===(saved.delivery_id||'')&&h.delivery_name===saved.delivery_name;
  const registered=unchanged?matchingDelivery(deliveries,saved):null;
  const useSaved=unchanged&&!registered;
  const active=registered??deliveries.find(delivery=>delivery.id===h.delivery_id);
  return draftChoiceField(target,'deliveries',{
    id:useSaved?'__saved__':active?.id,value:useSaved?'保存済み：'+orderDeliveryName(saved):shortName(active),
    placeholder:client?'納品先名・略称・通称で検索':'先に取引先を選択',disabled:!client||(!client.active&&!deliveries.length&&!saved)
  });
}
function renderInput(){
  restoreSidebarTools();
  state.load++;
  $('view').removeAttribute('aria-busy');
  unobserveProductPhotos($('view'));
  $('view').innerHTML='<div class="page-heading"><h2>注文入力</h2></div>'+(capabilities().canOperate?'<section class="order-entry"><div id="entry-error" class="error" role="alert" hidden></div><div id="entry-body"></div></section>':'<div class="empty">注文入力の権限がありません</div>');
  if(capabilities().canOperate){state.entryDraft??=newDraft();renderDraft('entry-body');}
}
function draftContext(element){
  const inline=!!element.closest('#entry-body');
  return {inline,draft:inline?state.entryDraft:state.draft,target:inline?'entry-body':'order-body',error:inline?'entry-error':'order-error',markDirty(){if(inline)state.entryDirty=true;else state.dirty=true;}};
}
async function openOrder(id){
  const order=$('order-dialog');
  await busy(order.open?order:$('view'),async()=>{
    state.detail=await rpc('orders_detail',{p_order_id:id});
    state.draft=null;state.dirty=false;state.detailNotice='';state.progressDrafts.clear();
    renderDetail();
    if(!order.open)order.showModal();
  },order.open?'order-error':undefined);
}
function editOrder(){const {header:h,items,attachments}=state.detail;if(!canEditOrder())return;const {department,departments:categoryIds,...header}=h;state.draft={id:h.id,revision:h.revision,header,amending:h.status==='confirmed',items:items.map(i=>({id:i.id,product_id:i.product_id,quantity:String(i.quantity),loose_quantity:String(i.loose_quantity||'')})),attachments:[...(attachments||[])]};state.dirty=false;renderDraft();}
function canEditOrder(){
  const h=state.detail?.header;
  if(!h||!capabilities().canOperate)return false;
  const own=h.created_by===state.session.workerId;
  if(h.status==='pending')return own;
  return (['draft','returned'].includes(h.status)||(h.status==='confirmed'&&h.progress!=='shipped'))&&(own||capabilities().canMaster);
}
function canDeleteOrder(){
  const h=state.detail?.header;
  if(!h||!capabilities().canOperate||state.detail.shipments.some(shipment=>!shipment.voided_at))return false;
  if(h.status==='pending')return h.created_by===state.session.workerId;
  return h.status==='cancelled'&&capabilities().canMaster;
}
function refreshPackTotals(formId,draft){
  const form=$(formId);
  if(!form||!draft)return;
  const packing=state.boot.clients.find(c=>c.id===draft.header.client_id)?.product_packing||{};
  const products=new Map(state.boot.products.map(product=>[product.id,product]));
  const saved=state.detail?.header.id===draft.id&&state.detail.header.client_id===draft.header.client_id
    ?new Map(state.detail.items.map(item=>[item.id,item])):new Map();
  const setText=(el,text)=>{if(el.textContent!==text)el.textContent=text;};
  let sum=0n,complete=draft.items.length>0,hasProduct=false;
  const rows=form.querySelectorAll('tr[data-item]');
  draft.items.forEach((item,index)=>{
    const original=saved.get(item.id);
    const sameProduct=original&&original.product_id===item.product_id;
    const pack=sameProduct&&original.packing_configured?original.effective_pack_size:
      products.get(item.product_id)?.pack_size??packing[item.product_id]?.pack_size??(sameProduct?original.effective_pack_size:null);
    const total=item.product_id?packedQuantity(item.quantity,pack,item.loose_quantity):null;
    hasProduct||=Boolean(item.product_id);
    if(total===null)complete=false;else sum+=total;
    setText(rows[index].querySelector('[data-pack-size]'),pack===null?(item.product_id?'未設定':'—'):number(pack)+' 個');
    setText(rows[index].querySelector('[data-line-total]'),total===null?'—':formatPackedQuantity(total)+' 個');
  });
  setText(form.querySelector('[data-pack-total]'),complete?formatPackedQuantity(sum)+' 個':hasProduct?'未確定':'—');
}
const packingMethods={band:'バンド',outer_box:'大箱',single:'単品'};
const parcelPackingLabel=p=>p.parcel_case_limit==null?'':`${number(p.parcel_case_limit)}ケース（${packingMethods[p.packing_method]??'方法未選択'}）`;
const productPackingLabel=p=>[p.pack_size==null?'':`入数 ${number(p.pack_size)}`,parcelPackingLabel(p)].filter(Boolean).join(' / ');

function draftItemRow(item,draft,available,target){
  const existing=draft.amending&&state.detail?.items.some(saved=>saved.id===item.id);
  const selected=available.find(p=>p.id===item.product_id);
  const saved=state.detail?.header.id===draft.id&&state.detail.header.client_id===draft.header.client_id
    &&!selected
    ?state.detail.items.find(row=>row.id===item.id&&row.product_id===item.product_id):null;
  const product=selected??(saved?state.boot.products.find(p=>p.id===saved.product_id):null);
  const department=product?.department??saved?.department;
  const prompt=!draft.header.client_id?'先に取引先を選択':!available.length?'この取引先の取扱商品がありません':'品名を候補から選択';
  const value=selected?[shortName(selected),selected.specification,productPackingLabel(selected)].filter(Boolean).join(' / ')
    :saved?'保存済み：'+lineProductName(saved):'';
  return `<tr data-item="${item.id}">
    <td class="draft-category"><span class="draft-mobile-label" aria-hidden="true">カテゴリ</span><span data-item-category>${esc(categoryName(department)??'—')}</span></td>
    <td class="draft-photo">${orderProductPhotos(product)}</td>
    <td class="draft-product"><span class="draft-mobile-label" aria-hidden="true">品名</span>
      ${draftChoiceField(target,'products',{itemId:item.id,id:item.product_id,value,placeholder:prompt,disabled:existing||(!available.length&&!saved)})}</td>
    <td class="quantity-cell"><span class="draft-mobile-label" aria-hidden="true">注文ケース数</span><input class="quantity-input" inputmode="decimal" data-quantity="${item.id}" value="${esc(item.quantity)}" aria-label="注文ケース数"></td>
    <td class="quantity-cell"><span class="draft-mobile-label" aria-hidden="true">バラ（個）</span><input class="quantity-input" inputmode="numeric" data-loose-quantity="${item.id}" value="${esc(item.loose_quantity)}" aria-label="バラ（個）"></td>
    <td class="numeric pack-cell"><span class="draft-mobile-label">入数</span><span data-pack-size></span></td>
    <td class="numeric pack-cell"><span class="draft-mobile-label">合計数</span><strong data-line-total></strong></td>
    <td class="remove"><button type="button" class="icon-button" data-action="remove-item" data-id="${item.id}" title="明細を削除" aria-label="明細を削除">${icon('trash')}</button></td>
  </tr>`;
}
function orderDateField(label,name,value,required=false,detail=false){
  const input=`<span class="order-date-input"><input ${detail?`id="detail-${name}"`:''} name="${name}" type="date" value="${esc(value)}" data-header="${name}" ${required?'required':''}><svg aria-hidden="true" viewBox="0 0 24 24"><rect x="4" y="6" width="16" height="15" rx="2"/><path d="M8 3v6m8-6v6M4 11h16"/></svg></span>`;
  return detail?`<div class="order-date" data-order-date><dt><label for="detail-${name}">${label}</label></dt><dd>${input}</dd></div>`
    :`<label class="order-date" data-order-date>${label}${input}</label>`;
}
const draftClientLabel=client=>[client.name,client.store_name].filter(Boolean).join(' ')+(client.active?'':'（無効）');
function renderDraft(target='order-body'){
  closeDraftChoices();
  const inline=target==='entry-body';
  if(!inline)orderHeading();
  const d=inline?state.entryDraft:state.draft,h=d.header,available=clientProducts(h.client_id);
  const savingChanges=d.amending||h.status==='pending';
  const client=state.boot.clients.find(c=>c.id===h.client_id);
  const canAddProduct=client?.active&&(d.items.length<100||d.items.some(item=>!item.product_id));
  unobserveProductPhotos($(target));
  $(target).innerHTML=`<form id="${inline?'entry-form':'draft-form'}" novalidate>
  <div class="form-grid draft-header-fields">${d.amending?`<div class="read-field">取引先<output>${esc(state.detail.header.client_name)}</output></div>`
    :draftChoiceField(target,'clients',{id:client?.id,value:client?draftClientLabel(client):'',placeholder:'取引先名・コード・納品先の通称'})}
  ${deliverySelect(d,target)}
  ${orderDateField('出荷日','requested_ship_date',h.requested_ship_date,true)}
  ${orderDateField('納品日','arrival_date',h.arrival_date)}
  ${d.amending?plannedCarrierSelect(h):''}
  <label class="full">備考<textarea name="notes" aria-label="備考" data-header="notes" maxlength="4000">${esc(h.notes)}</textarea></label></div>
  ${d.amending?'<p class="muted">出荷済み数量より少ない数量への変更、出荷履歴のある明細の削除はできません。</p>':''}
  <div class="section-heading draft-lines-heading"><h3>注文明細</h3><div class="row">
    ${button('add-entry-product','商品を追加','plus','secondary',canAddProduct?'':'disabled')}
  </div></div>
  ${tableRegion('入力中の注文明細')}<table class="draft-table"><thead><tr><th class="draft-category-heading">カテゴリ</th><th class="draft-photo-heading">画像</th><th>品名</th><th>注文ケース数</th><th>バラ（個）</th><th class="numeric">入数（個）</th><th class="numeric">合計数量（個）</th><th></th></tr></thead><tbody>${d.items.map(item=>draftItemRow(item,d,available,target)).join('')}</tbody></table></div>
  <div class="row draft-add-row">${button('add-item','明細追加','plus')}</div>
  <div class="draft-total"><span>明細数 <strong>${d.items.length}件</strong></span><span>合計数量 <output data-pack-total aria-label="全明細の合計数量">—</output></span></div>
  ${attachmentSection(d.attachments,!d.amending)}
  <div class="dialog-actions">${inline?button('clear-entry','クリア','reset','secondary left'):button('close-order','取消','close','secondary left')}${savingChanges?`<button class="primary" type="submit">${icon('save')}注文の変更を保存</button>`:`${inline?'':`<button class="secondary" type="submit" name="intent" value="draft">${icon('save')}下書き保存</button>`}<button class="primary" type="submit" name="intent" value="submit">${icon('send')}注文入力を確定</button>`}</div></form>`;
  refreshPackTotals(inline?'entry-form':'draft-form',d);
  bindDraftChoices($(target));
  observeProductPhotos($(target));
}
function definition(label,value,full=false){return `<div${full?' class="full"':''}><dt>${esc(label)}</dt><dd>${esc(value||'—')}</dd></div>`;}
function attachmentSection(attachments=[],editable=false){
  if(!editable&&!attachments.length)return '';
  return `<section class="order-attachments"><div class="section-heading"><h3>添付画像</h3>${editable?`<input type="file" data-attachment-files accept="image/*" multiple hidden>${button('attach-images','画像を追加','plus','secondary',attachments.length>=maxAttachments?'disabled':'')}`:''}</div>
    ${attachments.length?`<ul class="attachment-list">${attachments.map(a=>`<li>${button('preview-attachment',a.name,'search','secondary',`data-id="${esc(a.id)}" title="元画像を表示" aria-label="${esc(a.name)}の元画像を表示"`)}${editable?`<button type="button" class="icon-button" data-action="remove-attachment" data-id="${esc(a.id)}" aria-label="${esc(a.name)}を取り除く" title="添付を外す">${icon('trash')}</button>`:''}</li>`).join('')}</ul>`:''}</section>`;
}
async function prepareAttachment(file){
  if(file.size>20*1024*1024||file.type==='image/svg+xml')throw new Error('1枚20 MB以内の写真またはスクリーンショットを選択してください。');
  let source;
  try{source=await createImageBitmap(file);}catch{throw new Error('画像を開けません。JPEGまたはPNGで添付してください。');}
  try{
    const canvas=document.createElement('canvas'),paint=canvas.getContext('2d',{alpha:false});
    let scale=Math.min(1,2000/Math.max(source.width,source.height));
    for(let attempt=0;attempt<4;attempt++){
      canvas.width=Math.max(1,Math.round(source.width*scale));
      canvas.height=Math.max(1,Math.round(source.height*scale));
      paint.fillStyle='#fff';paint.fillRect(0,0,canvas.width,canvas.height);paint.drawImage(source,0,0,canvas.width,canvas.height);
      const data=canvas.toDataURL('image/jpeg',0.88).split(',')[1];
      if(data&&data.length<=1000000)return {id:crypto.randomUUID(),name:Array.from(file.name.trim()).slice(0,160).join('')||'添付画像.jpg',data};
      scale*=.78;
    }
    throw new Error('添付画像を縮小できませんでした。');
  }finally{source.close();}
}
async function previewAttachment(control){
  const ctx=control.closest('#entry-form,#draft-form')?draftContext(control):null;
  const id=control.dataset.id,orderId=ctx?.draft.id||state.detail.header.id;
  const cached=ctx?.draft.attachments.find(a=>a.id===id);
  const root=ctx?.inline?$('entry-body'):$('order-dialog');
  await busy(root,async()=>{
    const a=cached?.data?cached:await rpc('orders_attachment',{p_order_id:orderId,p_attachment_id:id});
    const bytes=Uint8Array.from(atob(a.data),char=>char.charCodeAt(0));
    previewUrl=URL.createObjectURL(new Blob([bytes],{type:'image/jpeg'}));
    const dialog=$('image-dialog');
    $('image-title').textContent=cached?.data?'添付画像':'保存した注文画像';
    dialog.querySelector('.image-body').innerHTML=`<img class="attachment-preview" src="${previewUrl}" alt="${esc(a.name)}">`;
    dialog.showModal();
  },ctx?.error||'order-error');
}
const hasRemaining=item=>remaining(item)>0||remainingLoose(item)>0;
const readyCases=item=>Number(item.ready_case_quantity??(item.work_status==='ready'?remaining(item):0));
const readyLoose=item=>Number(item.ready_loose_quantity??(item.work_status==='ready'?remainingLoose(item):0));
const canShipItem=item=>readyCases(item)>0||readyLoose(item)>0;
const workInputStatus=status=>status==='unstarted'?'unstarted':'working';
function itemProgress(item,draft){
  if(state.detail.header.status!=='confirmed')return state.detail.header.progress;
  if(!hasRemaining(item))return 'shipped';
  if(Number(item.shipped_quantity)>0||Number(item.shipped_loose_quantity)>0)return 'partial';
  if(!draft&&item.line_progress)return item.line_progress;
  const status=draft?.status??item.work_status;
  const cases=draft?.prepared_cases??readyCases(item),loose=draft?.prepared_loose??readyLoose(item);
  if(status==='unstarted')return status;
  if(cases===remaining(item)&&loose===remainingLoose(item))return 'ready';
  return cases>0||loose>0?'partly_ready':'working';
}
function itemProgressBadges(item,draft){
  const status=itemProgress(item,draft);
  if(status!=='partial')return progressBadges([status]);
  const readyCase=draft?.prepared_cases??readyCases(item);
  const readyLooseCount=draft?.prepared_loose??readyLoose(item);
  const partlyReady=(readyCase>0||readyLooseCount>0)&&(readyCase<remaining(item)||readyLooseCount<remainingLoose(item));
  return progressBadges(partlyReady?[status,'partly_ready']:[status]);
}
const caseAndLoose=(cases,loose)=>[cases||!loose?number(cases)+' ケース':'',loose?number(loose)+' 個':''].filter(Boolean).join(' / ');
function shippedPercent(item){
  const pack=item.effective_pack_size||1;
  const total=Number(item.quantity)*pack+Number(item.loose_quantity??0);
  const shipped=Number(item.shipped_quantity)*pack+Number(item.shipped_loose_quantity??0);
  return total>0?Math.min(100,shipped/total*100):0;
}
function detailQuantity(label,quantities,packSize){
  let amount='—';
  if(quantities){
    const [cases,loose]=quantities;
    const total=cases||loose?packedQuantity(cases,packSize,loose):0n;
    amount=progressQuantityDisplay(total===null?'未設定':formatPackedQuantity(total),cases,loose);
  }
  return `<div class="detail-quantity-pair"><span class="detail-quantity-label">${label}</span>${amount}</div>`;
}
function detailQuantities(item){
  const cases=readyCases(item),loose=readyLoose(item);
  return {
    ordered:[Number(item.quantity),Number(item.loose_quantity??0)],
    unprepared:[Math.max(0,Math.round((remaining(item)-cases)*1000)/1000),Math.max(0,remainingLoose(item)-loose)],
    ready:[cases,loose],
    shipped:[Number(item.shipped_quantity??0),Number(item.shipped_loose_quantity??0)]
  };
}
function renderOrderLine(item,product,canWork,cancelled){
  const pending=state.progressDrafts.get(item.id);
  const badges=itemProgressBadges(item,pending);
  const progress=canWork?`<button type="button" class="line-progress-button" data-action="edit-line-progress" data-id="${esc(item.id)}"
    aria-label="${esc(lineProductName(item))}の進捗を変更">${badges}</button>`:badges;
  const quantities=detailQuantities(item);
  const name=`<strong>${esc(lineProductName(item))}</strong><small>${esc([item.product_code,item.specification].filter(Boolean).join(' / '))}</small>`;
  const photoSlots=product?productPhotoSlots(product):[];
  return `<tr${canWork?` data-progress-line="${esc(item.id)}"`:''}><td class="detail-media">
    <div class="progress-cell">${progress}</div>
    ${photoSlots.length?`<div class="detail-photo-cell">${productPhotoThumbnails(product,photoSlots,'order-line-photo')}</div>`:''}</td>
    <td class="detail-product"><span class="detail-line-label" aria-hidden="true">商品・規格</span><span class="order-line-name">${name}</span></td>
    <td class="numeric item-quantities detail-pack-size"><span class="detail-line-label" aria-hidden="true">入数</span><span>${item.effective_pack_size==null?'未設定':number(item.effective_pack_size)+' 個'}</span></td>
    <td class="numeric item-quantities" data-line-quantity="ordered">${detailQuantity('合計注文数',quantities.ordered,item.effective_pack_size)}</td>
    <td class="numeric item-quantities" data-line-quantity="unprepared">${detailQuantity('残りの準備数',cancelled?null:quantities.unprepared,item.effective_pack_size)}</td>
    <td class="numeric item-quantities" data-line-quantity="ready">${detailQuantity('出荷できる数量',cancelled?null:quantities.ready,item.effective_pack_size)}</td>
    <td class="numeric item-quantities" data-line-quantity="shipped">${detailQuantity('出荷済み数量',quantities.shipped,item.effective_pack_size)}
      <div class="meter"><span style="width:${shippedPercent(item)}%"></span></div></td>
  </tr>`;
}
function shipmentProducts(shipment){
  return (shipment.items||[]).map(item=>`${esc(lineProductName(item))} ${caseAndLoose(Number(item.quantity),Number(item.loose_quantity??0))}`).join(' / ');
}
const shipmentTrackingNumbers=shipment=>(shipment.tracking_no||'').split('\n').map(value=>value.trim()).filter(Boolean);
function shipmentEntry(shipment,lineId=''){
  const disabled=shipment.voided_at;
  const canCorrect=!!lineId&&capabilities().canOperate;
  const canCancel=capabilities().canApprove;
  const trackingNumbers=shipmentTrackingNumbers(shipment);
  return `<div class="shipment-entry ${disabled?'voided':''}">
    <div class="row"><strong>${date(shipment.shipped_on)}　${esc(shipment.carrier_name||'配送業者未設定')}</strong>
      ${disabled?badge('cancelled'):canCorrect||canCancel?`<div class="row">
        ${canCorrect?button('correct-shipment','出荷記録を訂正','edit','secondary',
          `data-id="${esc(shipment.id)}" data-line-id="${esc(lineId)}"`):''}
        ${canCancel?button('void-shipment','出荷取消','reset','secondary',`data-id="${esc(shipment.id)}" data-line-id="${esc(lineId)}"`):''}</div>`:''}</div>
    <p>${shipmentProducts(shipment)}</p>
    <p>伝票番号：${esc(trackingNumbers.join('、')||'—')}　${esc(shipment.worker_name||'')}</p>
    <p>${number(trackingNumbers.length)}個口</p>
    ${shipment.notes?`<p class="note">${esc(shipment.notes)}</p>`:''}
    ${disabled&&shipment.void_reason?`<p>取消理由：${esc(shipment.void_reason)}</p>`:''}
  </div>`;
}
function renderDetail(){
  state.draft=null;
  orderHeading();
  const {header:h,items,shipments,events}=state.detail;
  const canWork=capabilities().canOperate&&h.status==='confirmed';
  const activeShipments=shipments.filter(shipment=>!shipment.voided_at);
  const shipped=activeShipments.length>0;
  const shippedParcels=activeShipments.reduce((total,shipment)=>total+shipmentTrackingNumbers(shipment).length,0);
  const products=new Map(state.boot.products.map(product=>[product.id,product]));
  unobserveProductPhotos($('order-body'));
  $('order-body').innerHTML=`
  ${state.detailNotice?`<div class="saved-notice" role="status">${esc(state.detailNotice)}</div>`:''}
  <div class="row order-detail-actions">${badge(h.progress)}
    <div class="order-detail-registrant"><small>登録担当者</small><strong>${esc(h.creator_name)}</strong></div></div>
  <div class="row order-detail-controls">${canEditOrder()?button('edit-order','注文を変更','edit'):''}${capabilities().canApprove&&h.status==='pending'?button('approve-order','注文を確定','approve','primary')+button('return-order','差戻し','reset'):''}${capabilities().canApprove&&h.status!=='cancelled'&&!shipped?button('cancel-order','注文取消','close','danger'):''}${canDeleteOrder()?button('delete-order',h.status==='pending'?'注文を削除':'注文を完全削除','trash','danger'):''}</div>
  ${h.return_reason?`<div class="error">差戻し理由：${esc(h.return_reason)}</div>`:''}
  <dl class="definition-grid" id="detail-header">
    ${definition('取引先',h.client_name)}
    ${definition('納品先',orderDeliveryName(h))}
    ${canWork?orderDateField('出荷日','requested_ship_date',h.requested_ship_date,true,true)+orderDateField('納品日','arrival_date',h.arrival_date,false,true):definition('出荷日',date(h.requested_ship_date))+definition('納品日',date(h.arrival_date))}
    ${h.planned_carrier_name?definition('配送業者',h.planned_carrier_name):''}
    ${definition('備考',h.notes)}
  </dl>
  <div class="section-heading"><h3>注文明細</h3></div>
  ${tableRegion('注文明細の表')}<table class="detail-table"><thead><tr><th scope="col">状態・画像</th><th scope="col">商品・規格</th><th scope="col">入数</th><th scope="col">合計注文数</th><th scope="col">残りの準備数</th><th scope="col">出荷できる数量</th><th scope="col">出荷済み数量</th></tr></thead>
    <tbody>${items.map(item=>renderOrderLine(item,products.get(item.product_id),canWork,h.status==='cancelled')).join('')}</tbody></table></div>
  ${canWork?`<div class="row detail-save-actions">${button('save-line-progress','明細を保存','save','primary',`id="save-line-progress" disabled`)}</div>`:''}
  ${attachmentSection(state.detail.attachments)}
  <div class="section-heading shipment-history-heading"><h3>出荷履歴</h3><div class="row">
    <span class="muted">${activeShipments.length}件</span><strong data-shipped-parcels>出荷済み口数 ${number(shippedParcels)}個口</strong>
  </div></div>${shipments.length?shipments.map(s=>shipmentEntry(s)).join(''):'<div class="empty">出荷記録はありません</div>'}
  <div class="section-heading"><h3>変更履歴</h3></div><ol class="events">${events.map(e=>`<li><span>${time(e.created_at)}</span><span>${esc(e.worker_name||e.actor_id)}</span><span>${esc(eventNames[e.kind]||e.kind)}${e.detail?.status?'：'+esc(workStatuses[e.detail.status]||e.detail.status):''}${e.detail?.reason?' / '+esc(e.detail.reason):''}${e.detail?.note?' / '+esc(e.detail.note):''}${e.kind==='schedule'?` / 出荷日 ${date(e.detail.previous_ship_date)} → ${date(e.detail.requested_ship_date)} / 着日 ${date(e.detail.previous_arrival_date)} → ${date(e.detail.arrival_date)}`:''}</span></li>`).join('')}</ol>`;
  observeProductPhotos($('order-body'));
}
async function applyDetail(data,text){state.detail=data;state.detailNotice=text;state.draft=null;state.dirty=false;renderDetail();void refreshMaterialStock();await loadList();}
function actionDialog(title,body){unobserveProductPhotos($('action-body'));$('action-title').textContent=title;$('action-body').innerHTML=body;$('action-error').hidden=true;state.actionDirty=false;if(!$('action-dialog').open)$('action-dialog').showModal();}
function changedDetailDates(){
  const header=$('detail-header');
  const ship=header?.querySelector('[name="requested_ship_date"]');
  const arrival=header?.querySelector('[name="arrival_date"]');
  if(!ship||!arrival)return null;
  const h=state.detail.header;
  if(ship.value===h.requested_ship_date&&arrival.value===(h.arrival_date??''))return null;
  return {requested_ship_date:ship.value,arrival_date:arrival.value};
}
function markDetailChanges(){
  state.dirty=state.progressDrafts.size>0||changedDetailDates()!==null;
  $('save-line-progress').disabled=!state.dirty;
}
function lineProgressChange(item,change){
  const saved={status:workInputStatus(item.work_status),note:item.work_note??'',prepared_cases:readyCases(item),prepared_loose:readyLoose(item)};
  const next={...saved,...state.progressDrafts.get(item.id),...change};
  return Object.keys(saved).every(key=>next[key]===saved[key])?null:next;
}
function stageLineProgress(item,change){
  const next=lineProgressChange(item,change);
  if(next)state.progressDrafts.set(item.id,next);
  else state.progressDrafts.delete(item.id);
  markDetailChanges();
}
function editableProgressItem(id){
  if(!capabilities().canOperate||state.detail?.header.status!=='confirmed')return null;
  return state.detail.items.find(item=>item.id===id&&hasRemaining(item));
}
const preparationError='準備済み数量は未出荷の残数以内で入力してください。ケース数は小数第3位まで、バラは整数です。';
function linePreparation(item,form){
  if(form.elements.status.value==='unstarted')return {status:'unstarted',prepared_cases:0,prepared_loose:0};
  const casesText=form.elements.prepared_cases.value.normalize('NFKC').trim();
  const looseText=form.elements.prepared_loose.value.normalize('NFKC').trim();
  const prepared_cases=Number(casesText),prepared_loose=Number(looseText);
  const cases=remaining(item),loose=remainingLoose(item);
  if(!/^(?:\d+(?:\.\d{1,3})?)?$/.test(casesText)||!/^\d*$/.test(looseText)||prepared_cases>cases||prepared_loose>loose)return null;
  return {status:'working',prepared_cases,prepared_loose};
}
function updateShipmentTotal(form){
  const {quantity,loose_quantity}=form.elements;
  form.querySelector('[data-ship-total]').textContent=shipmentTotal(quantity.value,Number(form.dataset.shipPackSize),loose_quantity.value);
}
function updateShipmentAvailability(item,form,prep){
  const visible=Boolean(prep&&(prep.prepared_cases>0||prep.prepared_loose>0));
  form.parentElement.hidden=!visible;
  form.querySelector('[data-shippable]').textContent=caseAndLoose(readyCases(item),readyLoose(item));
  form.querySelector('button[type="submit"]').disabled=!visible||!canShipItem(item);
}
function updateLinePreparation(item,form){
  const {status,prepared_cases,prepared_loose}=form.elements;
  const shipment=$('shipment-form');
  if(status.value==='unstarted'){
    prepared_cases.value='';
    prepared_loose.value='';
    shipment.elements.quantity.value='';
    shipment.elements.loose_quantity.value='';
    updateShipmentTotal(shipment);
  }
  form.querySelectorAll('[data-prepared-fields]').forEach(field=>{field.hidden=status.value==='unstarted';});
  const prep=linePreparation(item,form);
  if(prep)$('line-progress-state').innerHTML=itemProgressBadges(item,prep);
  updateShipmentAvailability(item,shipment,prep);
}
function openLineProgress(id){
  if(!capabilities().canOperate||state.detail?.header.status!=='confirmed'||$('order-dialog').getAttribute('aria-busy')==='true')return;
  const item=state.detail.items.find(line=>line.id===id);
  if(!item)return;
  const history=state.detail.shipments.filter(shipment=>shipment.items?.some(line=>line.item_id===id));
  const heading=`<div class="row line-progress-product"><strong>${esc(lineProductName(item))}</strong><span id="line-progress-state">${itemProgressBadges(item,state.progressDrafts.get(id))}</span></div>`;
  const historySection=history.length?`<section class="line-shipment"><h3>出荷履歴</h3>${history.map(shipment=>shipmentEntry(shipment,id)).join('')}</section>`:'';
  if(!hasRemaining(item)){
    actionDialog('出荷済みの商品',heading+historySection+`<div class="dialog-actions">${button('close-action','閉じる','close')}</div>`);
    return;
  }
  const choices=Object.entries(workStatuses).filter(([id])=>id!=='ready').map(([id,name])=>({id,name}));
  const draft=state.progressDrafts.get(id);
  const status=workInputStatus(draft?.status??item.work_status);
  actionDialog('進捗を変更',`${heading}<form id="line-progress-form" data-id="${esc(id)}">
    <div class="line-progress-fields">
      <label>進捗<select name="status" aria-label="進捗" autofocus>${choices.map(choice=>
        `<option value="${choice.id}" ${choice.id===status?'selected':''}>${choice.name}</option>`).join('')}</select></label>
      <div data-prepared-fields ${status==='unstarted'?'hidden':''}>${field('準備済みケース数','prepared_cases',(draft?.prepared_cases??readyCases(item))||'','text','inputmode="decimal"')}</div>
      <div data-prepared-fields ${status==='unstarted'?'hidden':''}>${field('準備済みバラ個数','prepared_loose',(draft?.prepared_loose??readyLoose(item))||'','text','inputmode="numeric"')}</div>
    </div>
    <p class="muted line-progress-remainder" data-prepared-fields ${status==='unstarted'?'hidden':''}>未出荷の残数 ${caseAndLoose(remaining(item),remainingLoose(item))}</p>
    <p id="line-progress-saved" class="saved-notice" role="status" hidden>準備済み数量を反映しました。</p>
    <div class="dialog-actions">${button('close-action','閉じる','close')}<button type="submit" class="primary">反映</button></div>
  </form>
  ${shipmentForm(item)}${historySection}`);
  updateLinePreparation(item,$('line-progress-form'));
  updateShipmentTotal($('shipment-form'));
}
async function saveLineProgress(){
  if(!state.dirty||!capabilities().canOperate||state.detail?.header.status!=='confirmed')return;
  const dates=changedDetailDates();
  if(dates&&!dates.requested_ship_date){showError('order-error',new Error('出荷日を入力してください。'));return;}
  const changes=[...state.progressDrafts].map(([item_id,fields])=>({item_id,...fields}));
  await busy($('order-dialog'),async()=>{
    const {id,revision}=state.detail.header;
    const data=await rpc('orders_save_progress',{p_order_id:id,p_revision:revision,p_changes:changes,p_dates:dates});
    state.progressDrafts.clear();
    await applyDetail(data,'明細を保存しました。');
  },'order-error');
}
function carrierSelect(id,savedName=''){
  const carriers=state.boot.carriers.filter(carrier=>carrier.active);
  if(id&&!carriers.some(carrier=>carrier.id===id))carriers.unshift({id,name:(savedName||'登録済み配送業者')+'（無効）'});
  return `<label>配送業者<select aria-label="配送業者" name="carrier_id">${options(carriers,id,'未設定')}</select></label>`;
}
function plannedCarrierSelect(header){
  const carriers=state.boot.carriers.filter(carrier=>carrier.active);
  const saved=state.detail.header;
  if(saved.planned_carrier_id&&!carriers.some(carrier=>carrier.id===saved.planned_carrier_id)){
    carriers.unshift({id:saved.planned_carrier_id,name:(saved.planned_carrier_name||'登録済み配送業者')+'（無効）'});
  }
  return `<label>配送業者<select aria-label="配送業者" name="planned_carrier_id" data-header="planned_carrier_id">${options(carriers,header.planned_carrier_id,'未設定')}</select></label>`;
}
function clientCarrier(){
  const packing=state.boot.clients.find(c=>c.id===state.detail.header.client_id)?.product_packing||{};
  const choices=new Set(state.detail.items.map(item=>packing[item.product_id]?.carrier_id??null));
  const [id]=choices;
  return choices.size===1&&state.boot.carriers.some(carrier=>carrier.id===id&&carrier.active)?id:'';
}
function decisionDialog(action){
  const title={approve:'注文を確定',return:'注文を差戻し',cancel:'注文を取消'}[action];
  const fields=action==='approve'
    ?`<div class="approval-carrier">${carrierSelect(clientCarrier())}${button('toggle-new-carrier','配送業者を追加','plus','secondary','aria-expanded="false" aria-controls="new-carrier"')}</div>
      <div id="new-carrier" hidden>${field('新しい配送業者名','new_carrier_name','','text','disabled maxlength="160"')}</div>`
    :`<label>${action==='cancel'?'取消理由（任意）':'理由'}<textarea name="reason" maxlength="2000"${action==='return'?' required':''}></textarea></label>`;
  actionDialog(title,`<form id="decision-form" data-decision="${action}" novalidate>
    <p>${orderNumber(state.detail.header.order_no)}　${esc(state.detail.header.client_name)}</p>
    ${fields}
    <div class="dialog-actions">${button('close-action','戻る','left')}<button class="${action==='cancel'?'danger':'primary'}" type="submit">${icon(action==='approve'?'approve':'send')}${title}</button></div>
  </form>`);
}
function shipmentTotal(value,packSize,loose){
  const total=packedQuantity(value,packSize,loose);
  return total===null?'—':formatPackedQuantity(total)+' 個';
}
function trackingNumberField(index,value=''){
  return `<div class="tracking-number-row">
    <label for="tracking-number-${index}">伝票番号${index}</label>
    <input id="tracking-number-${index}" name="tracking_no" type="text" value="${esc(value)}" maxlength="120" autocomplete="off" spellcheck="false" aria-describedby="tracking-number-hint">
    <button type="button" class="icon-button tracking-remove" data-action="remove-tracking-number" title="伝票番号を削除" aria-label="伝票番号${index}を削除">${icon('trash')}</button>
  </div>`;
}
function trackingNumberFields(numbers=[]){
  return `<div class="full"><div id="shipment-tracking-numbers">${(numbers.length?numbers:['']).map((value,index)=>trackingNumberField(index+1,value)).join('')}</div>
    ${button('add-tracking-number','伝票番号を追加','plus')}
    <small id="tracking-number-hint" class="muted">登録時に配送業者に応じて番号を確認します。</small></div>`;
}
function trackingNumbersFromForm(form){
  return new FormData(form).getAll('tracking_no').map(value=>value.trim()).filter(Boolean);
}
function renumberTrackingNumbers(fields){
  [...fields.children].forEach((row,index)=>{
    const number=index+1,label=row.querySelector('label'),input=row.querySelector('input');
    label.textContent='伝票番号'+number;
    label.htmlFor=input.id='tracking-number-'+number;
    row.querySelector('button').setAttribute('aria-label',label.textContent+'を削除');
  });
}
function addTrackingNumber(fields){
  const previous=[...fields.querySelectorAll('input')].reverse().find(input=>input.value.trim());
  const prefix=previous?.value.match(/^[^\-－‐‑–—−]+[\-－‐‑–—−][^\-－‐‑–—−]+[\-－‐‑–—−]/u)?.[0]??'';
  fields.insertAdjacentHTML('beforeend',trackingNumberField(fields.children.length+1,prefix));
  const input=fields.lastElementChild.querySelector('input');
  input.focus();
  input.setSelectionRange(input.value.length,input.value.length);
}
function shipmentForm(item){
  const packSize=item.effective_pack_size;
  return `<section class="line-shipment" aria-labelledby="shipment-title" hidden><h3 id="shipment-title">出荷登録</h3>
    <form id="shipment-form" data-id="${esc(item.id)}" data-shipment="${crypto.randomUUID()}" data-ship-pack-size="${packSize??''}" novalidate>
      <p class="muted">準備済み残数 <span data-shippable></span></p>
      <div class="form-grid">
        ${field('出荷ケース数','quantity','','text','inputmode="decimal"')}
        ${field('出荷バラ個数','loose_quantity','','text','inputmode="numeric"')}
        <p class="full">合計数量 <output data-ship-total></output></p>
        ${orderDateField('出荷日','shipped_on',todayInTokyo(),true)}
        ${carrierSelect('')}
        ${trackingNumberFields()}
        <label class="full">出荷備考<textarea name="notes" maxlength="2000"></textarea></label>
      </div>
      <div class="dialog-actions"><button type="submit" class="primary" disabled>${icon('truck')}出荷を登録</button></div>
    </form></section>`;
}
function deleteOrderDialog(){
  const h=state.detail.header;
  if(!canDeleteOrder())return;
  const pending=h.status==='pending';
  actionDialog(pending?'注文を削除':'注文を完全削除',`<form id="delete-order-form" data-id="${esc(h.id)}" data-revision="${h.revision}">
    <p>${orderNumber(h.order_no)}　${esc(h.client_name)}</p>
    <p>注文明細・添付画像${pending?'':'・出荷履歴'}も削除されます。元に戻せません。</p>
    <div class="dialog-actions"><button type="button" class="secondary" data-action="close-action" autofocus>戻る</button>
      <button type="submit" class="danger">${icon('trash')}${pending?'削除する':'完全削除する'}</button></div>
  </form>`);
}
function dismissOrderDetail(){
  state.detail=null;state.draft=null;state.dirty=false;state.progressDrafts.clear();
  $('order-dialog').close();
}
function shipmentCorrectionDialog(id,lineId){
  if(!capabilities().canOperate)return;
  const shipment=state.detail.shipments.find(record=>record.id===id&&!record.voided_at);
  const line=shipment?.items.find(item=>item.item_id===lineId);
  if(!line)return;
  actionDialog('出荷記録を訂正',`<form id="shipment-correction-form" data-shipment="${esc(id)}" data-line-id="${esc(lineId)}">
    <p>${esc(lineProductName(line))}</p>
    <p class="muted">訂正後の出荷数量を入力してください。減らした分は未出荷に戻ります。</p>
    ${shipment.items.length>1?'<p class="muted">出荷日・配送業者・伝票番号の変更は同じ出荷記録の全商品に反映されます。</p>':''}
    <div class="form-grid">
      ${field('訂正後の出荷ケース数','cases',line.quantity,'text','inputmode="decimal"')}
      ${field('訂正後の出荷バラ個数','loose',line.loose_quantity,'text','inputmode="numeric"')}
      ${orderDateField('出荷日','shipped_on',shipment.shipped_on,true)}
      ${carrierSelect(shipment.carrier_id,shipment.carrier_name)}
      ${trackingNumberFields(shipmentTrackingNumbers(shipment))}
      <label class="full">訂正理由（任意）<textarea name="reason" maxlength="2000"></textarea></label>
    </div>
    <div class="dialog-actions">${button('back-line-progress','戻る','left','secondary',`data-id="${esc(lineId)}"`)}
      <button class="primary" type="submit">${icon('save')}訂正を保存</button></div>
  </form>`);
}
function voidDialog(id,lineId){
  if(!capabilities().canApprove)return;
  const shipment=state.detail.shipments.find(record=>record.id===id&&!record.voided_at);
  if(!shipment)return;
  actionDialog('出荷記録を取消',`<form id="void-form" data-shipment="${esc(id)}" novalidate>
    <p>${date(shipment.shipped_on)}　${shipmentProducts(shipment)}</p>
    ${shipment.items.length>1?'<p>この出荷記録に含まれる全商品の出荷を取り消します。</p>':''}
    <label>取消理由（任意）<textarea name="reason" maxlength="2000"></textarea></label>
    <div class="dialog-actions">${lineId?button('back-line-progress','戻る','left', 'secondary',`data-id="${esc(lineId)}"`):button('close-action','戻る','left')}
    <button class="danger" type="submit">${icon('reset')}出荷取消</button></div></form>`);
}
function closeAction(){
  if($('action-dialog').getAttribute('aria-busy')==='true'||(state.actionDirty&&!confirm('入力中の内容を破棄して閉じますか？')))return;
  if(clientProductReturn){restoreClientEditor();return;}
  const picker=entryPicker;
  state.actionDirty=false;entryPicker=null;$('action-dialog').close();
  if(picker?.trigger?.isConnected)picker.trigger.focus();
  else if(picker?.input?.isConnected){
    picker.input.focus();
    showDraftChoices(picker);
  }
}
function closeOrder(){
  if($('order-dialog').getAttribute('aria-busy')==='true')return;
  if(state.dirty&&!confirm('未保存の内容を破棄して閉じますか？'))return;
  state.dirty=false;state.progressDrafts.clear();$('order-dialog').close();
}

const masterNames={products:'商品一覧',clients:'取引先一覧',carriers:'配送業者一覧'};
function pickerChoices({kind,ctx}){
  const h=ctx.draft.header;
  if(kind==='clients')return state.boot.clients.filter(c=>c.active||c.id===h.client_id).flatMap(c=>{
    const label=draftClientLabel(c),code=c.code.startsWith('C-')&&c.code.length===38?'':c.code;
    return [{id:c.id,client:c,label,meta:code},...(c.active?c.deliveries??[]:[]).filter(d=>d.active&&d.alias).map(delivery=>({
      id:'delivery:'+delivery.id,alias:delivery.alias,client:c,delivery,label:delivery.is_client&&shortName(delivery)===delivery.name?label:label+' → '+shortName(delivery),
      meta:'通称 '+delivery.alias,aliasOnly:true
    }))];
  });
  if(kind==='deliveries'){
    const choices=(state.boot.clients.find(c=>c.id===h.client_id)?.deliveries||[]).filter(d=>d.active).map(d=>({...d,label:shortName(d),meta:d.alias?'通称 '+d.alias:''}));
    const saved=savedDraftDelivery(ctx.draft);
    if(saved&&!matchingDelivery(choices,saved))choices.unshift({id:'__saved__',label:'保存済み：'+orderDeliveryName(saved)});
    return choices;
  }
  return clientProducts(h.client_id).map(p=>({...p,label:shortName(p),meta:[categoryName(p.department),p.specification,p.code,productPackingLabel(p)].filter(Boolean).join(' / ')}));
}
function closeDraftChoices(picker=openDraftPicker){
  if(!picker||picker!==openDraftPicker)return;
  openDraftPicker=null;
  if(picker.menu.matches(':popover-open'))picker.menu.hidePopover();
  picker.input.setAttribute('aria-expanded','false');
  picker.search.removeAttribute('aria-activedescendant');
}
function placeDraftChoices(){
  if(!openDraftPicker)return;
  const {input,menu}=openDraftPicker;
  if(!input.isConnected){closeDraftChoices();return;}
  const rect=input.getBoundingClientRect(),wrap=input.closest('.table-wrap')?.getBoundingClientRect();
  const viewport=window.visualViewport,x=viewport?.offsetLeft??0,y=viewport?.offsetTop??0;
  const width=viewport?.width??innerWidth,height=viewport?.height??innerHeight;
  if(rect.top>=y+height||rect.bottom<=y||rect.right<=Math.max(x,wrap?.left??x)||rect.left>=Math.min(x+width,wrap?.right??x+width)){
    closeDraftChoices();
    return;
  }
  const gutter=8,gap=4;
  const below=y+height-rect.bottom-gutter-gap,above=rect.top-y-gutter-gap;
  const up=below<200&&above>below;
  const menuWidth=Math.min(Math.max(rect.width,220),width-2*gutter);
  Object.assign(menu.style,{
    width:menuWidth+'px',left:Math.min(Math.max(rect.left,x+gutter),x+width-menuWidth-gutter)+'px',
    top:up?'auto':rect.bottom+gap+'px',bottom:up?innerHeight-rect.top+gap+'px':'auto',
    maxHeight:Math.min(320,Math.max(40,up?above:below))+'px'
  });
}
function showDraftChoices(picker){
  const {input,menu,search,list,kind,ctx}=picker;
  if(input.disabled)return;
  if(openDraftPicker!==picker)closeDraftChoices();
  openDraftPicker=picker;
  const query=search.value===search.defaultValue?'':search.value;
  const key=aliasKey(query);
  const matches=pickerChoices(picker).filter(choice=>choice.aliasOnly
    ?key&&matchesOrderChoice(query,[choice.alias])
    :matchesOrderChoice(query,[choice.label,choice.meta,choice.name]));
  const choices=[...matches];
  if(input.dataset.choiceId&&!query.trim())choices.push({id:'',label:'選択を解除'});
  const canAdd=kind==='clients'||(kind==='deliveries'&&state.boot.clients.some(c=>c.id===ctx.draft.header.client_id&&c.active));
  if(canAdd)choices.push({id:'',add:true,label:entryMasterLabels[kind]+'を新規追加'});
  list.innerHTML=(matches.length?'':'<div class="draft-choice-empty" role="status">該当する候補はありません</div>')
    +choices.map(({id,label,meta,add,alias},index)=>`<div id="${menu.id}-${index}" role="option" aria-selected="false"
      data-choice-value="${esc(id)}"${add?' data-add-choice':''}${key&&aliasKey(alias)===key?' data-exact-alias':''}><strong>${esc(label)}</strong>${meta?`<small>${esc(meta)}</small>`:''}</div>`).join('');
  search.removeAttribute('aria-activedescendant');
  input.setAttribute('aria-expanded','true');
  if(!menu.matches(':popover-open'))menu.showPopover();
  menu.scrollTop=0;
  placeDraftChoices();
}
function selectEntryMaster(picker,id){
  const {kind,ctx,input,newItem}=picker,h=ctx.draft.header;
  const choice=id?pickerChoices(picker).find(row=>row.id===id):null;
  if(id&&!choice)throw new Error('候補が変更されました。選択し直してください。');
  if(kind==='clients'){
    setDraftClient(ctx.draft,choice?.client??choice);
    if(choice?.delivery)setDelivery(h,choice.delivery);
  }else if(kind==='deliveries'){
    if(id==='__saved__'){
      const saved=savedDraftDelivery(ctx.draft);
      for(const key of ['delivery_id','delivery_name','delivery_address','delivery_phone'])h[key]=saved[key]||'';
    }else setDelivery(h,choice);
  }else{
    const item=newItem??ctx.draft.items.find(item=>item.id===input.dataset.product);
    item.product_id=id;
    if(!ctx.draft.items.includes(item))ctx.draft.items.push(item);
  }
  ctx.markDirty();
  if(entryPicker===picker){
    state.actionDirty=false;entryPicker=null;$('action-dialog').close();
  }
  renderDraft(ctx.target);
  $(input?.id??draftChoiceId(ctx.target,'products',newItem.id))?.focus({preventScroll:true});
}
function useDraftChoice(picker,option){
  if(option.hasAttribute('data-add-choice')){
    entryPicker=picker;
    closeDraftChoices();
    entryMasterDialog();
    return;
  }
  try{selectEntryMaster(picker,option.dataset.choiceValue);}
  catch(error){showError(picker.ctx.error,error);}
}
function bindDraftChoices(root){
  const ctx=draftContext(root);
  for(const input of root.querySelectorAll('[data-draft-choice]')){
    const menu=$(input.getAttribute('aria-controls'));
    const search=menu.querySelector('input[type="search"]')??input;
    const list=menu.querySelector('[role="listbox"]')??menu;
    const product=search!==input;
    const picker={input,menu,search,list,kind:input.dataset.draftChoice,ctx};
    function open(){
      if(openDraftPicker===picker)return;
      if(product)search.value='';
      else if(input.value===input.defaultValue)input.select();
      showDraftChoices(picker);
      if(product)search.focus({preventScroll:true});
    }
    const closeOnBlur=event=>{
      if(event.relatedTarget!==input&&!menu.contains(event.relatedTarget))closeDraftChoices(picker);
    };
    input.addEventListener('focus',()=>{if(!product&&input.value===input.defaultValue)input.select();});
    input.addEventListener('click',open);
    input.addEventListener('blur',closeOnBlur);
    if(product){
      search.addEventListener('blur',closeOnBlur);
      input.addEventListener('keydown',event=>{
        if(['ArrowDown','ArrowUp','Enter',' '].includes(event.key)){
          event.preventDefault();open();
        }
      });
    }
    search.addEventListener('input',()=>{
      if(!product)input.setAttribute('aria-invalid',String(input.value!==input.defaultValue));
      showDraftChoices(picker);
    });
    search.addEventListener('keydown',event=>{
      if(event.isComposing||event.keyCode===229)return;
      if(event.key==='Escape'){
        if(openDraftPicker!==picker&&search.value===search.defaultValue)return;
        event.preventDefault();event.stopPropagation();
        search.value=search.defaultValue;input.removeAttribute('aria-invalid');
        closeDraftChoices(picker);
        if(product)input.focus({preventScroll:true});
      }else if(['ArrowDown','ArrowUp','Enter'].includes(event.key)){
        event.preventDefault();
        const wasOpen=openDraftPicker===picker;
        if(!wasOpen)showDraftChoices(picker);
        const choices=[...menu.querySelectorAll('[role="option"]')];
        const active=choices.findIndex(option=>option.id===search.getAttribute('aria-activedescendant'));
        if(event.key==='Enter'){
          const matches=choices.filter(option=>option.dataset.choiceValue);
          const exact=matches.filter(option=>option.hasAttribute('data-exact-alias'));
          const choice=choices[active]??(exact.length===1?exact[0]:matches.length===1?matches[0]:null);
          if(wasOpen&&choice)useDraftChoice(picker,choice);
        }else if(choices.length){
          const next=event.key==='ArrowDown'?Math.min(active+1,choices.length-1):active<0?choices.length-1:Math.max(active-1,0);
          choices[active]?.setAttribute('aria-selected','false');
          choices[next].setAttribute('aria-selected','true');
          search.setAttribute('aria-activedescendant',choices[next].id);
          choices[next].scrollIntoView({block:'nearest'});
        }
      }
    });
    menu.addEventListener('pointerdown',event=>{if(event.target.closest('[role="option"]'))event.preventDefault();});
    menu.addEventListener('click',event=>{
      const option=event.target.closest('[role="option"]');
      if(option)useDraftChoice(picker,option);
    });
  }
}
function openEntryProduct(trigger){
  const ctx=draftContext(trigger),{draft}=ctx;
  if(!state.boot.clients.some(client=>client.id===draft.header.client_id&&client.active))return;
  const empty=draft.items.find(item=>!item.product_id);
  if(!empty&&draft.items.length>=100)return;
  closeDraftChoices();
  entryPicker={kind:'products',ctx,newItem:empty??newDraftItem(),trigger};
  actionDialog('商品を追加',`<div class="form-grid">
    <label>カテゴリ<select id="entry-product-category">${options(categoryOptions(),'')}</select></label>
    <label>商品名で絞り込み<input id="entry-product-search" type="search" disabled></label>
    <label class="full">商品名<select id="entry-product-name" disabled></select></label>
    </div>
    <section id="entry-product-detail" aria-label="商品情報" hidden></section>
    <div class="dialog-actions">${button('close-action','戻る','left','secondary left')}
    ${button('select-entry-product','明細に追加','plus','primary','disabled')}</div>`);
  renderEntryProducts();
  $('entry-product-category').focus();
}
function renderEntryProducts(){
  const client=state.boot.clients.find(row=>row.id===entryPicker.ctx.draft.header.client_id);
  const category=$('entry-product-category').value;
  const search=$('entry-product-search'),select=$('entry-product-name');
  search.disabled=!category;
  const products=state.boot.products.filter(p=>p.department===category&&p.active&&!p.archived_at&&client?.product_active?.[p.id]!==false)
    .sort((a,b)=>productNameCollator.compare(shortName(a),shortName(b))||compareProductNames(a,b));
  const counts=new Map();
  for(const product of products)counts.set(shortName(product),(counts.get(shortName(product))??0)+1);
  const choices=products.filter(p=>matchesOrderChoice(search.value,[shortName(p),p.name])).map(p=>({
    id:p.id,
    name:counts.get(shortName(p))===1?shortName(p):[shortName(p),productPhotoEdition(p),p.specification,productPackingLabel(p),p.code].filter(Boolean).join(' / ')
  }));
  select.innerHTML=options(choices,select.value,!category?'先にカテゴリを選択':choices.length?'選択してください':'該当する商品はありません');
  select.disabled=!choices.length;
  renderEntryProductDetail();
}
function renderEntryProductDetail(){
  const selected=$('entry-product-name').value;
  const product=state.boot.products.find(p=>p.id===selected);
  const detail=$('entry-product-detail');
  $('action-body').querySelector('[data-action="select-entry-product"]').disabled=!product;
  unobserveProductPhotos(detail);
  detail.hidden=!product;
  if(!product){detail.replaceChildren();return;}
  const photos=productPhotoThumbnails(product,productPhotoSlots(product),'master-edit-photo');
  detail.innerHTML=`<dl class="definition-grid">
    ${definition('規格',product.specification)}${definition('JANコード',product.code)}
    ${definition('入数',product.pack_size==null?'':number(product.pack_size)+' 個')}
    ${definition('荷姿',product.case_format)}${definition('1個口にまとめるケース数',parcelPackingLabel(product))}
    ${definition('集計単位',state.boot.product_units?.find(unit=>unit.id===product.measure_unit_id)?.name)}
    ${productListNotes(product)?definition('備考',productListNotes(product),true):''}
    </dl>${photos?`<div class="master-edit-photos">${photos}</div>`:''}`;
  observeProductPhotos(detail);
}
async function useEntryProduct(){
  const picker=entryPicker;
  if(picker?.kind!=='products')return;
  const id=$('entry-product-name').value;
  if(!id)return;
  await busy($('action-dialog'),async()=>{
    state.boot=await rpc('orders_create_entry_master',{p_kind:'products',p_id:id,p_data:{client_id:picker.ctx.draft.header.client_id}});
    state.version=state.boot.version;
    selectEntryMaster(picker,id);
  },'action-error');
}
function entryMasterDialog(){
  const {kind,input}=entryPicker,label=entryMasterLabels[kind];
  const name=(input&&input.value!==input.defaultValue?input.value:'').trim();
  const fields=field(kind==='clients'?'取引先名':'納品先名','name',name,'text','required maxlength="160"')
    +(kind==='clients'?clientDeliveryEditor({name},true):aliasField('納品先の通称','alias',''));
  actionDialog(label+'を新規追加',`<form id="entry-master-form" data-kind="${kind}" data-id="${crypto.randomUUID()}"><div class="form-grid">${fields}</div><div class="dialog-actions">${button('close-action','検索に戻る','left','secondary left')}<button class="primary" type="submit">${icon('save')}追加して選択</button></div></form>`);
  if(kind==='clients')updateDeliverySummary();
  $('entry-master-form').elements.name.focus();
}
const productPhotoSlots=product=>[product.has_photo?1:0,product.has_photo_2?2:0].filter(Boolean);
const productPhotoRotation=(product,slot)=>(slot===2?product.photo_rotation_2:product.photo_rotation)??0;
const loadProductPhoto=(id,slot)=>rpc(slot===2?'orders_product_photo_two':'orders_product_photo',{p_product_id:id});
const stockMaterialBases={unit:'商品1個あたり',case:'1ケースあたり（段ボール）',outer_box:'大箱1個あたり'};
function stockMaterialRow(rule={}){
  const choices=stockMaterials.filter(material=>material.is_active||material.id===rule.material_id)
    .map(material=>({id:material.id,name:`${material.material_name} / ${material.supplier_name}（${material.unit_name}）${material.is_active?'':'［無効］'}`}));
  if(rule.material_id&&!choices.some(material=>material.id===rule.material_id))
    choices.push({id:rule.material_id,name:'登録済みの資材'});
  return `<div class="stock-material-rule">
    <label>用途<select data-stock-basis>${options(Object.entries(stockMaterialBases).map(([id,name])=>({id,name})),rule.basis||'unit','')}</select></label>
    <label>資材<select data-stock-material>${options(choices,rule.material_id)}</select></label>
    <label>使用数量<input type="number" min="0.001" max="999999999.999" step="0.001" data-stock-quantity value="${esc(rule.quantity??1)}"></label>
    <button type="button" class="icon-button" data-action="remove-stock-material" aria-label="資材を削除">${icon('trash')}</button>
  </div>`;
}
function stockMaterialFields(record){
  return `<fieldset class="full stock-material-rules"><legend>出荷で使用する資材</legend>
    <p class="muted">資材ごとに使用数量を設定します。大箱はまとめ方が「大箱」の出荷で計上します。</p>
    <div class="stock-material-rows">${(record.stock_materials||[]).map(stockMaterialRow).join('')}</div>
    ${button('add-stock-material','資材を追加','plus')}</fieldset>`;
}
function productFields(record){
  const suggested=record.measure_unit_id??suggestProductUnit(record.name,record.specification);
  return `<label>カテゴリ<select aria-label="カテゴリ" name="department">${options(categoryOptions(),record.department)}</select></label>
    ${field('商品名','name',record.name,'text','required maxlength="160"')}
    ${field('略称','short_name',record.short_name??record.name,'text','maxlength="160" placeholder="空欄なら商品名を使用"')}
    ${field('規格','specification',record.specification,'text','maxlength="200"')}
    <label>出荷集計の単位<select name="measure_unit_id" aria-label="出荷集計の単位" ${record.measure_unit_id?'data-suggest-locked="1"':''}>${options(state.boot.product_units??[],suggested,'未設定')}</select></label>
    ${field('入数','pack_size',record.pack_size??'','text','inputmode="numeric" maxlength="6"')}
    ${field('1個口にまとめるケース数','parcel_case_limit',record.parcel_case_limit??'','text','inputmode="numeric" maxlength="6"'+(record.packing_method==='single'?' readonly':''))}
    <label>まとめ方<select name="packing_method" aria-label="まとめ方">${options(Object.entries(packingMethods).map(([id,name])=>({id,name})),record.packing_method,'未選択')}</select></label>

    ${field('JANコード','code',record.code,'text','maxlength="40" inputmode="numeric"')}
    <div id="jan-warning" class="warning full" role="status" hidden></div>
    <label class="full">備考<textarea name="notes" maxlength="2000">${esc(record.notes||'')}</textarea></label>`;
}
function suggestProductUnit(name,specification){
  const match=(String(name??'')+' '+String(specification??'')).normalize('NFKC').match(/\d+(?:\.\d+)?\s*(kg|g|個|本|袋|箱|玉|枚|俵|粒)/i);
  return state.boot.product_units?.find(unit=>unit.name.toLowerCase()===match?.[1]?.toLowerCase())?.id??'';
}

const productPhotoObserver=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries){
    if(!target.isConnected){productPhotoObserver.unobserve(target);continue;}
    if(!isIntersecting||!target.getClientRects().length)continue;
    productPhotoObserver.unobserve(target);
    loadProductPhoto(target.dataset.id,Number(target.dataset.photoSlot)).then(data=>{
      if(!data)throw new Error('商品写真がありません。');
      if(!target.isConnected)return;
      const img=target.querySelector('img');
      img.src='data:image/jpeg;base64,'+data;
      return img.decode().then(()=>{img.hidden=false;target.querySelector('span').hidden=true;});
    }).catch(()=>{target.querySelector('span').textContent='写真を開く';});
  }
});
function observeProductPhotos(root){
  root.querySelectorAll('[data-product-thumbnail]').forEach(button=>{
    if(!button.querySelector('img').hasAttribute('src'))productPhotoObserver.observe(button);
  });
}
function unobserveProductPhotos(root){
  root?.querySelectorAll('[data-product-thumbnail]').forEach(button=>productPhotoObserver.unobserve(button));
}
function productPhotoThumbnails(product,slots,style){
  return slots.map(slot=>`<button type="button" class="product-thumbnail ${style}" data-product-thumbnail data-action="product-photo"
    data-id="${esc(product.id)}" data-photo-slot="${slot}" data-photo-digest="${esc((slot===2?product.photo_digest_2:product.photo_digest)||'')}" aria-label="${esc(state.view==='master'?product.name:shortName(product))}の写真${slots.length>1||slot===2?slot:''}を拡大">
    <span>写真を読み込み中…</span><img data-rotation="${productPhotoRotation(product,slot)}" alt="" hidden></button>`).join('');
}
function lineProductWithPhotos(product,name){
  const slots=product?productPhotoSlots(product):[];
  if(!slots.length)return `<span class="order-line-name">${name}</span>`;
  return `<div class="order-line-product">
    <div class="order-line-photos">${productPhotoThumbnails(product,slots,'order-line-photo')}</div>
    <span class="order-line-name">${name}</span>
  </div>`;
}
function orderProductPhotos(product){
  if(!product)return '';
  const slots=productPhotoSlots(product);
  return slots.length?`<div class="order-product-photos">${productPhotoThumbnails(product,slots,'order-product-photo')}</div>`:'';
}
function clientShippingSupplement(instructions='',carrierId){
  const carrier=state.boot.carriers.find(row=>row.id===carrierId)?.name.trim();
  const text=instructions.trimStart();
  if(!carrier||!text.startsWith(carrier))return instructions;
  const rest=text.slice(carrier.length);
  if(!rest.trim())return '';
  if(!/^[\s(（:：、,，/／]/u.test(rest))return instructions;
  return rest.replace(/^\s*(?:[:：、,，/／]\s*)?/u,'');
}
function clientProductCard(product,packing={},active=true){
  const carriers=state.boot.carriers.filter(c=>c.active||c.id===packing.carrier_id);
  const packingField=(label,name,value=packing[name]??'')=>`<label class="client-card-row"><span class="client-card-label">${label}</span><textarea name="${name}" aria-label="${esc(label)}" data-packing-field rows="2" maxlength="2000">
${esc(value)}</textarea></label>`;
  const countRow=(label,value)=>`<div class="client-card-row"><span class="client-card-label">${label}</span><span class="client-card-value">${esc(value||'—')}</span></div>`;
  const slots=productPhotoSlots(product);
  const photos=productPhotoThumbnails(product,slots,'client-card-photo');
  return `<article class="client-product-card" data-client-product="${product.id}" aria-labelledby="client-card-${product.id}">
    <input type="hidden" name="product_ids" value="${product.id}">
    <div class="client-card-photo-cell${slots.length>1?' two-photos':''}">${photos||'<div class="client-card-photo">写真なし</div>'}</div>
    <div class="client-card-sheet">
      <div class="client-card-row">
        <span class="client-card-label">商品名</span>
        <div class="client-card-value client-card-name">
          <div><h4 id="client-card-${product.id}">${esc(product.name)}${product.active?'':'（無効）'}</h4>
            <small>${esc([product.code,departments[product.department],product.photo_edition,product.specification].filter(Boolean).join(' / '))}</small></div>
          <div class="client-card-actions">
            <label class="client-product-status">取扱状態<select name="linked_product_active" aria-label="取扱状態">
              <option value="true" ${active?'selected':''}>有効</option>
              <option value="false" ${active?'':'selected'}>無効</option>
            </select></label>
            ${button('edit-client-product','商品を編集','edit','secondary',`aria-label="${esc(product.name)}の商品を編集"`)}
            ${button('unlink-client-product','削除','trash','secondary',`aria-label="${esc(product.name)}の紐付けを削除"`)}
          </div>
        </div>
      </div>
      ${countRow('入数（個）',product.pack_size==null?'':number(product.pack_size))}
      ${countRow('1個口の上限',parcelPackingLabel(product))}
      ${packingField('納品書','delivery_slip')}
      <label class="client-card-row"><span class="client-card-label">配送業者</span><select aria-label="配送業者" name="carrier_id" data-packing-field>${options(carriers,packing.carrier_id,'未設定')}</select></label>
      ${packingField('配送方法の補足','shipping_instructions',clientShippingSupplement(packing.shipping_instructions??'',packing.carrier_id))}
      ${packingField('注意事項','handling_notes')}
    </div>
  </article>`;
}

function matchesCatalogProduct(query,p){
  return matchesOrderChoice(query,[p.name,p.code,p.specification,p.photo_edition,categoryName(p.department),productPackingLabel(p)]);
}
function renderClientProductPicker(){
  const list=$('client-product-list');
  const linked=new Set([...list.querySelectorAll('[data-client-product]:not([hidden])')].map(row=>row.dataset.clientProduct));
  $('client-product-empty').hidden=linked.size>0;
  if($('client-product-picker').hidden)return;
  const query=$('client-product-query').value;
  const choices=state.boot.products.filter(p=>p.active&&!p.archived_at&&!linked.has(p.id)&&matchesCatalogProduct(query,p))
    .sort(compareProductNames);
  $('client-product-results').innerHTML=choices.slice(0,50).map(p=>{
    const label=[p.name,p.photo_edition,p.specification,productPackingLabel(p),p.code].filter(Boolean).join(' / ');
    return button('link-client-product',label,'plus','secondary',`data-id="${p.id}"`);
  }).join('')||'<p class="muted">該当する商品はありません。</p>';
  $('client-product-result-count').textContent=choices.length>50?`${number(choices.length)}件のうち先頭50件を表示。検索で絞り込めます。`:'';
}

function releaseProductImport(){
  for(const url of importPhotoUrls.values())URL.revokeObjectURL(url);
  importPhotoUrls.clear();
  productImport=null;
}

function importPhotoUrl(digest){
  if(!importPhotoUrls.has(digest)){
    const data=Uint8Array.from(atob(productImport.photos[digest]),char=>char.charCodeAt(0));
    importPhotoUrls.set(digest,URL.createObjectURL(new Blob([data],{type:'image/jpeg'})));
  }
  return importPhotoUrls.get(digest);
}

function showProductImport(){
  if(!capabilities().canMaster)return;
  actionDialog('梱包早見表から商品を取り込む',`<p>梱包早見表から作成した取込用JSONを選んでください。</p>
    <label>取込ファイル<input type="file" id="packing-import-file" accept=".json,application/json"></label>`);
}

async function loadProductImport(file){
  if(!file)return;
  await busy($('action-dialog'),async()=>{
    if(file.size>50_000_000)throw new Error('取込ファイルは50 MB以内で選択してください。');
    const parsed=JSON.parse(await file.text());
    const hash=/^[a-f0-9]{64}$/;
    const base64=/^[A-Za-z0-9+/]+={0,2}$/;
    if(parsed?.version!==1||!Array.isArray(parsed.products)||parsed.products.length>2000||!parsed.photos||typeof parsed.photos!=='object'
      ||Object.entries(parsed.photos).some(([key,value])=>!hash.test(key)||typeof value!=='string'||value.length>1000000||!base64.test(value))
      ||parsed.products.some(row=>!row||!hash.test(row.key)||typeof row.name!=='string'||!row.name.trim()||row.name.length>160
        ||(row.photo!==null&&(!hash.test(row.photo)||!Object.hasOwn(parsed.photos,row.photo)))
        ||(row.photo_2!=null&&(!hash.test(row.photo_2)||!Object.hasOwn(parsed.photos,row.photo_2)))
        ||(row.photo_edition!=null&&!['新','旧'].includes(row.photo_edition))
        ||(row.pack_size!=null&&(!Number.isInteger(row.pack_size)||row.pack_size<1||row.pack_size>999999))
        ||(row.parcel_case_limit!=null&&(!Number.isInteger(row.parcel_case_limit)||row.parcel_case_limit<1||row.parcel_case_limit>999999))
        ||(row.parcel_case_limit_candidates!==undefined&&(!Array.isArray(row.parcel_case_limit_candidates)
          ||row.parcel_case_limit_candidates.some(limit=>!Number.isInteger(limit)||limit<1||limit>999999)))
        ||(row.case_format!==undefined&&(typeof row.case_format!=='string'||row.case_format.length>200))
        ||(row.legacy_keys!==undefined&&(!Array.isArray(row.legacy_keys)||row.legacy_keys.some(key=>typeof key!=='string'||!hash.test(key))))
        ||!Array.isArray(row.sources)||!row.sources.every(source=>typeof source==='string')
      )
      ||new Set(parsed.products.map(row=>row.key)).size!==parsed.products.length)throw new Error('梱包早見表の取込ファイル形式を確認してください。');
    releaseProductImport();
    productImport=parsed;
    renderProductImport();
  },'action-error');
}

function pendingProductImports(currentProducts){
  const registered=new Set(currentProducts.map(item=>item.import_key));
  return productImport.products.filter(row=>!registered.has(row.key)&&!(row.legacy_keys||[]).some(key=>registered.has(key))).sort(compareProductNames);
}

function renderProductImport(){
  const currentProducts=state.boot.products.filter(item=>!item.archived_at);
  const existingNames=new Set(currentProducts.map(item=>productNameKey(item.name)));
  const rows=pendingProductImports(currentProducts);
  actionDialog('商品取込プレビュー',`<p>取込済み ${productImport.products.length-rows.length}件、未登録候補 ${rows.length}件。商品は「${esc(categoryName('unclassified')??'未分類')}」で登録されます。</p>
    <form id="packing-import-form">
      ${tableRegion('商品の取込候補','packing-import-wrap')}<table class="packing-import-table">
        <thead><tr><th>登録</th><th>写真</th><th>商品名</th><th>入数</th><th>1個口の上限</th><th>確認事項</th></tr></thead>
        <tbody>${rows.map(row=>{
          const issues=[];
          if(row.photo_edition)issues.push(row.photo_edition);
          if(!row.photo)issues.push('写真を特定できません');
          if(existingNames.has(productNameKey(row.name)))issues.push('同名の商品が登録済み');
          if(row.parcel_case_limit_candidates?.length>1)issues.push('1個口の上限に複数の記載があります');
          return `<tr><td><input type="checkbox" name="products" value="${row.key}" aria-label="${esc(row.name)}を登録"></td>
            <td><div class="product-photo-buttons">${[row.photo,row.photo_2].map((photo,i)=>photo?`<button type="button" class="secondary packing-thumb" data-action="import-product-photo" data-photo="${photo}" aria-label="${esc(row.name)}の取込写真${row.photo_2?i+1:''}を表示"><img loading="lazy" src="${importPhotoUrl(photo)}" alt=""></button>`:'').join('')||'—'}</div></td>
            <td>${esc(row.name)}</td><td>${row.pack_size==null?'—':number(row.pack_size)}</td>
            <td>${row.parcel_case_limit==null?'—':number(row.parcel_case_limit)+'ケース'}</td>
            <td>${esc(issues.join('、'))}<details><summary>早見表の参照元（${row.sources.length}件）</summary><small>${esc(row.sources.join('、'))}</small></details></td></tr>`;
        }).join('')}</tbody></table></div>
      <p id="packing-import-progress" role="status" hidden></p>
      <div class="dialog-actions">${button('close-action','閉じる','close')}
        <button class="secondary" type="submit" value="selected" ${rows.length?'':'disabled'}>${icon('save')}選択した商品を登録</button>
        <button class="primary" type="submit" value="all" ${rows.length?'':'disabled'}>${icon('save')}未登録を一括取込</button>
      </div>
    </form>`);
}

async function saveProductImport(form,all){
  const keys=new Set(new FormData(form).getAll('products'));
  const pending=pendingProductImports(state.boot.products.filter(item=>!item.archived_at));
  const selected=all?pending:pending.filter(row=>keys.has(row.key));
  if(!selected.length)return showError('action-error',new Error(all?'未登録の商品はありません。':'登録する商品を選択してください。'));
  if(all&&!confirm(`未登録の${selected.length}件を一括で取り込みますか？`))return;
  await busy($('action-dialog'),async()=>{
    const progress=$('packing-import-progress');
    progress.hidden=false;
    let added=0,processed=0,batch=[],batchBytes=0;
    const failed=[];
    const names=new Map(selected.map(row=>[row.key,row.name]));
    const encoder=new TextEncoder();
    const sendBatch=async()=>{
      progress.textContent=`取込処理中 ${processed} / ${selected.length}件`;
      const result=await rpc('orders_import_products',{p_rows:batch});
      added+=result.added;
      processed+=batch.length;
      for(const failure of result.failures)failed.push(`${names.get(failure.key)}：${failure.message}`);
      batch=[];
      batchBytes=0;
    };
    try {
      for(const row of selected){
        const request={key:row.key,data:{name:row.name,photo_edition:row.photo_edition??null,
          pack_size:row.pack_size??null,case_format:row.case_format??'',
          parcel_case_limit:row.parcel_case_limit??null,legacy_keys:row.legacy_keys||[]},
          photo:row.photo?productImport.photos[row.photo]:null};
        if(row.photo_2)request.data.photo_data_2=productImport.photos[row.photo_2];
        const bytes=encoder.encode(JSON.stringify(request)).length;
        if(batch.length&&(batch.length===20||batchBytes+bytes>1_500_000))await sendBatch();
        batch.push(request);
        batchBytes+=bytes;
      }
      if(batch.length)await sendBatch();
    } catch(error) {
      failed.push(`取込を中断しました。 ${error.message}`);
    }
    await bootstrap();
    renderMaster();
    renderProductImport();
    notice(`${added}件の商品を登録しました。`);
    if(failed.length)showError('action-error',new Error(failed.join(' ／ ')));
  },'action-error');
}

let clientImportRows=[];

function showClientImport(){
  clientImportRows=[];
  actionDialog('梱包早見表から取引先を取り込む',`<label>取引先取込用JSON<input id="client-import-file" type="file" accept=".json,application/json"></label>`);
}

async function loadClientImport(file){
  if(!file)return;
  await busy($('action-dialog'),async()=>{
    if(file.size>5_000_000)throw new Error('取引先の取込ファイルは5 MB以内で選択してください。');
    const data=JSON.parse(await file.text());
    const validText=(value,limit)=>typeof value==='string'&&value.length<=limit;
    if(data?.kind!=='orders-clients'||data.version!==1||!Array.isArray(data.clients)||data.clients.length>2000||
       data.clients.some(row=>!row||!validText(row.name,160)||!row.name.trim()||!Array.isArray(row.products)||row.products.length>500||
         row.products.some(p=>!p||typeof p.product_key!=='string'||!(/^[0-9a-f]{64}$/).test(p.product_key)||
           (p.carrier_name!=null&&!validText(p.carrier_name,160))||
           ['delivery_slip','shipping_instructions','handling_notes'].some(key=>!validText(p[key],2000))))){
      throw new Error('取引先取込用JSONを選択してください。');
    }
    clientImportRows=data.clients;
    const registered=new Set(state.boot.products.filter(p=>p.active&&!p.archived_at).map(p=>p.import_key));
    actionDialog('取引先取込プレビュー',`<p>取引先 ${number(clientImportRows.length)}件。登録済みの商品と紐付け、既存の設定を保持します。</p>
      <form id="client-import-form">
      ${tableRegion('取引先の取込候補','packing-import-wrap')}<table><thead><tr><th>取引先名</th><th>取扱商品</th><th>未照合の商品</th></tr></thead><tbody>
      ${clientImportRows.map(row=>`<tr><td>${esc(row.name)}</td><td>${number(row.products.length)}</td><td>${number(row.products.filter(p=>!registered.has(p.product_key)).length)}</td></tr>`).join('')}</tbody></table></div>
      <p id="client-import-progress" role="status" hidden></p>
      <div class="dialog-actions">${button('close-action','閉じる','close')}
      <button class="primary" type="submit" ${clientImportRows.length?'':'disabled'}>${icon('save')}取引先を一括取込</button></div>
      </form>`);
  },'action-error');
}

async function saveClientImport(){
  if(!clientImportRows.length||!confirm(`取引先${number(clientImportRows.length)}件と取扱商品を取り込みますか？`))return;
  await busy($('action-dialog'),async()=>{
    const progress=$('client-import-progress');
    progress.hidden=false;
    let added=0,links=0,missing=0;
    const failures=[];
    try{
      for(let offset=0;offset<clientImportRows.length;offset+=10){
        progress.textContent=`取込処理中 ${offset} / ${clientImportRows.length}件`;
        const result=await rpc('orders_import_clients',{p_rows:clientImportRows.slice(offset,offset+10)});
        added+=result.added;
        links+=result.links;
        missing+=result.missing;
        failures.push(...result.failures.map(row=>`${row.name}：${row.message}`));
      }
    }catch(error){failures.push(`取込を中断しました。 ${error.message}`);}
    await bootstrap();
    renderMaster();
    const message=`取引先 ${number(added)}件を追加、取扱商品 ${number(links)}件を登録しました。${missing?` 商品を照合できなかった取扱商品が ${number(missing)}件あります。`:''}`;
    notice(message,false,!!missing||failures.length>0);
    if(failures.length)showError('action-error',new Error(failures.join(' ／ ')));
    else $('action-dialog').close();
  },'action-error');
}

function showProductImage(url,title,product,slot=1){
  const dialog=$('image-dialog');
  $('image-title').textContent=title;
  const angle=product?productPhotoRotation(product,slot):0;
  const image=`<img class="attachment-preview" src="${url}" alt="${esc(title)}">`;
  const canRotate=!!product&&capabilities().canMaster;
  photoEdit=canRotate?{id:product.id,slot,revision:product.revision,saved:angle,angle}:null;
  dialog.querySelector('.image-body').innerHTML=product?`<div class="product-photo-stage"><img data-rotation="${angle}" src="${url}" alt="${esc(title)}"></div>
    ${canRotate?`<div class="photo-rotation-tools">
      <button type="button" class="secondary" data-action="rotate-photo-left">左へ90°</button>
      <button type="button" class="secondary" data-action="rotate-photo-right">右へ90°</button>
      <button type="button" class="primary" data-action="save-photo-rotation" disabled>向きを保存</button>
    </div><p id="product-photo-error" class="error" role="alert" hidden></p><p id="product-photo-status" role="status" hidden></p>`:''}`:image;
  dialog.showModal();
}

function updatePhotoRotation(){
  const dialog=$('image-dialog');
  dialog.querySelector('.product-photo-stage img').dataset.rotation=photoEdit.angle;
  dialog.querySelector('[data-action="save-photo-rotation"]').disabled=photoEdit.angle===photoEdit.saved;
}

function dispatchConversionLabel(product){
  const {dispatch_grams_per_unit:grams,dispatch_bulbs_per_unit:bulbs}=product;
  return [grams==null?'':`重量 ${number(grams)} g／個`,bulbs==null?'':`玉数 ${number(bulbs)} 玉／個`].filter(Boolean).join(' / ');
}

function productPhotoEdition(product){
  const firstLine=(product.notes??'').split(/\r?\n/,1)[0].trim();
  return product.photo_edition??(/^[新旧]$/.test(firstLine)?firstLine:'');
}
function productListNotes(product){
  const notes=product.notes??'';
  const [firstLine,...rest]=notes.split(/\r?\n/);
  const edition=productPhotoEdition(product);
  return edition&&firstLine.trim()===edition?rest.join('\n'):notes;
}

function groupProductRows(products){
  const identities=new Map();
  for(const product of products){
    const identity=JSON.stringify([productNameKey(product.name),productPhotoEdition(product),product.department,product.code,
      productTextKey(product.specification),product.unit,product.active,product.pack_size??null,productTextKey(product.case_format)]);
    if(!identities.has(identity))identities.set(identity,new Map());
    const groups=identities.get(identity);
    const photo=productPhotoSlots(product).length?JSON.stringify([
      product.has_photo?(product.photo_digest||product.id):null,
      product.has_photo_2?(product.photo_digest_2||product.id):null
    ]):null;
    if(!groups.has(photo))groups.set(photo,[]);
    groups.get(photo).push(product);
  }
  const result=[];
  for(const groups of identities.values()){
    const unpictured=groups.get(null);
    if(unpictured&&groups.size===2){
      groups.delete(null);
      groups.values().next().value.push(...unpictured);
    }
    result.push(...groups.values());
  }
  return result.sort((a,b)=>compareProductNames(a[0],b[0]));
}

function updateMasterRows(){
  const table=$('view').querySelector('table[data-filter-scope]');
  const {filterScope:kind}=table.dataset;
  const columns=masterFilterColumns[kind];
  const filters=Object.entries(state.filters[kind].columns).map(([key,filter])=>
    [columns.findIndex(([column])=>column===key),filter]);
  let visible=0;
  for(const row of table.tBodies[0].rows){
    const values=JSON.parse(row.dataset.columnValues);
    row.hidden=filters.some(([index,filter])=>!values[index].some(value=>
      selectedColumnValue(filter,value)&&columnText(value,filter.text?.trim()||'')));
    if(!row.hidden)visible++;
  }
  const empty=table.parentElement.querySelector('[data-master-list-empty]');
  empty.hidden=visible>0;
  empty.textContent=table.tBodies[0].rows.length||state.masterQuery?`条件に一致する${kind==='products'?'商品':'取引先'}がありません`:'登録がありません';
  updateColumnIndicators();
}
function clientListSummary(first,remaining){
  return remaining>0?`${first} 他${number(remaining)}件`:first;
}
function clientListDisclosure(names,label){
  if(names.length<2)return esc(names[0]??'');
  const summary=clientListSummary(names[0],names.length-1);
  return `<details class="client-list-disclosure">
    <summary aria-label="${esc(label+' '+summary)}">${esc(summary)}</summary>
    <ul>${names.map(name=>`<li>${esc(name)}</li>`).join('')}</ul>
  </details>`;
}
function renderMaster(){
  restoreSidebarTools();
  if($('progress-column-menu').matches(':popover-open'))$('progress-column-menu').hidePopover();
  unobserveProductPhotos($('view'));
  state.load++;
  const kind=state.master,query=state.masterQuery.toLocaleLowerCase();
  const productLabels=ids=>(ids||[]).map(id=>state.boot.products.find(p=>p.id===id)).filter(Boolean).map(p=>p.name);
  const deliveryLabels=r=>(r.deliveries||[]).filter(d=>d.active).map(d=>d.name);
  const productList=kind==='products';
  const productQuery=productList&&productNameKey(query);
  const matches=r=>[r.code,r.name,r.short_name,r.specification,r.pack_size,state.boot.product_units?.find(u=>u.id===r.measure_unit_id)?.name,parcelPackingLabel(r),r.notes,categoryName(r.department)??'未分類',productLabels(r.product_ids).join('、'),deliveryLabels(r).join('、'),...(r.deliveries||[]).filter(d=>d.active).flatMap(d=>[d.alias,d.short_name])].join(' ').toLocaleLowerCase().includes(query)
    ||(productQuery&&productNameKey(r.name).includes(productQuery));
  const rows=state.boot[kind].filter(r=>!r.archived_at);
  if(productList)rows.sort(compareProductNames);
  const groups=(productList?groupProductRows(rows):rows.map(row=>[row])).filter(group=>group.some(matches));
  const filterColumns=masterFilterColumns[kind],tableId=productList?'product':'client';
  const clientsByProduct=new Map();
  if(productList)for(const client of state.boot.clients)for(const productId of client.product_ids||[]){
    const clients=clientsByProduct.get(productId)||[];
    clients.push(client.id);
    clientsByProduct.set(productId,clients);
  }
  const collect=(group,label)=>[...new Set(group.map(label).filter(Boolean))].join('／');
  const values=group=>{
    const [r]=group;
    if(productList)return [categoryName(r.department)??'未分類',r.name,r.specification,
      collect(group,p=>state.boot.product_units?.find(u=>u.id===p.measure_unit_id)?.name)||'未設定',
      r.pack_size==null?'—':number(r.pack_size),collect(group,p=>parcelPackingLabel(p)||'—'),r.code,collect(group,productListNotes)];
    if(kind==='clients')return [r.code,r.name,deliveryLabels(r),productLabels(r.product_ids),r.notes??''];
    return [r.code,r.name];
  };
  const canEdit=capabilities().canMaster;
  const productActions=productList
    ?(state.boot.categories?button('manage-categories','カテゴリ管理','edit'):'')
      +(state.boot.product_units?button('manage-units','単位管理','edit'):'')
      +button('import-products','梱包早見表から取込','plus')
      +button('bulk-delete-products','未使用商品を一括削除','trash','danger',rows.some(p=>p.can_delete)?'':'disabled')
    :kind==='clients'?button('import-clients','梱包早見表から取込','plus'):'';
  $('view').removeAttribute('aria-busy');
  $('view').innerHTML=`<div class="page-heading"><h2>${masterNames[kind]}</h2><div class="row">${filterColumns?button('clear-master-filters','絞り込み解除','reset'):''}${canEdit?productActions+button('new-master','追加','plus','primary'):''}</div></div>
    <form id="master-filter" class="filters"><label class="wide">検索<input type="search" name="q" value="${esc(state.masterQuery)}" placeholder="${kind==='products'?'JANコード・商品名・カテゴリ':kind==='clients'?'取引先名・納品先名・通称・取扱商品・備考':'コード・名称'}"></label><button type="submit" class="primary">${icon('search')}検索</button></form>
    ${tableRegion(masterNames[kind]+'の表')}<table class="master-table ${kind}" ${filterColumns?`id="${tableId}-column-table" data-filter-scope="${kind}"`:''}><thead><tr>${filterColumns?filterColumns.map(([key,label])=>columnHeading(key,label)).join(''):'<th scope="col">コード</th><th scope="col">名称</th><th scope="col">有効</th>'}</tr></thead><tbody>${groups.map(group=>{
      const [r]=group;
      const grouped=group.length>1;
      const action=grouped?'choose-product-record':'edit-master';
      const clientCount=productList?new Set(group.flatMap(product=>clientsByProduct.get(product.id)||[])).size:0;
      const photos=productList?productPhotoThumbnails(r,productPhotoSlots(r),'master-list-photo'):'';
      const edition=productList?productPhotoEdition(r):'';
      const rowValues=values(group),active=r.active?'有効':'無効';
      const conversions=productList?group.map(dispatchConversionLabel):[];
      const missingConversions=conversions.filter(value=>!value).length;
      const recordedConversions=[...new Set(conversions.filter(Boolean))];
      const conversion=[...(missingConversions?['両方未入力']:[]),...(recordedConversions.length?['入力あり']:[])];
      const cells=rowValues.map((value,index)=>{
        const [column,label]=kind==='clients'?clientColumns[index]:[];
        if(column==='deliveries'||column==='products'){
          return `<td class="client-list-cell">${clientListDisclosure(value,label)}</td>`;
        }
        if(column==='notes')return `<td class="note">${esc(value)}</td>`;
        if(index!==1)return `<td>${esc(value)}</td>`;
        const count=grouped?`（${group.length}件）`:'';
        const abbreviations=collect(group,p=>shortName(p)!==p.name?shortName(p):'');
        const name=(canEdit?`<button type="button" class="order-link master-name" aria-label="${esc(value)}を編集${count}">${esc(value)}${count}</button>`:esc(value))
          +(abbreviations?`<small class="master-product-short-name">略称 ${esc(abbreviations)}</small>`:'');
        return `<td>${photos||edition?`<div class="master-product-name">
          ${edition?`<span class="badge product-photo-edition">${esc(edition)}</span>`:''}
          ${photos?`<div class="master-list-photos">${photos}</div>`:''}
          <div>${name}</div></div>`:name}</td>`;
      }).join('');
      const filterValues=filterColumns?esc(JSON.stringify([...rowValues,...(productList?[number(clientCount)+'件',conversion]:[]),active]
        .map(value=>Array.isArray(value)&&value.length?value:[Array.isArray(value)?'':String(value??'')]))):'';
      return `<tr class="${r.active?'':'inactive'}"${filterColumns?` data-column-values="${filterValues}"`:''}${canEdit?` data-action="${action}" data-id="${esc(r.id)}"`:''}>${cells}${productList?`<td class="product-clients-cell">${clientCount?
        button('product-clients',number(clientCount)+'件','search','secondary',`data-id="${esc(r.id)}" aria-label="${esc(r.name)}の取扱取引先 ${number(clientCount)}件"`):'0件'}</td><td>${recordedConversions.map(value=>`<div>${esc(value)}</div>`).join('')}${missingConversions?`<span class="badge missing-conversion">両方未入力${grouped?`（${number(missingConversions)}/${number(group.length)}件）`:''}</span>`:''}</td>`:''}<td>${active}</td></tr>`;
    }).join('')}</tbody></table>${filterColumns?`<div id="${tableId}-list-empty" data-master-list-empty class="empty" hidden></div>`:groups.length?'':'<div class="empty">登録がありません</div>'}</div>`;
  placeSidebarTools();
  if(filterColumns)updateMasterRows();
  if(productList)observeProductPhotos($('view'));
}
function productGroup(id){
  return groupProductRows(state.boot.products.filter(p=>!p.archived_at)).find(rows=>rows.some(p=>p.id===id));
}
function showProductClients(id,selectedClientId){
  const group=productGroup(id);
  if(!group){
    closeAction();
    return;
  }
  const ids=new Set(group.map(product=>product.id));
  const clients=state.boot.clients.filter(client=>client.product_ids?.some(productId=>ids.has(productId)));
  actionDialog('取扱取引先',`<h3>${esc(group[0].name)}</h3>
    ${group.length>1?'<p class="muted">この行にまとまっている商品の取扱先を表示しています。</p>':''}
    ${tableRegion('取扱取引先の表')}<table><thead><tr><th>コード</th><th>取引先名</th></tr></thead><tbody>
    ${clients.map(client=>`<tr><td>${esc(client.code)}</td><td><button type="button" class="order-link" data-action="open-product-client"
      data-id="${esc(client.id)}" data-product-id="${esc(id)}">${esc(client.name)}${client.active?'':'（無効）'}</button></td></tr>`).join('')
      || '<tr><td colspan="2">取扱取引先がありません。</td></tr>'}
    </tbody></table></div><div class="dialog-actions">${button('close-action','閉じる','close')}</div>`);
  if(selectedClientId){
    const selected=$('action-body').querySelector(`[data-action="open-product-client"][data-id="${CSS.escape(selectedClientId)}"]`);
    (selected??$('action-title')).focus();
  }
}
function productClientsBackButton(productId,clientId){
  return button('back-product-clients','取扱取引先に戻る','left','secondary',`data-product-id="${esc(productId)}" data-id="${esc(clientId)}"`);
}
function showClientDetails(client,productId){
  const productIds=new Set(client.product_ids||[]);
  const products=state.boot.products.filter(product=>productIds.has(product.id)&&!product.archived_at).sort(compareProductNames);
  const deliveries=(client.deliveries||[]).filter(delivery=>delivery.active);
  actionDialog('取引先詳細',`<h3>${esc(client.name)}</h3><dl class="definition-grid">
    <div><dt>コード</dt><dd>${esc(client.code||'—')}</dd></div>
    <div><dt>状態</dt><dd>${client.active?'有効':'無効'}</dd></div>
    <div class="full"><dt>納品先</dt><dd>${esc(deliveries.map(delivery=>delivery.name).join('、')||'—')}</dd></div>
    <div class="full"><dt>取扱商品</dt><dd>${esc(products.map(product=>product.name).join('、')||'—')}</dd></div>
    <div class="full"><dt>備考</dt><dd>${esc(client.notes||'—')}</dd></div></dl>
    <div class="dialog-actions">${productClientsBackButton(productId,client.id)}</div>`);
}
async function openClientDetail(id,productId){
  const root=$(productId?'action-dialog':'view');
  await busy(root,async()=>{
    await bootstrap();
    if(state.view!=='master'||state.master!==(productId?'products':'clients'))return;
    const client=state.boot.clients.find(record=>record.id===id);
    if(!client)throw new Error('取引先が見つかりません。');
    if(capabilities().canMaster)masterDialog(id,'clients',productId);
    else if(productId)showClientDetails(client,productId);
    if(productId){
      root.scrollTop=0;
      $('action-title').focus({preventScroll:true});
    }
  },productId?'action-error':undefined);
}
function progressTabFields(tab){
  return `<fieldset class="progress-tab-fields" data-progress-tab-id="${esc(tab.id)}">
    <legend></legend>
    <div class="progress-tab-fields-header">
      ${field('タブ名','tab_name',tab.name,'text','maxlength="60" required')}
      <div class="row">
        <button type="button" class="icon-button" data-action="move-progress-tab" data-direction="up">↑</button>
        <button type="button" class="icon-button" data-action="move-progress-tab" data-direction="down">↓</button>
        ${button('remove-progress-tab','削除','trash','danger')}
      </div>
    </div>
    <div class="progress-tab-categories" role="group" aria-label="表示カテゴリ">
      ${categoryOptions().map(({id,name})=>`<label class="check"><input type="checkbox" name="tab_category" value="${esc(id)}"
        ${tab.categories.includes(id)?'checked':''}><span>${esc(name)}</span></label>`).join('')}
    </div>
  </fieldset>`;
}

function updateProgressTabEditor(form){
  const rows=[...form.querySelectorAll('[data-progress-tab-id]')];
  rows.forEach((row,index)=>{
    const label='タブ '+(index+1);
    row.querySelector('legend').textContent=label;
    for(const [direction,text,disabled] of [['up','上',index===0],['down','下',index===rows.length-1]]){
      const control=row.querySelector(`[data-direction="${direction}"]`);
      control.disabled=disabled;
      control.setAttribute('aria-label',label+'を'+text+'へ移動');
    }
    row.querySelector('[data-action="remove-progress-tab"]').setAttribute('aria-label',label+'を削除');
  });
  form.querySelector('[data-empty-tabs]').hidden=rows.length>0;
}

function renderProgressCategorySettings(){
  restoreSidebarTools();
  unobserveProductPhotos($('view'));
  $('view').innerHTML=`<div class="page-heading"><h2>進捗カテゴリ</h2></div>
    <div id="progress-category-error" class="error" role="alert" hidden></div>
    <form id="progress-tabs-form" data-revision="${state.boot.progress_tabs_revision}">
    <p>「全体」には全カテゴリを表示します。作業場タブには複数のカテゴリを選べます。</p>
    <p class="muted" data-empty-tabs>作業場タブはまだありません。</p>
    <div id="progress-tab-fields">${state.boot.progress_tabs.map(progressTabFields).join('')}</div>
    <div class="row">${button('add-progress-tab','タブを追加','plus')}</div>
    <div class="dialog-actions">${button('cancel-progress-categories','取消','close')}<button class="primary" type="submit">${icon('save')}保存</button></div>
  </form>`;
  updateProgressTabEditor($('progress-tabs-form'));
}

function changeProgressTabEditor(control){
  const form=control.closest('#progress-tabs-form');
  if(!form||!capabilities().canMaster)return;
  const row=control.closest('[data-progress-tab-id]');
  if(control.dataset.action==='add-progress-tab'){
    const fields=$('progress-tab-fields');
    fields.insertAdjacentHTML('beforeend',progressTabFields({id:crypto.randomUUID(),name:'',categories:[]}));
    fields.lastElementChild.querySelector('input[name="tab_name"]').focus();
  }else if(control.dataset.action==='remove-progress-tab'){
    row.remove();
    form.querySelector('[data-action="add-progress-tab"]').focus();
  }else if(control.dataset.direction==='up'){
    row.parentElement.insertBefore(row,row.previousElementSibling);
  }else if(row.nextElementSibling){
    row.parentElement.insertBefore(row.nextElementSibling,row);
  }
  state.progressCategoryDirty=true;
  updateProgressTabEditor(form);
  if(control.dataset.action==='move-progress-tab'&&!control.disabled)control.focus();
  else if(control.dataset.action==='move-progress-tab')row.querySelector('[name="tab_name"]').focus();
}

function categoryDialog(){
  if(!capabilities().canMaster||!state.boot.categories)return;
  actionDialog('カテゴリ管理',`<form id="category-form">
    ${tableRegion('カテゴリの表','category-table')}<table><thead><tr><th>カテゴリ名</th><th>並び順</th></tr></thead><tbody>
    ${state.boot.categories.map((category,index)=>`<tr><td><input aria-label="${esc(category.name)}のカテゴリ名" data-category-id="${esc(category.id)}"
      data-index="${index}" data-revision="${category.revision}" value="${esc(category.name)}" maxlength="60" required></td>
      <td><div class="category-order-actions">
        <button type="button" class="icon-button" data-action="move-category" data-direction="up" aria-label="${esc(category.name)}を上へ" ${index===0?'disabled':''}>↑</button>
        <button type="button" class="icon-button" data-action="move-category" data-direction="down" aria-label="${esc(category.name)}を下へ" ${index===state.boot.categories.length-1?'disabled':''}>↓</button>
      </div></td></tr>`).join('')}
    </tbody></table></div>
    ${field('新しいカテゴリ名','new_category','','text','maxlength="60"')}
    <div class="dialog-actions">${button('close-action','取消','close')}<button class="primary" type="submit">${icon('save')}保存</button></div>
  </form>`);
}
function unitDialog(){
  if(!capabilities().canMaster||!state.boot.product_units)return;
  actionDialog('出荷集計の単位管理',`<form id="unit-form">
    ${tableRegion('出荷集計の単位の表')}<table><thead><tr><th>単位</th><th>並び順</th></tr></thead><tbody>
    ${state.boot.product_units.map((unit,index)=>`<tr><td><input aria-label="${esc(unit.name)}の単位名" data-unit-id="${esc(unit.id)}"
      data-index="${index}" data-revision="${unit.revision}" value="${esc(unit.name)}" maxlength="24" required></td>
      <td><div class="category-order-actions">
        <button type="button" class="icon-button" data-action="move-unit" data-direction="up" aria-label="${esc(unit.name)}を上へ" ${index===0?'disabled':''}>↑</button>
        <button type="button" class="icon-button" data-action="move-unit" data-direction="down" aria-label="${esc(unit.name)}を下へ" ${index===state.boot.product_units.length-1?'disabled':''}>↓</button>
      </div></td></tr>`).join('')}
    </tbody></table></div>
    ${field('新しい単位','new_unit','','text','maxlength="24"')}
    <div class="dialog-actions">${button('close-action','取消','close')}<button class="primary" type="submit">${icon('save')}保存</button></div>
  </form>`);
}
function moveCategory(control){
  const row=control.closest('tr'),body=row.parentElement,up=control.dataset.direction==='up';
  const neighbor=up?row.previousElementSibling:row.nextElementSibling;
  if(!neighbor)return;
  if(up)neighbor.before(row);else neighbor.after(row);
  for(const line of body.rows){
    line.querySelector('[data-direction="up"]').disabled=!line.previousElementSibling;
    line.querySelector('[data-direction="down"]').disabled=!line.nextElementSibling;
  }
  (control.disabled?row.querySelector('button:not(:disabled)'):control)?.focus();
  state.actionDirty=true;
}
function chooseProductRecord(id){
  if(!capabilities().canMaster)return;
  const group=productGroup(id);
  if(!group)return;
  if(group.length===1){masterDialog(group[0].id);return;}
  actionDialog('編集する商品を選択',`<p>この行にまとまっている ${group.length}件の登録から選べます。</p>
    <div class="product-record-choices">${group.map((product,index)=>{
      const name=`${index+1}. ${product.name}`;
      return `<button type="button" class="secondary product-record-choice" data-action="edit-master" data-id="${product.id}"
        aria-label="${esc(name)}" aria-describedby="product-record-${product.id}">
        ${icon('edit')}<span><strong>${esc(name)}</strong><small id="product-record-${product.id}">${product.has_photo?'写真あり':'写真なし'} ／ ${esc(dispatchConversionLabel(product)||'集計数量は両方未入力')}${product.notes?' ／ '+esc(product.notes):''}</small></span>
      </button>`;
    }).join('')}</div>
    <div class="dialog-actions">${button('close-action','閉じる','close')}</div>`);
}

function bulkDeleteProductsDialog(){
  if(!capabilities().canMaster)return;
  const products=state.boot.products.filter(p=>!p.archived_at);
  const targets=products.filter(p=>p.can_delete).map(({id,revision})=>({id,revision}));
  if(!targets.length){notice('削除できる未使用商品はありません。');return;}
  const count=number(targets.length);
  actionDialog('未使用商品を一括削除',`<form id="bulk-delete-products-form">
    <p>検索条件にかかわらず、未使用の商品 <strong>${count}件</strong>とその写真を削除します。</p>
    <p>注文や取引先で使用中の ${number(products.length-targets.length)}件は残ります。削除は元に戻せません。</p>
    <div class="dialog-actions"><button class="secondary" type="button" data-action="close-action" autofocus>取消</button>
    <button class="danger" type="submit">${icon('trash')}${count}件を削除する</button></div>
    </form>`);
  $('bulk-delete-products-form').dataset.targets=JSON.stringify(targets);
}
function deliveryRow(delivery={id:crypto.randomUUID(),name:''}){
  return `<tr data-delivery="${esc(delivery.id)}">
    <td><input type="text" name="destination_name" value="${esc(delivery.name)}" aria-label="納品先名" maxlength="160" required></td>
    <td><input type="text" name="destination_short_name" value="${esc(shortName(delivery))}" aria-label="納品先の略称" maxlength="160" placeholder="空欄なら納品先名を使用"></td>
    <td><input type="text" name="destination_alias" value="${esc(delivery.alias)}" aria-label="納品先の通称" maxlength="80"></td>
    <td><button type="button" class="icon-button" data-action="remove-delivery" title="納品先を削除" aria-label="納品先を削除">${icon('trash')}</button></td></tr>`;
}
function clientDeliveryFields(record){
  const initial=record.deliveries?.find(d=>d.id===record.id);
  return `<td><output aria-label="取引先の納品先名">${esc(initial?.name??record.name)}</output></td>
    <td><input type="text" name="default_delivery_short_name" value="${esc(shortName(initial))}" aria-label="1件目の納品先の略称" maxlength="160" placeholder="空欄なら納品先名を使用"></td>
    <td><input type="text" name="default_delivery_alias" value="${esc(initial?.alias)}" aria-label="1件目の納品先の通称" maxlength="80"></td><td>—</td>`;
}
function clientDeliveryEditor(record,expanded=false){
  return `<details class="delivery-editor full"${expanded?' open':''}><summary>納品先 <span id="delivery-summary"></span></summary>
    <div class="row delivery-editor-actions">${button('add-delivery','納品先を追加','plus')}</div>
    ${tableRegion('納品先名の表','client-delivery-table')}<table><thead><tr><th scope="col">納品先名</th><th scope="col">略称</th><th scope="col">通称</th><th scope="col">操作</th></tr></thead>
    <tbody id="delivery-rows"><tr id="client-delivery">${clientDeliveryFields(record)}</tr>${(record.deliveries||[]).filter(d=>!d.is_client&&d.id!==record.id&&d.active).map(deliveryRow).join('')}</tbody></table></div></details>`;
}
function readDeliveryRows(form){
  return [...form.querySelectorAll('[data-delivery]')].map(row=>({
    id:row.dataset.delivery,name:row.querySelector('[name="destination_name"]').value,
    short_name:row.querySelector('[name="destination_short_name"]').value,alias:row.querySelector('[name="destination_alias"]').value,active:true,
  }));
}
function updateDeliverySummary(){
  const first=$('client-delivery').querySelector('output').textContent.trim();
  $('delivery-summary').textContent=clientListSummary(first||'未入力',$('delivery-rows').rows.length-1);
}
function updateJanWarning(form){
  if(form?.dataset.kind!=='products')return;
  const code=form.elements.code.value.trim();
  const duplicates=state.boot.products.filter(p=>code&&!p.archived_at&&p.id!==form.dataset.id&&p.code===code);
  const warning=$('jan-warning');warning.hidden=!duplicates.length;
  warning.textContent=duplicates.length?`JANコードが「${duplicates.map(p=>p.name).join('、')}」と重複しています。`:'';
}
function masterDialog(id,kind=state.master,returnProductId){
  if(!capabilities().canMaster)return;
  const record=state.boot[kind].find(r=>r.id===id)||{id:'',revision:0,code:'',name:'',active:true,department:'dry',specification:'',pack_size:null,case_pack_size:null,store_name:'',contact_name:'',phone:'',postal_code:'',address:'',default_carrier_id:'',product_ids:[],deliveries:[]};
  let fields,deleteButton='';
  if(kind==='products'){
    const photoSlots=productPhotoSlots(record);
    const photos=productPhotoThumbnails(record,photoSlots,'master-edit-photo');
    const conversion=`<fieldset class="full dispatch-conversion"><legend>出荷集計の換算</legend>
      <p class="muted">入数やバラで数える1個あたりの換算値です。空欄のときは商品名・規格・荷姿から判定します。</p>
      <div class="form-grid">
        ${field('集計用重量（g／個）','dispatch_grams_per_unit',record.dispatch_grams_per_unit??'','text','inputmode="decimal" maxlength="11"')}
        ${field('集計用玉数（玉／個）','dispatch_bulbs_per_unit',record.dispatch_bulbs_per_unit??'','text','inputmode="numeric" maxlength="6"')}
      </div></fieldset>`;
    fields=productFields(record)+stockMaterialFields(record)+conversion+`${photos?`<div class="full master-edit-photos" role="group" aria-label="登録済みの商品写真">${photos}</div>`:''}
      ${photoSlots.length===2?'<label class="full check"><input type="checkbox" name="swap_photos">保存時に写真1と写真2を入れ替える</label>':''}
      <label class="full">${record.has_photo?'商品写真を差し替え':'商品写真を追加'}<input type="file" name="photo" accept="image/*"></label>
      <label class="full">${record.has_photo_2?'商品写真2を差し替え':'商品写真2を追加'}<input type="file" name="photo_2" accept="image/*"></label>`;
    if(id&&!clientProductReturn){
      deleteButton=record.can_delete
        ?button('delete-product','商品を削除','trash','danger left')
        :'<small class="muted left">注文または取引先で使用中の商品は削除できません。</small>';
    }
  }else{
    const codeField=kind==='clients'
      ?`<div class="read-field"><span>コード</span><output aria-label="コード">${esc(record.code||'保存時に自動発行')}</output></div>`
      :field('コード','code',record.code,'text','required maxlength="40"');
    fields=codeField+field(kind==='clients'?'取引先名':'名称','name',record.name,'text','required maxlength="160"');
    if(kind==='clients'){
      if(id){
        deleteButton=record.can_delete
          ?button('delete-client','取引先を削除','trash','danger left')
          :'<small class="muted left">注文で使用されている取引先は削除できません。</small>';
      }
      const selected=new Set(record.product_ids||[]);
      const products=state.boot.products.filter(p=>selected.has(p.id)&&!p.archived_at).sort(compareProductNames);
      fields+=`<label class="full">備考<textarea name="notes" aria-label="備考" maxlength="2000">${esc(record.notes??'')}</textarea></label>
        ${clientDeliveryEditor(record,!id)}
        <fieldset class="product-choices full"><legend>取扱商品</legend>
        ${button('toggle-client-product-picker','商品を追加','plus','secondary','aria-expanded="false" aria-controls="client-product-picker"')}
        <div id="client-product-picker" hidden><label>追加する商品を検索<input type="search" id="client-product-query" placeholder="商品名・JANコード・入数"></label>
        <p id="client-product-result-count" class="muted"></p><div class="product-choice-list" id="client-product-results"></div></div>
        <div id="client-product-list" class="client-product-cards">${products.map(p=>clientProductCard(p,record.product_packing?.[p.id],record.product_active?.[p.id])).join('')}</div>
        <p id="client-product-empty" class="empty" ${products.length?'hidden':''}>取扱商品が登録されていません。</p></fieldset>`;
    }
  }
  const cancel=returnProductId?productClientsBackButton(returnProductId,record.id)
    :button('close-action',clientProductReturn?'取引先に戻る':'取消',clientProductReturn?'left':'close');
  actionDialog(masterNames[kind]+'・'+(id?'編集':'追加'),`<form id="master-form" data-kind="${kind}" data-id="${record.id}" data-revision="${record.revision}" novalidate>${clientProductReturn?'<p class="muted shared-product-note">変更は、この商品を使うすべての取引先に反映されます。</p>':''}<div class="form-grid">${fields}<label class="check"><input name="active" type="checkbox" ${record.active?'checked':''}>有効</label></div><div class="dialog-actions">${deleteButton}${cancel}<button class="primary" type="submit">${icon('save')}保存</button></div></form>`);
  updateJanWarning($('master-form'));
  if(kind==='clients')updateDeliverySummary();
  if(kind!=='carriers')observeProductPhotos($('action-body'));
}

const shippingKg=new Intl.NumberFormat('ja-JP',{maximumFractionDigits:9});
function dailyShippingCell(cell,showPieces=false){
  if(!cell)return '<td class="numeric muted">—</td>';
  const measures=Object.entries(cell.measures??{});
  const measured=measures.map(([unit,total])=>{
    const value=unit==='kg'?shippingKg.format(total.value):number(total.value);
    return `<div><strong>${total.missing===total.lines?'—':value+' '+esc(unit)}</strong>${total.missing?`<small class="daily-shipping-missing">${esc(unit)}換算未設定 ${number(total.missing)}明細</small>`:''}</div>`;
  }).join('');
  const countIsQuantity=measures.length===1&&measures[0][0]==='個'&&!cell.missingMeasureUnit;
  const pieces=showPieces&&!countIsQuantity?`<small class="daily-shipping-pieces">${cell.missingUnits===cell.lines?'個数未設定':number(cell.units)+' 個'}</small>
    ${cell.missingUnits>0&&cell.missingUnits<cell.lines?`<small class="daily-shipping-missing">個数換算未設定 ${number(cell.missingUnits)}明細</small>`:''}`:'';
  return `<td class="numeric">${measured||'—'}${pieces}${cell.missingMeasureUnit?`<small class="daily-shipping-missing">単位未設定 ${number(cell.missingMeasureUnit)}明細</small>`:''}</td>`;
}
const progressSteps={
  draft:['仕入担当者が注文を入力','edit'],
  pending:['事務担当者が内容を確認','search'],
  returned:['修正して確認を再依頼','reset'],
  confirmed:['確定済み・作業開始待ち','approve'],
  working:['作業場で準備を開始','settings'],
  partly_ready:['準備できた分を登録','package'],
  ready:['全量の準備を登録','package'],
  partial:['一部を出荷登録','truck'],
  shipped:['全量を出荷登録','truck'],
};
const progressPhases=[
  ['draft'],['pending','returned'],['confirmed'],['working'],['partly_ready','ready'],['partial','shipped'],
];

function progressFlow(){
  return `<div class="progress-flow" role="region" aria-label="ステータス遷移図">
    <button type="button" class="progress-flow-trigger" data-action="progress-flow-detail" aria-label="状態遷移図の詳細を開く">
      <span class="progress-flow-sidebar-label" aria-hidden="true">状態遷移図</span>
      <span class="progress-flow-stages" aria-hidden="true">${Object.keys(progressSteps).filter(status=>status!=='returned').map(status=>`<span class="progress-flow-stage"><span class="badge ${status}">${statuses[status]}</span>
        ${status==='pending'?'<small>↓ <span class="flow-returned returned">差戻し</span> → 再確認を依頼 ↑</small>':''}</span>`).join('')}</span>
    </button>
  </div>`;
}

function openProgressFlowDetail(){
  const card=status=>{
    const [description,symbol]=progressSteps[status];
    return `<div class="progress-flow-card">${icon(symbol)}
      <div>${badge(status)}<p>${description}</p></div></div>`;
  };
  actionDialog('状態遷移図',`<ol class="progress-flow-detail" aria-label="注文から出荷までの流れ">
    ${progressPhases.map(([primary,secondary])=>`<li><div class="progress-flow-phase">
      ${card(primary)}${secondary?`<span class="progress-flow-branch" aria-hidden="true">${secondary==='returned'?'⇄':'→'}</span>${card(secondary)}`:''}
    </div></li>`).join('')}
  </ol><p class="progress-flow-note">出荷済みは、最終出荷登録日の翌日午前0時（日本時間）に進捗一覧から外れます。履歴は注文検索で確認できます。</p>
  <div class="dialog-actions">${button('close-action','閉じる','close')}</div>`);
}

function dailyShippingReport(data){
  const report=summarizeDailyShipping(data.lines);
  const counts=data.status_counts??{};
  const columns=Object.keys(progressStatuses).filter(status=>
    ['pending','confirmed','returned'].includes(status)||Object.hasOwn(counts,status)||report.statuses.includes(status));
  const countRow=(label,key)=>`<tr><th scope="row">${label}</th>
    ${columns.map(status=>`<td class="numeric">${number(counts[status]?.[key]??0)}</td>`).join('')}
    <td class="numeric">${number(columns.reduce((sum,status)=>sum+Number(counts[status]?.[key]??0),0))}</td></tr>`;
  const heading=(label,status='')=>`<th scope="col"${status?` class="order-status ${status}"`:''}><span class="shipping-column-title">${label}</span></th>`;
  const headings=columns.map(status=>heading(statuses[status],status)).join('')+heading('合計');
  const positions=new Map(categoryOptions().map(({id},index)=>[id,index]));
  const groups=Object.entries(report.categories).filter(([category])=>category!=='unclassified').sort(([left],[right])=>
    (positions.get(left)??positions.size)-(positions.get(right)??positions.size)).map(([category,group])=>{
    const name=categoryName(category)??departments[category]??category;
    const row=(record,isTotal=false)=>`<tr${isTotal?' class="daily-shipping-total"':''}><th scope="row">${esc(isTotal?name+' 合計':record.label)}</th>
      ${columns.map(status=>dailyShippingCell(record.statuses[status],!isTotal)).join('')}${dailyShippingCell(record.total.lines?record.total:null)}</tr>`;
    return `<section class="daily-shipping-section"><h3>${esc(name)}</h3>${tableRegion(name+'の出荷集計')}<table class="daily-shipping-table"><thead><tr>
      ${heading('規格')}${headings}</tr></thead><tbody>${row(group.total,true)}${group.rows.map(record=>row(record)).join('')}</tbody></table></div></section>`;
  }).join('');
  return `${tableRegion('ステータス別の出荷集計','daily-status-counts')}<table class="daily-shipping-table"><thead><tr>${heading('ステータス')}${headings}</tr></thead>
      <tbody>${countRow('注文数','orders')}</tbody></table></div>
    <p class="muted">カテゴリと規格ごとに注文数量を集計します。重量はkgで表示し、ステータス別の明細には個数を併記します。</p>${groups}`;
}

async function loadProgressShipping(){
  const token=++state.load,day=tokyoDay(),view=$('view');
  if(!$('daily-shipping-content')){
    restoreSidebarTools();
    unobserveProductPhotos(view);
    view.innerHTML=`<div class="page-heading"><h2>出荷集計</h2></div>
      <p id="shipping-period-label"></p>
      <div id="daily-shipping-content"><div class="empty">読み込み中...</div></div>`;
  }
  const period=state.shippingPeriod;
  const selectedDate=period==='all'?null:todayInTokyo(period==='tomorrow'?1:0);
  const label=period==='all'?'進捗一覧の全件':`${period==='today'?'当日分':'明日分'}（${date(selectedDate)}）`;
  if($('shipping-period-label').textContent!==label){
    $('shipping-period-label').textContent=label;
    $('daily-shipping-content').innerHTML='<div class="empty">読み込み中...</div>';
  }
  $('shipping-nav').querySelectorAll('[data-period]').forEach(control=>{
    const active=control.dataset.period===period;
    control.classList.toggle('active',active);control.setAttribute('aria-pressed',String(active));
  });
  view.setAttribute('aria-busy','true');
  try{
    const data=await rpc('orders_progress_shipping',selectedDate?{p_day:selectedDate}:{});
    if(token!==state.load||state.view!=='shipping')return;
    $('daily-shipping-content').innerHTML=dailyShippingReport(data);
    state.progressDay=day;
  }catch(error){if(token===state.load)notice(error.message,true);}
  finally{if(token===state.load)view.removeAttribute('aria-busy');}
}

function readClientProductPacking(row){
  const packing=Object.fromEntries([...row.querySelectorAll('[data-packing-field]')].map(input=>[input.name,input.value]));
  packing.shipping_instructions=clientShippingSupplement(packing.shipping_instructions,packing.carrier_id);
  return packing;
}
function editClientProduct(control){
  const row=control.closest('[data-client-product]');
  const productId=row.dataset.clientProduct;
  if(!capabilities().canMaster||!state.boot.products.some(p=>p.id===productId&&!p.archived_at))return;
  const body=$('action-body'),dialog=$('action-dialog'),error=$('action-error');
  const editor=document.createDocumentFragment();
  clientProductReturn={editor,row,productId,title:$('action-title').textContent,dirty:state.actionDirty,
    scrollTop:dialog.scrollTop,errorText:error.textContent,errorHidden:error.hidden};
  unobserveProductPhotos(body);
  editor.append(...body.childNodes);
  masterDialog(productId,'products');
  dialog.scrollTop=0;
  $('master-form').elements.name.focus();
}
function restoreClientEditor(message=''){
  const {editor,row,productId,title,dirty,scrollTop,errorText,errorHidden}=clientProductReturn;
  clientProductReturn=null;
  const product=state.boot.products.find(p=>p.id===productId);
  const body=$('action-body'),error=$('action-error');
  if(product){
    row.insertAdjacentHTML('beforebegin',clientProductCard(product,readClientProductPacking(row),row.querySelector('[name="linked_product_active"]').value==='true'));
    row.remove();
  }
  $('action-title').textContent=title;
  body.replaceChildren(editor);
  error.textContent=errorText;error.hidden=errorHidden;
  state.actionDirty=dirty;
  if(message){
    body.querySelector('.client-product-saved')?.remove();
    const status=document.createElement('p');
    status.className='saved-notice client-product-saved';
    status.setAttribute('role','status');
    status.textContent=message;
    body.prepend(status);
  }
  if(!$('client-product-picker').hidden)renderClientProductPicker();
  observeProductPhotos(body);
  const trigger=body.querySelector(`[data-client-product="${CSS.escape(productId)}"] [data-action="edit-client-product"]`);
  $('action-dialog').scrollTop=scrollTop;
  trigger?.focus({preventScroll:true});
  trigger?.scrollIntoView({block:'nearest'});
}

document.addEventListener('click',async event=>{
  const nav=event.target.closest('[data-view]');if(nav){activateView(nav.dataset.view,nav.dataset.kind);return;}
  const dateField=event.target.closest('[data-order-date]');
  if(dateField)return;
  const disclosure=event.target.closest('.client-list-disclosure');
  if(disclosure){
    if(event.target.closest('summary')){
      event.preventDefault();
      const open=!disclosure.open;
      for(const group of disclosure.closest('tr').querySelectorAll('.client-list-disclosure'))group.open=open;
    }
    return;
  }
  const control=event.target.closest('[data-action]');const action=control?.dataset.action;
  if(action==='add-stock-material'){
    await refreshMaterialStock();
    if(!control.isConnected)return;
    const rows=control.parentElement.querySelector('.stock-material-rows');
    rows.insertAdjacentHTML('beforeend',stockMaterialRow());
    rows.lastElementChild.querySelector('[data-stock-material]').focus();
    state.actionDirty=true;
    return;
  }
  if(action==='remove-stock-material'){
    control.closest('.stock-material-rule').remove();
    state.actionDirty=true;
    return;
  }
  if(action==='shipping-period'&&state.view==='shipping'){
    if(state.shippingPeriod!==control.dataset.period){state.shippingPeriod=control.dataset.period;void loadProgressShipping();}
    return;
  }
  if(!action){
    const detailRow=event.target.closest('tr[data-progress-line]');
    if(detailRow&&!event.target.closest('input,select,textarea,button,a')){openLineProgress(detailRow.dataset.progressLine);return;}
    const row=event.target.closest('tr[data-order],.progress-card[data-order]');
    if(row)void openOrder(row.dataset.order);
    return;
  }
  if(action==='edit-line-progress'){openLineProgress(control.dataset.id);return;}
  if(action==='add-tracking-number'){
    addTrackingNumber($('shipment-tracking-numbers'));
    state.actionDirty=true;
    return;
  }
  if(action==='remove-tracking-number'){
    const row=control.closest('.tracking-number-row'),fields=row.parentElement,neighbor=row.nextElementSibling??row.previousElementSibling;
    row.remove();
    renumberTrackingNumbers(fields);
    (neighbor?.querySelector('input')??fields.parentElement.querySelector('[data-action="add-tracking-number"]')).focus();
    state.actionDirty=true;
    return;
  }
  if(action==='save-line-progress'){await saveLineProgress();return;}
  if(state.dirty&&['void-shipment','cancel-order'].includes(action)){
    showError($('action-dialog').open?'action-error':'order-error',new Error('先に「明細を保存」を押してください。'));
    return;
  }
  if(action==='select-progress-tab'){
    const id=control.dataset.id;
    if(id===state.progressTab)return;
    setProgressTab(id);
    state.list={rows:[],total:0};
    renderList();
    await loadList();
    return;
  }
  if(action==='progress-layout'){
    if(control.dataset.layout!==progressLayout){
      $('progress-column-menu').hidePopover();
      progressLayout=control.dataset.layout;
      saveProgressPreferences();
      renderList();
    }
    return;
  }
  if(action==='cancel-progress-categories'){activateView('progress');return;}
  if(['add-progress-tab','move-progress-tab','remove-progress-tab'].includes(action)){changeProgressTabEditor(control);return;}
  if(action==='progress-flow-detail'){openProgressFlowDetail();return;}
  if(action==='dismiss-notice'){notice('');return;}
  if(action==='clear-entry'){if(state.entryDirty&&!confirm('入力中の内容をクリアしますか？'))return;state.entryDraft=newDraft();state.entryDirty=false;renderInput();return;}
  if(action==='open-order'){void openOrder(control.dataset.id);return;}
  if(action==='close-order'){closeOrder();return;}
  if(action==='close-action'){closeAction();return;}
  if(action==='edit-order'){editOrder();return;}
  if(action==='add-entry-product'){openEntryProduct(control);return;}
  if(action==='select-entry-product'){await useEntryProduct();return;}
  if(action==='add-item'){const ctx=draftContext(control);if(ctx.draft.items.length>=100){showError(ctx.error,new Error('明細は100行までです。'));return;}ctx.draft.items.push(newDraftItem());ctx.markDirty();renderDraft(ctx.target);return;}
  if(action==='remove-item'){const ctx=draftContext(control);ctx.draft.items=ctx.draft.items.filter(i=>i.id!==control.dataset.id);ctx.markDirty();renderDraft(ctx.target);return;}
  if(action==='attach-images'){control.closest('form').querySelector('[data-attachment-files]').click();return;}
  if(action==='close-image'){if($('image-dialog').getAttribute('aria-busy')!=='true')$('image-dialog').close();return;}
  if(action==='remove-attachment'){const ctx=draftContext(control);ctx.draft.attachments=ctx.draft.attachments.filter(a=>a.id!==control.dataset.id);ctx.markDirty();renderDraft(ctx.target);return;}
  if(action==='preview-attachment'){await previewAttachment(control);return;}
  if(action==='approve-order'){decisionDialog('approve');return;}if(action==='return-order'){decisionDialog('return');return;}if(action==='cancel-order'){decisionDialog('cancel');return;}
  if(action==='delete-order'){deleteOrderDialog();return;}
  if(action==='toggle-new-carrier'){
    const form=control.form,fields=$('new-carrier'),active=fields.hidden;
    fields.hidden=!active;form.elements.carrier_id.disabled=active;form.elements.new_carrier_name.disabled=!active;
    control.setAttribute('aria-expanded',String(active));control.innerHTML=icon(active?'close':'plus')+(active?'新規追加を取消':'配送業者を追加');
    if(active)form.elements.new_carrier_name.focus();return;
  }
  if(action==='void-shipment'||action==='correct-shipment'){
    if(action==='correct-shipment'&&state.dirty){
      showError('action-error',new Error('先に「明細を保存」を押してください。'));
      return;
    }
    const form=$('line-progress-form'),item=form&&editableProgressItem(form.dataset.id);
    const prep=item&&linePreparation(item,form);
    if($('action-dialog').open&&(state.actionDirty||(item&&(!prep||lineProgressChange(item,prep))))&&
      !confirm('入力中の内容を破棄して出荷記録を変更しますか？'))return;
    if(action==='correct-shipment')shipmentCorrectionDialog(control.dataset.id,control.dataset.lineId);
    else voidDialog(control.dataset.id,control.dataset.lineId);
    return;
  }
  if(action==='back-line-progress'){
    if(!state.actionDirty||confirm('入力中の内容を破棄しますか？'))openLineProgress(control.dataset.id);
    return;
  }
  if(action==='product-clients'){showProductClients(control.dataset.id);return;}
  if(action==='open-product-client'){await openClientDetail(control.dataset.id,control.dataset.productId);return;}
  if(action==='back-product-clients'){
    if(state.actionDirty&&!confirm('入力中の内容を破棄しますか？'))return;
    state.actionDirty=false;
    showProductClients(control.dataset.productId,control.dataset.id);
    return;
  }
  if(action==='manage-categories'){categoryDialog();return;}
  if(action==='manage-units'){unitDialog();return;}
  if(action==='move-category'){moveCategory(control);return;}
  if(action==='move-unit'){moveCategory(control);return;}
  if(action==='new-master'){masterDialog();return;}
  if(action==='edit-master'){
    if(state.master==='clients')await openClientDetail(control.dataset.id);
    else masterDialog(control.dataset.id);
    return;
  }
  if(action==='edit-client-product'){editClientProduct(control);return;}
  if(action==='toggle-client-product-picker'){
    const picker=$('client-product-picker');
    picker.hidden=!picker.hidden;
    control.setAttribute('aria-expanded',String(!picker.hidden));
    renderClientProductPicker();
    if(!picker.hidden)$('client-product-query').focus();
    return;
  }
  if(action==='link-client-product'){
    const product=state.boot.products.find(p=>p.id===control.dataset.id&&p.active&&!p.archived_at);
    if(!product)return;
    const list=$('client-product-list');
    const existing=list.querySelector(`[data-client-product="${product.id}"]`);
    if(existing){
      existing.hidden=false;
      existing.querySelector('[name="product_ids"]').disabled=false;
    }else list.insertAdjacentHTML('beforeend',clientProductCard(product));
    observeProductPhotos(list);
    state.actionDirty=true;
    renderClientProductPicker();
    $('client-product-query').focus();
    return;
  }
  if(action==='unlink-client-product'){
    const row=control.closest('[data-client-product]');
    row.hidden=true;
    row.querySelector('[name="product_ids"]').disabled=true;
    state.actionDirty=true;
    renderClientProductPicker();
    control.form.querySelector('[data-action="toggle-client-product-picker"]').focus();
    return;
  }
  if(action==='choose-product-record'){chooseProductRecord(control.dataset.id);return;}
  if(action==='bulk-delete-products'){
    await busy($('view'),async()=>{
      await bootstrap();
      if(state.view!=='master'||state.master!=='products')return;
      renderMaster();
      bulkDeleteProductsDialog();
    });
    return;
  }
  if(action==='delete-product'){
    const form=control.closest('#master-form');
    const product=state.boot.products.find(p=>p.id===form.dataset.id);
    if(!product?.can_delete||!confirm(`「${product.name}」を商品マスターから削除しますか？`))return;
    await busy($('action-dialog'),async()=>{
      state.boot=await rpc('orders_delete_product',{p_product_id:product.id,p_revision:Number(form.dataset.revision)});
      state.version=state.boot.version;
      state.actionDirty=false;
      $('action-dialog').close();
      renderMaster();
      notice('商品を削除しました。');
    },'action-error');
    return;
  }
  if(action==='delete-client'){
    const form=control.closest('#master-form');
    const client=state.boot.clients.find(c=>c.id===form.dataset.id);
    if(!client?.can_delete||!confirm(`「${client.name}」を削除しますか？\n納品先・取扱商品の設定も削除されます。`))return;
    await busy($('action-dialog'),async()=>{
      state.boot=await rpc('orders_delete_client',{p_client_id:client.id,p_revision:Number(form.dataset.revision)});
      state.version=state.boot.version;
      state.actionDirty=false;
      $('action-dialog').close();
      renderMaster();
      notice('取引先を削除しました。');
    },'action-error');
    return;
  }
  if(action==='add-delivery'){
    const rows=$('delivery-rows');
    if(rows.rows.length-1>=100){showError('action-error',new Error('納品先は100件までです。'));return;}
    rows.insertAdjacentHTML('beforeend',deliveryRow());
    updateDeliverySummary();
    state.actionDirty=true;
    return;
  }
  if(action==='remove-delivery'){
    control.closest('[data-delivery]').remove();
    updateDeliverySummary();
    state.actionDirty=true;
    return;
  }
  if(action==='import-products'){showProductImport();return;}
  if(action==='import-clients'&&capabilities().canMaster){showClientImport();return;}
  if(action==='import-product-photo'&&productImport){showProductImage(importPhotoUrl(control.dataset.photo),'取込候補の商品写真');return;}
  if(action==='rotate-photo-left'||action==='rotate-photo-right'){
    if(!photoEdit)return;
    photoEdit.angle=(photoEdit.angle+(action==='rotate-photo-left'?270:90))%360;
    $('product-photo-status').hidden=true;$('product-photo-error').hidden=true;
    updatePhotoRotation();return;
  }
  if(action==='save-photo-rotation'){
    if(!photoEdit||photoEdit.angle===photoEdit.saved)return;
    const edit=photoEdit;
    await busy($('image-dialog'),async()=>{
      const result=await rpc('orders_rotate_product_photo_slot',{p_product_id:edit.id,p_revision:edit.revision,p_rotation:edit.angle,p_slot:edit.slot});
      const product=state.boot.products.find(item=>item.id===edit.id);
      if(product)Object.assign(product,{revision:result.revision,[edit.slot===2?'photo_rotation_2':'photo_rotation']:result.photo_rotation});
      const form=$('master-form');
      if(form?.dataset.kind==='products'&&form.dataset.id===edit.id&&Number(form.dataset.revision)===edit.revision){
        form.dataset.revision=result.revision;
      }
      document.querySelectorAll(`[data-product-thumbnail][data-id="${CSS.escape(edit.id)}"][data-photo-slot="${edit.slot}"] img`)
        .forEach(img=>{img.dataset.rotation=result.photo_rotation;});
      edit.revision=result.revision;edit.saved=result.photo_rotation;edit.angle=result.photo_rotation;
      $('product-photo-status').textContent='写真の向きを保存しました。';$('product-photo-status').hidden=false;
    },'product-photo-error');
    updatePhotoRotation();return;
  }
  if(action==='product-photo'){
    const root=control.closest('dialog')||$('view');
    await busy(root,async()=>{
      const slot=Number(control.dataset.photoSlot)||1;
      const data=await loadProductPhoto(control.dataset.id,slot);
      if(!data)throw new Error('商品写真がありません。');
      const bytes=Uint8Array.from(atob(data),char=>char.charCodeAt(0));
      previewUrl=URL.createObjectURL(new Blob([bytes],{type:'image/jpeg'}));
      const product=state.boot.products.find(item=>item.id===control.dataset.id);
      showProductImage(previewUrl,((state.view==='master'?product?.name:shortName(product))||'商品写真')+(product&&productPhotoSlots(product).length>1?'・写真'+slot:''),product,slot);
    },root===$('action-dialog')?'action-error':undefined);
    return;
  }
  if(action==='column-filter'){openColumnMenu(control);return;}
  if(Object.hasOwn(presetFields,action)&&state.view==='progress'){
    const f=state.filters.progress,preset=control.dataset.preset,field=presetFields[action];
    f[field]=f[field].includes(preset)?f[field].filter(id=>id!==preset):[...f[field],preset];
    f.offset=0;
    $('progress-column-menu').hidePopover();clearTimeout(columnRefresh);
    saveProgressPreferences();updateColumnIndicators();void loadList();return;
  }
  if(action==='clear-column-filter'&&columnMenu){
    $('progress-column-text').value='';changeColumnFilter(columnMenu,{});return;
  }
  if(action==='clear-master-filters'){
    $('progress-column-menu').hidePopover();
    state.filters[state.master].columns={};
    updateMasterRows();
    return;
  }
  if(action==='clear-filters'){
    if(state.view==='progress'){
      $('progress-column-menu').hidePopover();clearTimeout(columnRefresh);state.filters.progress={columns:{},shipDatePresets:[],workPresets:[],offset:0};
      saveProgressPreferences();
      updateColumnIndicators();
    }else state.filters.search={q:'',department:'',status:'',start:'',end:'',mine:false,open:false,offset:0};
    void loadList();return;
  }
  if(action==='previous-page'||action==='next-page'){state.filters[state.view].offset+=action==='next-page'?50:-50;void loadList();return;}
  if(action==='detail-refresh'){
    if(state.dirty&&!confirm('未保存の内容を破棄して更新しますか？'))return;
    await openOrder(state.detail.header.id);return;
  }
  if(action==='refresh'){
    if(state.entrySaving||state.progressCategorySaving)return;
    if(state.view==='progress-categories'&&state.progressCategoryDirty){
      if(!confirm('未保存の進捗カテゴリ設定を破棄して更新しますか？'))return;
      state.progressCategoryDirty=false;
    }
    await busy($('view'),async()=>{await bootstrap();await loadList();if(state.view==='input'&&capabilities().canOperate)renderInput();syncLabel();});return;
  }
});
document.addEventListener('input',event=>{
  if(event.target.closest('#progress-tabs-form')){state.progressCategoryDirty=true;return;}
  const progressForm=event.target.closest('#line-progress-form');
  if(progressForm){
    const item=editableProgressItem(progressForm.dataset.id);
    if(item){
      $('line-progress-saved').hidden=true;
      updateLinePreparation(item,progressForm);
    }
    return;
  }
  if(event.target.closest('#detail-header')&&event.target.matches('input[type=date]')){markDetailChanges();return;}
  if(event.target.id==='progress-column-text'&&columnMenu){
    changeColumnFilter(columnMenu,{...state.filters[columnMenu.scope].columns[columnMenu.key],text:event.target.value},true);return;
  }
  if(event.target.id==='entry-product-search'){renderEntryProducts();return;}
  if(['entry-product-category','entry-product-name'].includes(event.target.id))return;
  const masterForm=event.target.closest('#master-form');
  if(masterForm?.dataset.kind==='products'&&['name','specification'].includes(event.target.name)){
    const unit=masterForm.elements.measure_unit_id;
    if(!unit.dataset.manual&&!unit.dataset.suggestLocked)unit.value=suggestProductUnit(masterForm.elements.name.value,masterForm.elements.specification.value);
  }
  if(masterForm?.dataset.kind==='products'&&event.target.name==='measure_unit_id')event.target.dataset.manual='1';
  if(masterForm?.dataset.kind==='products'&&event.target.name==='code')updateJanWarning(masterForm);
  if(event.target.name==='name'&&event.target.closest('#master-form[data-kind="clients"],#entry-master-form[data-kind="clients"]')){
    $('client-delivery').querySelector('output').textContent=event.target.value;
    updateDeliverySummary();
  }
  if(event.target.id==='client-product-query'){renderClientProductPicker();return;}
  if(event.target.closest('#action-dialog'))state.actionDirty=true;
  const shipment=event.target.closest('#shipment-form');
  if(shipment){
    if(['quantity','loose_quantity'].includes(event.target.name))updateShipmentTotal(shipment);
    return;
  }
  const ctx=draftContext(event.target);
  if(event.target.dataset.header&&ctx.draft){const name=event.target.dataset.header;if(!['client_id','delivery_id'].includes(name))ctx.draft.header[name]=event.target.value;ctx.markDirty();}
  const quantityId=event.target.dataset.quantity||event.target.dataset.looseQuantity;
  if(quantityId&&ctx.draft){const row=ctx.draft.items.find(i=>i.id===quantityId);if(row)row[event.target.dataset.quantity?'quantity':'loose_quantity']=event.target.value;ctx.markDirty();refreshPackTotals(ctx.inline?'entry-form':'draft-form',ctx.draft);}
});
document.addEventListener('change',async event=>{
  if(event.target.id==='entry-product-category'){
    $('entry-product-search').value='';
    renderEntryProducts();
    return;
  }
  if(event.target.id==='entry-product-name'){renderEntryProductDetail();return;}
  if(event.target.id==='packing-import-file'){
    await loadProductImport(event.target.files[0]);
    return;
  }
  if(event.target.id==='client-import-file'){
    await loadClientImport(event.target.files[0]);
    return;
  }
  const target=event.target;
  const card=target.closest('[data-client-product]');
  if(card&&['carrier_id','shipping_instructions'].includes(target.name)){
    const field=card.querySelector('[name="shipping_instructions"]');
    field.value=readClientProductPacking(card).shipping_instructions;
  }
  if(target.name==='packing_method'&&target.form?.dataset.kind==='products'){
    const limit=target.form.elements.parcel_case_limit;
    limit.readOnly=target.value==='single';
    if(limit.readOnly)limit.value='1';
  }
  if(columnMenu&&(target.id==='progress-column-all'||target.hasAttribute('data-column-value'))){
    const filter={...state.filters[columnMenu.scope].columns[columnMenu.key]};
    if(target.id==='progress-column-all'&&columnMenu.scope!=='progress'){
      const mode=filter.include?'include':'exclude',values=new Set(filter[mode]);
      for(const [value] of columnMenu.entries){
        if(target.checked===(mode==='include'))values.add(value);else values.delete(value);
      }
      filter[mode]=[...values];
    }else if(target.id==='progress-column-all'){
      delete filter.exclude;delete filter.include;
      if(!target.checked)filter.include=[];
    }else{
      const mode=filter.include?'include':'exclude',values=new Set(filter[mode]);
      if(target.checked===(mode==='include'))values.add(target.value);else values.delete(target.value);
      filter[mode]=[...values];
    }
    changeColumnFilter(columnMenu,filter);return;
  }
  const ctx=draftContext(target),draft=ctx.draft;
  if(target.matches('[data-attachment-files]')){
    const files=Array.from(target.files);target.value='';
    if(!files.length)return;
    if(ctx.inline)state.entrySaving=true;
    try{await busy(ctx.inline?$(ctx.target):$('order-dialog'),async()=>{
      if(draft.attachments.length+files.length>maxAttachments)throw new Error('添付画像は1件の注文につき5枚までです。');
      const attachments=[];
      for(const file of files)attachments.push(await prepareAttachment(file));
      draft.attachments.push(...attachments);ctx.markDirty();renderDraft(ctx.target);
      $(ctx.target).querySelector('[data-action="attach-images"]')?.focus();
    },ctx.error);}finally{if(ctx.inline)state.entrySaving=false;}
    return;
  }
});
document.addEventListener('submit',async event=>{
  const form=event.target;event.preventDefault();
  if(form.id==='entry-master-form'){
    const picker=entryPicker,{kind,ctx}=picker,data=Object.fromEntries(new FormData(form));
    if(kind==='deliveries')data.client_id=ctx.draft.header.client_id;
    if(kind==='clients'){
      data.alias=data.default_delivery_alias;
      data.deliveries=readDeliveryRows(form);
      delete data.default_delivery_alias;
      delete data.destination_name;
      delete data.destination_alias;
      delete data.destination_short_name;
    }
    await busy($('action-dialog'),async()=>{
      state.boot=await rpc('orders_create_entry_master',{p_kind:kind,p_id:form.dataset.id,p_data:data});state.version=state.boot.version;
      const warnings=state.boot.warnings||[];
      selectEntryMaster(picker,form.dataset.id);
      notice([entryMasterLabels[kind]+'をマスタに追加し、選択しました。',...warnings].join(' '),false,!!warnings.length);
    },'action-error');return;
  }
  if(form.id==='filter-form'){const values=Object.fromEntries(new FormData(form));if(values.start&&values.end&&values.start>values.end){notice('開始日は終了日以前にしてください。',true);return;}state.filters[state.view]={...state.filters[state.view],...values,mine:values.mine==='on',open:values.open==='on',offset:0};void loadList();return;}
  if(form.id==='master-filter'){state.masterQuery=form.elements.q.value;renderMaster();return;}
  if(form.id==='bulk-delete-products-form'){
    await busy($('action-dialog'),async()=>{
      const {boot,deleted,skipped}=await rpc('orders_delete_unused_products',{p_products:JSON.parse(form.dataset.targets)});
      state.boot=boot;
      state.version=boot.version;
      $('action-dialog').close();
      renderMaster();
      const skippedMessage=skipped?` 更新・使用中などのため ${number(skipped)}件を除外しました。`:'';
      notice(`商品を ${number(deleted)}件削除しました。${skippedMessage}`,false,skipped>0);
    },'action-error');
    return;
  }
  if(form.id==='packing-import-form'){await saveProductImport(form,event.submitter?.value==='all');return;}
  if(form.id==='client-import-form'){await saveClientImport();return;}
  if(form.id==='draft-form'||form.id==='entry-form'){
    const ctx=draftContext(form),submit=ctx.inline||ctx.draft.header.status==='pending'||event.submitter?.value==='submit';
    if(ctx.inline&&state.entrySaving)return;
    const pending=[...form.querySelectorAll('[data-draft-choice]:not(:disabled)')].find(input=>input.value!==input.defaultValue);
    if(pending){
      showError(ctx.error,new Error(pending.getAttribute('aria-label')+'は候補から選択してください。'));
      pending.focus();
      return;
    }
    if(ctx.inline){state.entrySaving=true;notice('');}
    try{await busy(ctx.inline?$('entry-body'):$('order-dialog'),async()=>{
      const d=ctx.draft;
      if(!d.header.client_id||!d.header.requested_ship_date||(!d.amending&&!d.header.delivery_name.trim()))throw new Error('取引先名・納品先名・出荷日を入力してください。');
      if(!d.items.length||d.items.some(i=>!i.product_id))throw new Error('商品を選択してください。');
      const items=d.items.map(i=>({id:i.id,product_id:i.product_id,...orderAmounts(i.quantity,i.loose_quantity)}));
      let data;
      if(d.amending){
        const {delivery_id,requested_ship_date,arrival_date,notes,planned_carrier_id}=d.header;
        const saved=state.detail.header;
        const destinationChanged=['delivery_id','delivery_name']
          .some(key=>(d.header[key]||'')!==(saved[key]||''));
        if(destinationChanged&&!d.header.delivery_name.trim())throw new Error('納品先名を選択してください。');
        const carrierChanged=(planned_carrier_id||'')!==(saved.planned_carrier_id||'');
        const header={requested_ship_date,arrival_date,notes,...(destinationChanged?{delivery_id}:{}),...(carrierChanged?{planned_carrier_id}:{})};
        data=await rpc('orders_amend',{p_order_id:d.id,p_revision:d.revision,p_items:items,p_header:header});
      }else{
        const attachments=d.attachments.map(({id,name,data})=>data?{id,name,data}:{id});
        data=await rpc('orders_save',{p_order_id:d.id,p_revision:d.revision,p_header:{...d.header,attachments},p_items:items,p_submit:submit});
      }
      state.progressDrafts.clear();
      const message=d.amending||d.header.status==='pending'?'注文の変更を保存しました。':submit?'注文入力を確定しました。事務確認待ちです。':'下書きを保存しました。';
      if(ctx.inline){
        state.entryDraft=null;state.entryDirty=false;
        if(state.view==='input')renderInput();
        notice(message);
      }else await applyDetail(data,message);
    },ctx.error);}finally{if(ctx.inline)state.entrySaving=false;}
    return;
  }
  if(form.id==='line-progress-form'){
    const item=editableProgressItem(form.dataset.id);
    if(!item)return;
    const prep=linePreparation(item,form);
    if(!prep){showError('action-error',new Error(preparationError));return;}
    stageLineProgress(item,prep);
    if(!state.dirty)return;
    const saved=await busy($('action-dialog'),async()=>{
      const dates=changedDetailDates();
      if(dates&&!dates.requested_ship_date)throw new Error('出荷日を入力してください。');
      const {id,revision}=state.detail.header;
      const changes=[...state.progressDrafts].map(([item_id,fields])=>({item_id,...fields}));
      const data=await rpc('orders_save_progress',{p_order_id:id,p_revision:revision,p_changes:changes,p_dates:dates});
      state.progressDrafts.clear();
      await applyDetail(data,'準備済み数量を反映しました。');
      return data.items.find(line=>line.id===item.id);
    },'action-error');
    if(saved){
      $('line-progress-saved').hidden=false;
      updateLinePreparation(saved,form);
    }
    return;
  }
  if(form.id==='progress-tabs-form'){
    if(state.progressCategorySaving||!canEditProgressCategories())return;
    const tabs=[...form.querySelectorAll('[data-progress-tab-id]')].map(row=>({
      id:row.dataset.progressTabId,name:row.querySelector('[name="tab_name"]').value.trim(),
      categories:[...row.querySelectorAll('[name="tab_category"]:checked')].map(input=>input.value)
    }));
    const missing=tabs.findIndex(tab=>!tab.categories.length);
    if(missing>=0){showError('progress-category-error',new Error('タブ '+(missing+1)+' に表示するカテゴリを選択してください。'));return;}
    state.progressCategorySaving=true;
    try{await busy($('view'),async()=>{
      const previous=state.boot.progress_tabs.find(tab=>tab.id===state.progressTab);
      state.boot=await rpc('orders_save_progress_tabs',{p_revision:Number(form.dataset.revision),p_tabs:tabs});
      state.version=state.boot.version;
      const current=state.boot.progress_tabs.find(tab=>tab.id===state.progressTab);
      if(previous&&JSON.stringify(previous.categories)!==JSON.stringify(current?.categories))setProgressTab(current?.id??'');
      state.progressCategoryDirty=false;
      renderProgressCategorySettings();
      notice('進捗カテゴリを保存しました。');
    },'progress-category-error');}
    finally{state.progressCategorySaving=false;}
    return;
  }
  if(form.id==='category-form'){
    const inputs=[...form.querySelectorAll('[data-category-id]')];
    const key=input=>({id:input.dataset.categoryId,revision:Number(input.dataset.revision)});
    const changes=inputs.filter(input=>input.value!==input.defaultValue).map(input=>({...key(input),name:input.value.trim()}));
    const categoryOrder=inputs.some((input,index)=>Number(input.dataset.index)!==index)?inputs.map(key):null;
    const newName=form.elements.new_category.value.trim();
    if(newName)changes.push({name:newName});
    if(!changes.length&&!categoryOrder){state.actionDirty=false;closeAction();return;}
    await busy($('action-dialog'),async()=>{
      state.boot=await rpc('orders_save_categories',{p_changes:changes,p_category_order:categoryOrder});
      state.version=state.boot.version;
      state.actionDirty=false;
      $('action-dialog').close();
      renderMaster();
      notice('カテゴリを保存しました。');
    },'action-error');
    return;
  }
  if(form.id==='unit-form'){
    const inputs=[...form.querySelectorAll('[data-unit-id]')];
    const key=input=>({id:input.dataset.unitId,revision:Number(input.dataset.revision)});
    const changes=inputs.filter(input=>input.value!==input.defaultValue).map(input=>({...key(input),name:input.value.trim()}));
    const unitOrder=inputs.some((input,index)=>Number(input.dataset.index)!==index)?inputs.map(key):null;
    const newName=form.elements.new_unit.value.trim();
    if(newName)changes.push({name:newName});
    if(!changes.length&&!unitOrder){state.actionDirty=false;closeAction();return;}
    await busy($('action-dialog'),async()=>{
      state.boot=await rpc('orders_save_product_units',{p_changes:changes,p_unit_order:unitOrder});
      state.version=state.boot.version;
      state.actionDirty=false;
      $('action-dialog').close();
      renderMaster();
      notice('単位を保存しました。');
    },'action-error');
    return;
  }
  if(form.id==='master-form'){
    const {kind,id,revision}=form.dataset;
    const values=new FormData(form);
    const {photo,photo_2:photoTwo,swap_photos:swapPhotos,...data}=Object.fromEntries(values);
    data.active=form.elements.active.checked;
    if(kind==='products'){
      if(swapPhotos)data.swap_photos=true;
      for(const key of ['dispatch_grams_per_unit','dispatch_bulbs_per_unit'])data[key]=data[key].normalize('NFKC').trim();
      data.pack_size=data.pack_size.normalize('NFKC').trim();
      data.parcel_case_limit=data.parcel_case_limit.normalize('NFKC').trim();
    }
    if(kind==='clients'){
      data.product_ids=values.getAll('product_ids');
      const linkedProducts=[...form.querySelectorAll('[data-client-product]:not([hidden])')];
      data.product_packing=Object.fromEntries(linkedProducts.map(row=>[row.dataset.clientProduct,readClientProductPacking(row)]));
      data.product_active=Object.fromEntries(linkedProducts.map(row=>[row.dataset.clientProduct,row.querySelector('[name="linked_product_active"]').value==='true']));
      delete data.linked_product_active;
      for(const key of ['delivery_slip','carrier_id','shipping_instructions','handling_notes'])delete data[key];
      data.deliveries=readDeliveryRows(form);
      delete data.destination_name;
      delete data.destination_alias;
      delete data.destination_short_name;
    }
    await busy($('action-dialog'),async()=>{
      if(kind==='products'){
        data.stock_materials=[...form.querySelectorAll('.stock-material-rule')].map(row=>{
          const material_id=row.querySelector('[data-stock-material]').value;
          const basis=row.querySelector('[data-stock-basis]').value;
          const quantity=row.querySelector('[data-stock-quantity]');
          if(!material_id||!basis||!quantity.value||!quantity.checkValidity())throw new Error('資材・用途・使用数量を確認してください。');
          return {material_id,basis,quantity:Number(quantity.value)};
        });
      }
      if(photo?.size)data.photo_data=(await prepareAttachment(photo)).data;
      if(photoTwo?.size)data.photo_data_2=(await prepareAttachment(photoTwo)).data;
      state.boot=await rpc('orders_save_master',{p_kind:kind,p_id:id||null,p_revision:Number(revision),p_data:data});
      state.version=state.boot.version;
      if(clientProductReturn){
        restoreClientEditor(['商品情報を保存しました。',...(state.boot.warnings||[])].join(' '));
        renderMaster();
        return;
      }
      state.actionDirty=false;
      $('action-dialog').close();
      renderMaster();
      notice(['マスタを保存しました。',...(state.boot.warnings||[])].join(' '),false,!!state.boot.warnings?.length);
    },'action-error');
    return;
  }
  if(form.id==='decision-form'){
    const action=form.dataset.decision,params={p_order_id:state.detail.header.id,p_revision:state.detail.header.revision};
    const newCarrier=action==='approve'&&!$('new-carrier').hidden;
    await busy($('action-dialog'),async()=>{
      const data=action==='approve'?await rpc('orders_approve',{...params,p_carrier_id:newCarrier?null:form.elements.carrier_id.value||null,p_new_carrier_name:newCarrier?form.elements.new_carrier_name.value:null})
        :await rpc('orders_decide',{...params,p_action:action,p_reason:form.elements.reason.value});
      if(newCarrier)await bootstrap().catch(()=>{});
      state.actionDirty=false;$('action-dialog').close();
      if(action==='approve'){
        dismissOrderDetail();
        await loadList();
        notice('注文を確定しました。');
      }else if(action==='cancel'&&state.view==='progress'){
        dismissOrderDetail();
        await loadList();
        notice('注文を取り消しました。注文検索から確認できます。');
      }else await applyDetail(data,action==='approve'?'注文を確定しました。':action==='cancel'?'注文を取り消しました。':'注文の状態を更新しました。');
    },'action-error');return;
  }
  if(form.id==='delete-order-form'){
    await busy($('action-dialog'),async()=>{
      await rpc('orders_delete_order',{p_order_id:form.dataset.id,p_revision:Number(form.dataset.revision)});
      $('action-dialog').close();
      dismissOrderDetail();
      await loadList();
      notice('注文を完全に削除しました。');
    },'action-error');return;
  }
  if(form.id==='shipment-form'){
    const item=editableProgressItem(form.dataset.id);
    if(!item||!canShipItem(item)||form.parentElement.hidden||$('action-dialog').getAttribute('aria-busy')==='true')return;
    const prep=linePreparation(item,$('line-progress-form'));
    if(!prep||lineProgressChange(item,prep)){
      showError('action-error',new Error('先に準備済み数量を反映してください。'));
      return;
    }
    if(state.dirty){showError('action-error',new Error('先に「明細を保存」を押してください。'));return;}
    const tracking_numbers=trackingNumbersFromForm(form);
    await busy($('action-dialog'),async()=>{
      const {shipped_on,carrier_id,notes,quantity,loose_quantity}=form.elements;
      const amounts=orderAmounts(quantity.value,loose_quantity.value);
      if(amounts.quantity>readyCases(item)||amounts.loose_quantity>readyLoose(item)){
        throw new Error('出荷数量は準備済み数量以内で入力してください。');
      }
      if(!shipped_on.value)throw new Error('出荷日を入力してください。');
      const {id,revision}=state.detail.header;
      const data=await rpc('orders_ship',{p_order_id:id,p_revision:revision,p_shipment_id:form.dataset.shipment,p_data:{
        shipped_on:shipped_on.value,carrier_id:carrier_id.value||null,tracking_numbers,notes:notes.value,
        items:[{item_id:item.id,...amounts}],
      }});
      state.actionDirty=false;
      $('action-dialog').close();
      await applyDetail(data,'出荷を登録しました。');
    },'action-error');
    return;
  }
  if(form.id==='shipment-correction-form'){
    const tracking_numbers=trackingNumbersFromForm(form);
    await busy($('action-dialog'),async()=>{
      const {id,revision}=state.detail.header;
      const {cases,loose,reason,shipped_on,carrier_id}=form.elements;
      const shipment=state.detail.shipments.find(record=>record.id===form.dataset.shipment&&!record.voided_at);
      if(!shipment)throw new Error('訂正できる出荷記録が見つかりません。');
      const amounts=orderAmounts(cases.value,loose.value,{allowZero:true});
      const changes={};
      if(shipped_on.value!==shipment.shipped_on)changes.shipped_on=shipped_on.value;
      if(carrier_id.value!==(shipment.carrier_id||''))changes.carrier_id=carrier_id.value||null;
      if('carrier_id' in changes||JSON.stringify(tracking_numbers)!==JSON.stringify(shipmentTrackingNumbers(shipment)))changes.tracking_numbers=tracking_numbers;
      const data=await rpc('orders_correct_shipment',{p_order_id:id,p_revision:revision,
        p_shipment_id:form.dataset.shipment,p_item_id:form.dataset.lineId,p_cases:amounts.quantity,p_loose:amounts.loose_quantity,p_reason:reason.value,p_data:changes});
      state.actionDirty=false;
      $('action-dialog').close();
      await applyDetail(data,'出荷記録を訂正しました。');
    },'action-error');
    return;
  }
  if(form.id==='void-form'){await busy($('action-dialog'),async()=>{const data=await rpc('orders_void_shipment',{p_order_id:state.detail.header.id,p_revision:state.detail.header.revision,p_shipment_id:form.dataset.shipment,p_reason:form.elements.reason.value});state.actionDirty=false;$('action-dialog').close();await applyDetail(data,'出荷記録を取消しました。');},'action-error');}
});
$('order-dialog').addEventListener('cancel',event=>{event.preventDefault();closeOrder();});
$('progress-column-menu').addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.isComposing)return;
  event.preventDefault();
  const trigger=columnMenu?.trigger;
  $('progress-column-menu').hidePopover();
  trigger?.focus({preventScroll:true});
});
$('progress-column-menu').addEventListener('toggle',()=>{if(!$('progress-column-menu').matches(':popover-open'))columnMenu=null;updateColumnIndicators();});
document.addEventListener('pointerdown',event=>{
  if(openDraftPicker&&event.target!==openDraftPicker.input&&!openDraftPicker.menu.contains(event.target))closeDraftChoices();
});
document.addEventListener('scroll',event=>{
  if(columnMenu&&$('progress-column-menu').matches(':popover-open')&&!$('progress-column-menu').contains(event.target))placeColumnMenu();
  if(openDraftPicker&&!openDraftPicker.menu.contains(event.target))placeDraftChoices();
},true);
window.addEventListener('resize',placeColumnMenu);
window.addEventListener('resize',placeDraftChoices);
window.visualViewport?.addEventListener('resize',placeColumnMenu);
window.visualViewport?.addEventListener('resize',placeDraftChoices);
window.visualViewport?.addEventListener('scroll',placeColumnMenu);
window.visualViewport?.addEventListener('scroll',placeDraftChoices);
$('action-dialog').addEventListener('cancel',event=>{event.preventDefault();closeAction();});
$('image-dialog').addEventListener('cancel',event=>{if(event.currentTarget.getAttribute('aria-busy')==='true')event.preventDefault();});
$('image-dialog').addEventListener('close',()=>{photoEdit=null;if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl='';}$('image-dialog').querySelector('.image-body').replaceChildren();});
$('action-dialog').addEventListener('close',releaseProductImport);
$('action-dialog').addEventListener('close',()=>unobserveProductPhotos($('action-body')));
$('order-dialog').addEventListener('close',()=>unobserveProductPhotos($('order-body')));
$('action-dialog').addEventListener('close',()=>{clientImportRows=[];});
$('image-dialog').addEventListener('click',event=>{
  if(event.target!==event.currentTarget||event.currentTarget.getAttribute('aria-busy')==='true')return;
  const rect=event.currentTarget.getBoundingClientRect();
  if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.currentTarget.close();
});
function progressDayChanged(){
  return ['progress','shipping'].includes(state.view)&&state.progressDay!==tokyoDay();
}

async function synchronize({dayOnly=false,reconnected=false}={}){
  if(!state.session||!state.boot||state.syncing||document.hidden)return;
  if(!reconnected&&state.lastVersionCheck!==null&&Date.now()-state.lastVersionCheck<syncInterval)dayOnly=true;
  if(document.activeElement?.closest('#filter-form,#master-filter,[data-draft-choice]'))dayOnly=true;
  if(dayOnly&&!progressDayChanged())return;
  state.syncing=true;
  try{
    if(dayOnly){
      await loadList();
      if(!progressDayChanged())syncLabel();
      return;
    }
    state.lastVersionCheck=Date.now();
    const result=await rpc('orders_version');
    void refreshMaterialStock();
    const permissionsChanged=['canOperate','canApprove','canMaster'].some(key=>result[key]!==state.boot[key]);
    if(result.version!==state.version||permissionsChanged){
      await bootstrap();
      await loadList();
      if(state.detail&&$('order-dialog').open&&!state.draft){
        const fresh=await rpc('orders_detail',{p_order_id:state.detail.header.id});
        const order=$('order-dialog');
        if(!order.open||state.draft||fresh.header.id!==state.detail?.header.id||order.getAttribute('aria-busy')==='true')return;
        if(fresh.header.revision>state.detail.header.revision){
          if(!state.dirty&&!$('action-dialog').open){state.detail=fresh;state.detailNotice='';renderDetail();}
          else $('order-subtitle').textContent='他の担当者が更新しました';
        }else if(permissionsChanged)renderDetail();
      }
    }
    if(progressDayChanged())await loadList();
    syncLabel();
  }catch{syncLabel(true);}
  finally{state.syncing=false;}
}

function scheduleProgressDayRefresh(){
  const nextMidnight=(tokyoDay()+1)*dayMillis-tokyoOffsetMillis;
  setTimeout(()=>{
    void synchronize({dayOnly:true});
    scheduleProgressDayRefresh();
  },nextMidnight-Date.now()+100);
}
async function start(){try{state.session=await auth.session();if(!state.session){if(!auth.getToken()){location.replace('../menu.html');return;}throw new Error('ログインを確認できません。接続を確認してください。');}if(!auth.allows(state.session,'black_garlic_shipping')){location.replace('../menu.html');return;}$('businessLogout').hidden=false;$('worker').textContent=state.session.workerName+' / '+({admin:'管理者',operator:'作業者',viewer:'閲覧者'}[state.session.permissions.black_garlic_shipping]||'');await bootstrap();restoreProgressPreferences();await activateView('progress');syncLabel();}catch(error){$('view').removeAttribute('aria-busy');$('view').innerHTML=`<div class="connection-error"><p>${esc(error.message)}</p><button type="button" class="secondary" data-action="retry">${icon('refresh')}再試行</button></div>`;syncLabel(true);}}
document.addEventListener('click',event=>{if(event.target.closest('[data-action="retry"]'))void start();});
window.addEventListener('online',()=>void synchronize({reconnected:true}));
document.addEventListener('visibilitychange',()=>{if(!document.hidden){updateHeaderClock();void synchronize();}});
const appHeader=document.querySelector('.app-header');
new ResizeObserver(()=>document.documentElement.style.setProperty('--order-header-height',`${appHeader.offsetHeight}px`)).observe(appHeader);
updateHeaderClock();
setInterval(()=>void synchronize(),syncInterval);
scheduleProgressDayRefresh();
setInterval(()=>{if(!document.hidden)void auth.session();},240000);
void start().then(()=>{if(state.boot)void refreshMaterialStock();});
