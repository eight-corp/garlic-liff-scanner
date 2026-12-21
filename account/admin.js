'use strict';
const auth=window.BusinessAuth;
auth.init(window.BusinessConfig.url,window.BusinessConfig.key);
const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
let current=null,data=null,pinTargetFormId='',statusTimer=0,activeOrderDirty=false;
let loginEmails=new Map();
let detailWorkerId='';
const roleOptions=[['','利用不可'],['admin','管理者'],['operator','作業者'],['viewer','閲覧者']];
const shortNames={garlic_fridge:'冷蔵庫',black_garlic:'室管理',black_garlic_shipping:'注文管理',order_approval:'注文承認',garlic_drying:'乾燥設備',frozen_ingredients:'資材在庫',purchase_statements:'仕切書読込',rice_shipping:'米穀検査',garlic_purchase:'にんにく仕入'};
const gasApps=new Set(['garlic_drying']);
const plannedApps=new Set();
const lastUserKey='business.lastUser.v1';

function status(message,success=false){
 clearTimeout(statusTimer);
 const notice=$($('userSettingsDialog').open?'userSettingsStatus':'status');
 notice.textContent=message;
 notice.classList.toggle('success',success);
 if(message&&success)statusTimer=setTimeout(()=>{notice.textContent='';},5000);
}
function lastUser(){try{return localStorage.getItem(lastUserKey)||'';}catch{return '';}}
function rememberUser(workerId){try{localStorage.setItem(lastUserKey,workerId);}catch{}}
async function busy(form,fn){const buttons=[...form.querySelectorAll('button')];buttons.forEach(button=>button.disabled=true);let succeeded=false;try{status('');await fn();succeeded=true;}catch(error){status(error.message);}finally{buttons.forEach(button=>button.disabled=false);}return succeeded;}
async function showLogin(){current=null;$('logout').hidden=true;if($('userSettingsDialog').open)$('userSettingsDialog').close();$('managementPanel').hidden=true;$('loginPanel').hidden=false;const users=await auth.users('management');$('loginUser').innerHTML=users.map(user=>`<option value="${esc(user.workerId)}">${esc(user.workerName)}</option>`).join('');const remembered=lastUser();if(users.some(user=>user.workerId===remembered))$('loginUser').value=remembered;}
async function refresh(){
 current=await auth.session();if(!current?.systemAdmin){await showLogin();return;}
 const [adminData,emails]=await Promise.all([auth.rpc('business_admin_data'),auth.rpc('business_admin_login_emails')]);
 data=adminData;
 loginEmails=new Map(Object.entries(emails));
 const approval=data.apps.find(app=>app.app_id==='order_approval');
 if(approval){
  data.apps=data.apps.filter(app=>app.app_id!=='order_approval');
  const orderIndex=data.apps.findIndex(app=>app.app_id==='black_garlic_shipping');
  data.apps.splice(orderIndex<0?data.apps.length:orderIndex+1,0,approval);
 }
 activeOrderDirty=false;
 $('logout').hidden=false;$('loginPanel').hidden=true;$('managementPanel').hidden=false;$('signedIn').textContent=current.workerName+'（全体管理者）';render();
}

function appHeaders(){return data.apps.map(app=>`<th scope="col" data-app-header="${esc(app.app_id)}">${esc(shortNames[app.app_id]||app.app_name)}<span class="app-state">${app.app_id==='black_garlic_shipping'?'アクセス権':app.app_id==='order_approval'?'承認権限':app.migrated?'切替済':plannedApps.has(app.app_id)?'準備中':gasApps.has(app.app_id)?'GAS版':'未移行'}</span></th>`).join('');}
function permissionControl(user,app,formId){
 if(app.app_id==='order_approval')return `<input class="compact-check" type="checkbox" form="${formId}" data-app="order_approval" value="operator" aria-label="注文承認の権限" ${['operator','admin'].includes(user.permissions?.order_approval)?'checked':''}>`;
 return `<select class="cell-input" form="${formId}" data-app="${esc(app.app_id)}" aria-label="${app.app_id==='black_garlic_shipping'?'注文管理のアクセス権':esc(app.app_name)+'の権限'}">${roleOptions.map(([value,label])=>`<option value="${value}" ${value===(user.permissions?.[app.app_id]||'')?'selected':''}>${label}</option>`).join('')}</select>`;
}
function permissionCell(user,app,formId){
 return `<td class="role-cell">${permissionControl(user,app,formId)}</td>`;
}
function mfaActions(user){
 const action=user.pendingLoginEmail?'email_change':'invite';
 const mailLabel=user.pendingLoginEmail?(user.pendingAuthLinked?'変更先へメールを再送':'変更先へ招待メールを送る')
  :user.migrated?'ログイン再設定メールを送る':user.authLinked?'招待メールを再送':'招待メールを送る';
 const invite=user.enabled&&user.loginEmail?`<button class="secondary" type="button" data-mfa="${action}" data-user-id="${esc(user.workerId)}">${mailLabel}</button>`:'';
 const reset=user.enabled&&user.migrated&&user.mfaMethod!=='email'&&user.workerId!==current?.workerId?`<button class="secondary" type="button" data-mfa="reset" data-user-id="${esc(user.workerId)}">認証アプリをリセット</button>`:'';
 const label=user.resetPending?'リセット保留':user.pendingLoginEmail?'メール変更待ち':user.migrated?'切り替え済み':user.authLinked?'招待済み':user.loginEmail?'招待前':'メール未登録';
 return `<span class="pin-state">新ログイン：${label}</span>${invite}${reset}`;
}
function pinCell(user,formId,isNew){
 if(isNew||user.modernOnly)return '<td class="pin-cell">―</td>';
 return `${pinCell(user,formId,isNew)}`;
}
function loginEmailCell(user,isNew,formId){
 const value=user.pendingLoginEmail||loginEmails.get(user.workerId)||'';
 const label=user.workerName?user.workerName+'のログイン用メールアドレス':'ログイン用メールアドレス';
 return `<td class="login-email-cell"><input type="email" aria-label="${esc(label)}" form="${formId}" name="loginEmail" class="cell-input" maxlength="254" value="${esc(value)}" ${isNew?'required':''}>${isNew?'':mfaActions(user)}</td>`;
}
function mfaMethodControl(user,formId){
 return `<select class="cell-input" form="${formId}" name="mfaMethod" aria-label="二次認証方式"><option value="totp" ${user.mfaMethod!=='email'?'selected':''}>認証アプリ</option><option value="email" ${user.mfaMethod==='email'?'selected':''}>メール</option></select>`;
}
function userRow(user,key,isNew=false,reorderable=false,index=0,total=0){
 const formId=`user-form-${key}`;
 const idCell=isNew?`<input class="cell-input" form="${formId}" name="workerId" aria-label="ユーザーID" required>`:`<button type="button" class="secondary user-id-button" data-user-settings="${esc(user.workerId)}" title="${esc(user.workerId)}">${esc(user.workerId)}</button><input form="${formId}" name="workerId" type="hidden" value="${esc(user.workerId)}">`;
 const orderCell=reorderable?`<button type="button" class="secondary order-button" data-move-user="${esc(user.workerId)}" data-direction="up" aria-label="${esc(user.workerName)}を上へ" ${index===0?'disabled':''}>↑</button><button type="button" class="secondary order-button" data-move-user="${esc(user.workerId)}" data-direction="down" aria-label="${esc(user.workerName)}を下へ" ${index===total-1?'disabled':''}>↓</button>`:'―';
 return `<tr><td class="order-cell">${orderCell}</td><td class="id-cell">${idCell}</td><td class="name-cell" data-worker-name="${esc(user.workerName)}"><input class="cell-input" form="${formId}" name="workerName" value="${esc(user.workerName)}" aria-label="氏名" required></td>${loginEmailCell(user,isNew,formId)}<td>${mfaMethodControl(user,formId)}</td><td><input class="compact-check" form="${formId}" name="enabled" type="checkbox" aria-label="共通管理で有効" ${user.enabled?'checked':''}></td>${data.apps.map(app=>permissionCell(user,app,formId)).join('')}<td class="pin-cell"><button type="button" class="secondary" data-pin-form="${formId}">${user.pinSet?'変更':'設定'}</button><span class="pin-state">${user.pinSet?'設定済':'未設定'}</span></td><td class="system-cell">${isNew?'―':`<button type="button" class="secondary" data-system="${user.systemAdmin?'false':'true'}" data-form-id="${formId}">${user.systemAdmin?'解除':'設定'}</button>${user.systemAdmin?'<span class="admin-mark"> 管理者</span>':''}`}</td><td class="action-cell"><form id="${formId}" data-user="${esc(user.workerId)}" data-new="${isNew}" data-pin-set="${user.pinSet}"><input name="pin" type="hidden"><input name="pinConfirm" type="hidden"><button class="save-button">${isNew?'追加':'保存'}</button></form></td></tr>`;
}
function renderUserSettings(){
 const user=data.users.find(item=>item.workerId===detailWorkerId);
 if(!user)return false;
 const formId='user-form-settings';
 $('userSettingsBody').innerHTML=`
 <form id="${formId}" class="user-settings-card" data-user="${esc(user.workerId)}" data-pin-set="${user.pinSet}">
   <p>ユーザーID　${esc(user.workerId)}</p>
   <input name="workerId" type="hidden" value="${esc(user.workerId)}">
   <input name="pin" type="hidden"><input name="pinConfirm" type="hidden">
   <div class="grid">
     <label>氏名<input name="workerName" value="${esc(user.workerName)}" required></label>
     <label>ログイン用メールアドレス<input type="email" name="loginEmail" value="${esc(user.pendingLoginEmail||loginEmails.get(user.workerId)||'')}" maxlength="254"></label>
     <label>二次認証方式${mfaMethodControl(user,formId)}</label>
     <label><input type="checkbox" name="enabled" ${user.enabled?'checked':''}> 共通管理で有効</label>
   </div>
   ${user.migrated?'<p class="muted">メールアドレスを変更したら、保存して「変更先へ招待メールを送る」を押してください。本人が新しい宛先で設定を完了するまで、現在のメールアドレスでログインできます。'+(user.pendingLoginEmail?' 現在の宛先：'+esc(user.loginEmail):'')+'</p>':''}
   <fieldset><legend>各アプリの権限</legend><div class="grid">
     ${data.apps.map(app=>`<label>${esc(shortNames[app.app_id]||app.app_name)}${permissionControl(user,app,formId)}</label>`).join('')}
   </div></fieldset>
   <div class="row">
     ${user.modernOnly?'':`<button type="button" class="secondary" data-pin-form="${formId}">共通PINを${user.pinSet?'変更':'設定'}</button>`}
     ${mfaActions(user)}
     <button type="button" class="secondary" data-system="${!user.systemAdmin}" data-form-id="${formId}">${user.systemAdmin?'全体管理者を解除':'全体管理者に設定'}</button>
     <button class="save-button">保存</button>
   </div>
 </form>`;
 return true;
}
function userTable(users,prefix,isNew=false,reorderable=false){
 if(!users.length)return '<p class="empty">該当するユーザーはいません。</p>';
 return `<div class="table-wrap"><table><thead><tr><th>表示順</th><th>ID</th><th>氏名</th><th>ログイン用メールアドレス</th><th>二次認証方式</th><th>有効</th>${appHeaders()}<th>共通PIN</th><th>全体管理</th><th>保存</th></tr></thead><tbody>${users.map((user,index)=>userRow(user,`${prefix}-${index}`,isNew,reorderable,index,users.length)).join('')}</tbody></table></div>`;
}
function render(){
 const filter=$('filter').value.trim();
 const visible=data.users.filter(user=>!filter||user.workerId.includes(filter)||user.workerName.includes(filter));
 const active=visible.filter(user=>user.enabled),inactive=visible.filter(user=>!user.enabled);
 $('activeUsers').innerHTML=userTable(active,'active',false,!filter);
 $('inactiveUsers').innerHTML=userTable(inactive,'inactive');
 $('activeCount').textContent=`${active.length}名`;
 $('inactiveCount').textContent=`${inactive.length}名`;
 $('inactiveSection').hidden=!inactive.length;
 if(filter&&inactive.length)$('inactiveSection').open=true;
 $('newUser').innerHTML=userTable([{workerId:'',workerName:'',enabled:true,permissions:{},pinSet:false,mfaMethod:'email'}],'new',true);
 $('saveActiveOrder').disabled=!activeOrderDirty||Boolean(filter);
 if($('userSettingsDialog').open&&!renderUserSettings())$('userSettingsDialog').close();
}
function hasDirtyRows(){return Boolean(document.querySelector('#managementPanel .dirty-row'));}
function moveActiveUser(workerId,direction){
 if($('filter').value.trim()){status('表示順を変更する前に検索欄を空にしてください。');return;}
 if(hasDirtyRows()){status('先に各ユーザーの変更を保存してください。');return;}
 const active=data.users.filter(user=>user.enabled),inactive=data.users.filter(user=>!user.enabled);
 const index=active.findIndex(user=>user.workerId===workerId),target=index+(direction==='up'?-1:1);
 if(index<0||target<0||target>=active.length)return;
 [active[index],active[target]]=[active[target],active[index]];
 data.users=[...active,...inactive];activeOrderDirty=true;render();
}
function openPinDialog(button){
 pinTargetFormId=button.dataset.pinForm;
 const form=document.getElementById(pinTargetFormId);
 $('pinTargetName').textContent=form.elements.workerName.value;
 $('dialogPin').value='';$('dialogPinConfirm').value='';$('pinDialogError').textContent='';
 $('pinDialog').showModal();$('dialogPin').focus();
}
function markDirty(form){
 const row=form?.closest('tr, .user-settings-card'),button=form?.querySelector('.save-button');
 if(!row||!button)return;
 row.classList.remove('saved-row');row.classList.add('dirty-row');
 button.textContent=form.dataset.new==='true'?'追加':'変更を保存';
}
function markSaved(workerId){
 const form=$('userSettingsDialog').open?$('user-form-settings'):[...document.querySelectorAll('form[data-user]')].find(item=>item.dataset.user===workerId);
 const row=form?.closest('tr, .user-settings-card'),button=form?.querySelector('.save-button');
 if(!row||!button)return;
 row.classList.add('saved-row');button.textContent='保存済み ✓';
 setTimeout(()=>{if(!row.isConnected)return;row.classList.remove('saved-row');button.textContent='保存';},5000);
}

$('filter').addEventListener('input',render);
$('loginForm').addEventListener('submit',event=>{event.preventDefault();busy(event.currentTarget,async()=>{const workerId=$('loginUser').value;await auth.login(workerId,$('loginPin').value,'management');rememberUser(workerId);$('loginPin').value='';await refresh();});});
$('setupForm').addEventListener('submit',event=>{event.preventDefault();busy(event.currentTarget,async()=>{if($('setupPin').value!==$('setupPinConfirm').value)throw new Error('確認用PINが一致しません。');auth.setToken($('setupToken').value.trim());try{await auth.rpc('business_setup_pin',{p_pin:$('setupPin').value});}finally{auth.setToken('');}$('setupForm').reset();await showLogin();status('初期設定が完了しました。新しい共通PINでログインしてください。',true);});});
$('refresh').addEventListener('click',()=>busy($('managementPanel'),refresh));
$('saveActiveOrder').addEventListener('click',event=>busy(event.currentTarget,async()=>{
 if(hasDirtyRows())throw new Error('先に各ユーザーの変更を保存してください。');
 const workerIds=data.users.filter(user=>user.enabled).map(user=>user.workerId);
 await auth.rpc('business_admin_reorder_users',{p_worker_ids:workerIds});
 await refresh();status('有効ユーザーの表示順を保存しました。',true);
}));
$('pinCancel').addEventListener('click',()=>$('pinDialog').close());
$('pinApply').addEventListener('click',()=>{const pin=$('dialogPin').value,confirmation=$('dialogPinConfirm').value;if(!/^[0-9]{6,12}$/.test(pin)){$('pinDialogError').textContent='共通PINは6～12桁の数字です。';return;}if(pin!==confirmation){$('pinDialogError').textContent='確認用PINが一致しません。';return;}const form=document.getElementById(pinTargetFormId);form.elements.pin.value=pin;form.elements.pinConfirm.value=confirmation;document.querySelector(`[data-pin-form="${pinTargetFormId}"]`).textContent='変更あり';markDirty(form);$('pinDialog').close();status('PINを入力しました。右端の「変更を保存」を押してください。',true);});
$('managementPanel').addEventListener('input',event=>{
 const input=event.target;
 const nameCell=input.closest('.name-cell');
 if(nameCell)nameCell.dataset.workerName=input.value;
 if(input.form?.matches('form[data-user]'))markDirty(input.form);
});
$('managementPanel').addEventListener('change',event=>{const form=event.target.form;if(form?.matches('form[data-user]'))markDirty(form);});
$('managementPanel').addEventListener('submit',async event=>{
 if(!event.target.matches('form[data-user]'))return;
 event.preventDefault();
 const form=event.target,isNew=form.dataset.new==='true';
 const values=new FormData(form),workerId=String(values.get('workerId')).trim();
 const email=String(values.get('loginEmail')||'').trim();
 const user=!isNew&&data.users.find(item=>item.workerId===workerId);
 const previousEmail=user?.pendingLoginEmail||loginEmails.get(workerId)||null;
 const method=String(values.get('mfaMethod')||(isNew?'email':'totp')),previousMethod=user?.mfaMethod||'totp';
 const changesMethod=!isNew&&method!==previousMethod;
 const cancelsInvite=user?.authLinked&&!user.migrated&&email.toLowerCase()!==(previousEmail||'').toLowerCase();
 const stagesChange=user?.migrated&&email.toLowerCase()!==(previousEmail||'').toLowerCase();
 if(cancelsInvite&&!confirm('メールアドレスを変更すると、送信済みの招待は業務メニューで使えなくなります。変更を保存しますか？'))return;
 if(changesMethod&&user?.migrated&&!confirm('二次認証方式を変更すると対象ユーザーは再ログインが必要になります。保存しますか？'))return;
 const saveButton=form.querySelector('.save-button');
 saveButton.textContent=isNew?'追加中…':'保存中…';
 const succeeded=await busy(form,async()=>{
 if(values.get('pin')!==values.get('pinConfirm'))throw new Error('確認用PINが一致しません。');
 if(isNew&&!email)throw new Error('ログイン用メールアドレスを入力してください。');
 const permissions=Object.fromEntries([...form.elements].filter(element=>element.dataset?.app).map(control=>[control.dataset.app,control.type==='checkbox'?(control.checked?'operator':''):control.value]));
 const args={p_worker_id:workerId,p_worker_name:String(values.get('workerName')).trim(),p_enabled:values.get('enabled')==='on',p_permissions:permissions,p_new_pin:values.get('pin')||null};
 await auth.rpc('business_admin_save_profile_mfa',{
  ...args,p_login_email:email,p_expected_login_email:previousEmail,p_is_new:isNew,p_mfa_method:method,p_expected_mfa_method:previousMethod,
 });
 if(changesMethod&&user?.migrated&&workerId===current?.workerId){auth.setToken('');location.replace('../menu.html?login=modern&target=management');return;}
 await refresh();markSaved(workerId);
 if(cancelsInvite)status(email?'メールアドレスを変更しました。新しい宛先に招待メールを送ってください。':'メールアドレスを削除し、招待を解除しました。',true);
 else if(stagesChange)status(email.toLowerCase()===user.loginEmail?'メールアドレスの変更を取り消しました。':'変更先を保存しました。変更先へ招待メールを送ってください。',true);
 else status(isNew?'ユーザーを追加しました。':'保存しました。',true);
 });if(!succeeded&&saveButton.isConnected)saveButton.textContent=isNew?'追加':'変更を保存';});
$('managementPanel').addEventListener('click',event=>{const moveButton=event.target.closest('[data-move-user]');if(moveButton){moveActiveUser(moveButton.dataset.moveUser,moveButton.dataset.direction);return;}const pinButton=event.target.closest('[data-pin-form]');if(pinButton){openPinDialog(pinButton);return;}const button=event.target.closest('[data-system]');if(!button)return;const form=document.getElementById(button.dataset.formId);busy(form,async()=>{if(!confirm((button.dataset.system==='true'?'全体管理者に設定':'全体管理者を解除')+'：'+form.elements.workerName.value+'。実行しますか？'))return;await auth.rpc('business_admin_set_system_admin',{p_worker_id:form.dataset.user,p_enabled:button.dataset.system==='true'});await refresh();status('全体管理者の設定を更新しました。',true);});});
$('managementPanel').addEventListener('click',event=>{
 const button=event.target.closest('[data-user-settings]');
 if(!button)return;
 detailWorkerId=button.dataset.userSettings;
 $('userSettingsStatus').textContent='';
 if(renderUserSettings())$('userSettingsDialog').showModal();
});
$('closeUserSettings').addEventListener('click',()=>$('userSettingsDialog').close());
$('userSettingsDialog').addEventListener('close',()=>{detailWorkerId='';$('userSettingsBody').replaceChildren();});
$('managementPanel').addEventListener('click',event=>{
 const button=event.target.closest('[data-mfa]');if(!button)return;
 if(hasDirtyRows()){status('先にユーザー情報の変更を保存してください。');return;}
 const user=data.users.find(item=>item.workerId===button.dataset.userId);if(!user)return;
 const action=button.dataset.mfa;
 const reset=action==='reset';
 const address=action==='email_change'?user.pendingLoginEmail:user.loginEmail;
 const message=reset
  ?user.workerName+'さんの本人確認を済ませましたか？ 認証アプリとログイン中のセッションを無効にします。新しいスマホの認証アプリを登録し直せます。'
  :'本人のメールアドレスを確認してください。'+address+' 宛てにログイン設定用のメールを送りますか？';
 if(!confirm(message))return;
 void busy(button.closest('tr, form'),async()=>{
  const result=await auth.manageMfa(action,user.workerId,address);
  await refresh();
  status(reset?'認証アプリをリセットしました。':result.mailType==='recovery'?'ログイン再設定メールを送信しました。':'招待メールを送信しました。',true);
 });
});
refresh().catch(error=>status(error.message));
