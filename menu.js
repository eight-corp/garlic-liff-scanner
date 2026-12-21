'use strict';
const auth=window.BusinessAuth;
auth.init(window.BusinessConfig.url,window.BusinessConfig.key);
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const appIds=['garlic_fridge','black_garlic','black_garlic_shipping','garlic_drying','frozen_ingredients','purchase_statements','rice_shipping','garlic_purchase'];
const roleNames={admin:'管理者',operator:'作業者',viewer:'閲覧者'};
const lastUserKey='business.lastUser.v1';
const purchaseReceipt=new URLSearchParams(location.search).get('purchasePrice');
let loginUsers=new Map();
const seenMigrationGuide=new Set();

function openLoginMigrationGuide(){
 const dialog=$('loginMigrationGuide');
 if(!dialog.open)dialog.showModal();
}
function offerLoginMigrationGuide(workerId,freshLogin,invited){
 const key='business.loginMigrationGuide.v2:'+workerId+(invited?':invited':':pending');
 let seen=seenMigrationGuide.has(key);
 try{seen=seen||sessionStorage.getItem(key)==='seen';}catch{}
 if(seen&&!freshLogin)return;
 seenMigrationGuide.add(key);
 try{sessionStorage.setItem(key,'seen');}catch{}
 openLoginMigrationGuide();
}

function setStatus(message,target='status'){$(target).textContent=message;}
function lastUser(){try{return localStorage.getItem(lastUserKey)||'';}catch{return '';}}
function rememberUser(workerId){try{localStorage.setItem(lastUserKey,workerId);}catch{}}
async function loadLoginUsers(){
 const scopes=['management',...appIds];
 const lists=await Promise.all(scopes.map(appId=>auth.users(appId).then(users=>({appId,users}))));
 loginUsers=new Map();
 for(const {appId,users} of lists)for(const user of users)if(!loginUsers.has(user.workerId))loginUsers.set(user.workerId,{...user,appId});
 const sortedUsers=[...loginUsers.values()].sort((a,b)=>a.displayOrder-b.displayOrder||a.workerId.localeCompare(b.workerId,'en'));
 $('loginUser').innerHTML=sortedUsers.map(user=>`<option value="${esc(user.workerId)}">${esc(user.workerName)}</option>`).join('');
 $('loginForm').hidden=!loginUsers.size;
 const remembered=lastUser();if(loginUsers.has(remembered))$('loginUser').value=remembered;
}
async function showLogin(){
 $('menuPanel').hidden=true;$('loginPanel').hidden=false;
 await loadLoginUsers();
}
async function showMenu(session,freshLogin=false){
 if(/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{2}[1-9]\d{0,9})$/i.test(purchaseReceipt??'')){
  location.replace('./p.html#'+purchaseReceipt);
  return;
 }
 $('loginPanel').hidden=true;$('menuPanel').hidden=false;
 $('modernSetupGuide').hidden=true;
 $('openLoginMigrationGuide').hidden=true;
 let offerMigration=false;
 let invited=false;
 try{
  const loginState=await auth.rpc('business_mfa_status');
  $('modernSetupGuide').hidden=loginState.modern;
  $('openLoginMigrationGuide').hidden=loginState.modern;
  $('migrationInvitationPending').hidden=loginState.ready;
  $('startMigrationFromGuide').hidden=!loginState.ready;
  offerMigration=!loginState.modern;
  invited=loginState.ready;
  $('modernInvitationPending').hidden=loginState.ready;
  $('startModernSetup').disabled=!loginState.ready;
  $('startModernSetup').title=loginState.ready?'':'全体管理者に招待メールの送信を依頼してください。';
 }catch{}
 $('signedIn').textContent=`${session.workerName}（ログイン中）`;
 let visible=0;
 document.querySelectorAll('.card[data-app]').forEach(card=>{
  const role=session.permissions?.[card.dataset.app]||'';
  const allowed=!!role&&(!card.dataset.minRole||auth.allows(session,card.dataset.app,card.dataset.minRole));
  card.hidden=!allowed;
  let badge=card.querySelector('.role');
  if(allowed){visible++;if(!badge){badge=document.createElement('span');badge.className='role';card.querySelector('.description').after(badge);}badge.textContent=roleNames[role]||role;}
 });
 $('managementLink').hidden=!session.systemAdmin;
 $('noApps').hidden=visible>0;
 if(offerMigration&&!$('modernDialog').open)offerLoginMigrationGuide(session.workerId,freshLogin,invited);
}
async function refresh(){
 const session=await auth.session();
 if(session){await showMenu(session);return;}
 await showLogin();
}

$('loginForm').addEventListener('submit',async event=>{
 event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;setStatus('');
 try{const user=loginUsers.get($('loginUser').value);if(!user)throw new Error('ユーザーを選択してください。');const session=await auth.login(user.workerId,$('loginPin').value,user.appId);rememberUser(user.workerId);$('loginPin').value='';await showMenu(session,true);}
 catch(error){setStatus(error.message);}
 finally{button.disabled=false;}
});
$('logout').addEventListener('click',async()=>{
 if(!confirm('ログアウトしますか？'))return;
 const button=$('logout');
 button.disabled=true;
 try{
  try{await auth.logout();}catch{}
  await showLogin();
  setStatus('ログアウトしました。');
 }catch(error){setStatus(error.message);}
 finally{button.disabled=false;}
});
$('openLoginMigrationGuide').addEventListener('click',openLoginMigrationGuide);
$('modernLogin').addEventListener('click',()=>window.BusinessLoginMfa.open());
$('startModernSetup').addEventListener('click',()=>window.BusinessLoginMfa.open('パスワードを設定済みの方は、登録したメールアドレスとパスワードを入力してください。初回は招待メールの「Accept invitation」から始めてください。'));
$('startMigrationFromGuide').addEventListener('click',()=>{
 $('loginMigrationGuide').close();
 window.BusinessLoginMfa.open('パスワードを設定済みの方は、登録したメールアドレスとパスワードを入力してください。初回は招待メールの「Accept invitation」から始めてください。');
});
const guide=new URLSearchParams(location.search).get('guide');
if(guide==='login'){
 $('loginPanel').hidden=true;
 $('loginGuidePage').append($('loginSetupGuide'));
 $('loginGuidePage').hidden=false;
 $('openSetupGuide').hidden=true;
 $('loginInstructions').open=true;
 document.title='初回登録の手順 | 業務管理メニュー';
}else if(guide==='authenticator'){
 $('loginPanel').hidden=true;
 const instructions=$('authenticatorInstructions');
 const page=$('loginGuidePage');
 page.classList.add('login-setup-guide');
 page.append(instructions);
 instructions.hidden=false;
 instructions.open=true;
 page.hidden=false;
 document.title='認証アプリ方式の手順 | 業務管理メニュー';
}else{
 void window.BusinessLoginMfa.start(showMenu);
 refresh().catch(error=>setStatus(error.message));
}
