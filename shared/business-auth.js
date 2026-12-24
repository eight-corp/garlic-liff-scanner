(function () {
  'use strict';
  const storageKey = 'business.session.v1';
  const reminderUrl = typeof document !== 'undefined' && document.currentScript?.hasAttribute('data-migration-reminder')
    ? new URL('business-migration-reminder.js?v=1', document.currentScript.src).href : '';
  let baseUrl = '', apiKey = '';
  const getToken = () => {
    try {
      let token=localStorage.getItem(storageKey)||'';
      if(!token){token=sessionStorage.getItem(storageKey)||'';if(token){localStorage.setItem(storageKey,token);sessionStorage.removeItem(storageKey);}}
      return token;
    } catch { try{return sessionStorage.getItem(storageKey)||'';}catch{return '';} }
  };
  const setToken = token => {
    try{if(token)localStorage.setItem(storageKey,token);else localStorage.removeItem(storageKey);}catch{}
    try{sessionStorage.removeItem(storageKey);}catch{}
  };
  const nativeFetch = window.fetch.bind(window);
  async function authorizedFetch(input, init = {}) {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init.headers).forEach((value,key)=>headers.set(key,value));
    const token=getToken();
    const target=new URL(input instanceof Request?input.url:String(input),location.href);
    if (token && baseUrl && target.origin===new URL(baseUrl).origin) headers.set('x-business-session',token);
    return nativeFetch(input,{...init,headers});
  }
  async function rpc(name,args={},accessToken=apiKey) {
    const response=await authorizedFetch(baseUrl+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:apiKey,Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify(args)});
    const data=await response.json();
    if(!response.ok || data?.ok===false) {
      const error=new Error(data.error||data.message||'処理に失敗しました。');
      error.invalidSession=response.ok && name==='business_session' && data?.ok===false;
      throw error;
    }
    return data;
  }
  function showMigrationReminder(session){
    if(reminderUrl&&session?.loginMigrationRequired===true){
      void import(reminderUrl).then(module=>module.showLoginMigrationReminder(session)).catch(()=>{});
    }
    return session;
  }
  window.BusinessAuth={
    init(url,key){baseUrl=url;apiKey=key;},authorizedFetch,rpc,getToken,setToken,
    async mode(app){
      // Only a missing RPC means a not-yet-installed migration. Network errors fail closed.
      const response=await nativeFetch(baseUrl+'/rest/v1/rpc/business_app_mode',{method:'POST',headers:{apikey:apiKey,Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},body:JSON.stringify({p_app_id:app})});
      const data=await response.json();
      if(response.status===404&&data.code==='PGRST202')return false;
      if(!response.ok)throw new Error(data.message||'共通認証の状態を確認できません。');
      return data===true;
    },
    users:app=>rpc('business_login_users',{p_app_id:app}),
    async login(workerId,pin,app){const data=await rpc('business_login',{p_worker_id:workerId,p_pin:pin,p_app_id:app});setToken(data.token);return showMigrationReminder(await rpc('business_session'));},
    async exchangeLogin(accessToken,app){const data=await rpc('business_mfa_exchange',{p_app_id:app},accessToken);setToken(data.token);return rpc('business_session');},
    async sendEmailLoginCode(challenge,accessToken){
      const response=await authorizedFetch(baseUrl+'/functions/v1/business-email-mfa',{
        method:'POST',headers:{apikey:apiKey,Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify({action:'send',challenge}),
      });
      const data=await response.json();
      if(!response.ok||!data.ok)throw new Error(data.error||'認証メールを送信できませんでした。');
    },
    async exchangeEmailLogin(challenge,code,app){
      const response=await authorizedFetch(baseUrl+'/functions/v1/business-email-mfa',{
        method:'POST',headers:{apikey:apiKey,'Content-Type':'application/json'},body:JSON.stringify({challenge,code,app}),
      });
      const data=await response.json();
      if(!response.ok||!data.ok)throw new Error(data.error||'メール認証を完了できませんでした。');
      setToken(data.token);return rpc('business_session');
    },
    async manageMfa(action,workerId,expectedEmail){
      const response=await authorizedFetch(baseUrl+'/functions/v1/business-mfa-admin',{
        method:'POST',headers:{apikey:apiKey,'Content-Type':'application/json'},body:JSON.stringify({action,workerId,expectedEmail}),
      });
      const data=await response.json();
      if(!response.ok || !data.ok)throw new Error(data.error||'認証設定を更新できませんでした。');
      return data;
    },
    async session(){if(!getToken())return null;try{return showMigrationReminder(await rpc('business_session'));}catch(error){if(error.invalidSession)setToken('');return null;}},
    async logout(){try{await rpc('business_logout');}finally{setToken('');}},
    allows(session,app,minimum='viewer'){const levels={admin:3,operator:2,viewer:1};return (levels[session?.permissions?.[app]]||0)>=(levels[minimum]||99);}
  };
  window.addEventListener('storage',event=>{if(event.key===storageKey)location.reload();});
})();
