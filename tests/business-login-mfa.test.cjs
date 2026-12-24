const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const requireOrders = createRequire(path.join(__dirname, '../orders/package.json'));
const { PGlite } = requireOrders('@electric-sql/pglite');
const { pgcrypto } = requireOrders('@electric-sql/pglite/contrib/pgcrypto');

test('standard authentication emails use text and retain invitation and recovery links', async () => {
  const {authMessages}=await import('../supabase/functions/business-auth-mail/messages.mjs');
  const project='https://project.example.test';
  const event=(type,extra={})=>({user:{email:'current@example.test',new_email:'new@example.test'},email_data:{email_action_type:type,token:'12345678',token_hash:'new-hash',token_hash_new:'old-hash',redirect_to:'https://eight-corp.github.io/garlic-liff-scanner/menu.html',...extra}});
  for(const type of ['magiclink','email','reauthentication']) {
    const [message]=authMessages(event(type),project);
    assert.match(message.text,/12345678/);
    assert.doesNotMatch(message.text,/<|https?:/);
    assert.equal(message.html,undefined);
    assert.equal(message.attachments,undefined);
  }
  for(const type of ['invite','signup','recovery']) {
    const [message]=authMessages(event(type),project);
    const link=new URL(message.text.match(/https:\S+/)[0]);
    assert.equal(link.pathname,'/auth/v1/verify');
    assert.equal(link.searchParams.get('token'),'new-hash');
    assert.equal(link.searchParams.get('type'),type);
  }
  const change=authMessages(event('email_change'),project);
  assert.deepEqual(change.map(message=>message.to),['current@example.test','new@example.test']);
  assert.match(change[0].text,/old-hash/);
  assert.match(change[1].text,/new-hash/);
  assert.equal(authMessages(event('email_change',{token_hash_new:''}),project).length,1);
  assert.throws(()=>authMessages(event('magiclink',{token:'invalid'}),project));
});

test('approved users switch individually, and only an administrator can enroll or reset another user', async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema extensions; create extension pgcrypto with schema extensions;
      create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,encrypted_password text);
      create table auth.sessions(id uuid primary key,user_id uuid,aal text,factor_id uuid,created_at timestamptz default now(),not_after timestamptz);
      create table auth.mfa_amr_claims(session_id uuid,authentication_method text);
      create table auth.mfa_factors(id uuid primary key,user_id uuid,factor_type text,status text,created_at timestamptz default now());
      create function auth.jwt() returns jsonb language sql stable as $$ select current_setting('request.jwt.claims',true)::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create table public.workers(worker_id text primary key,worker_name text,active boolean,role text,note text,display_order integer default 0);
      insert into public.workers values ('admin','全体管理者',true,'admin',''),('worker','登録名',true,'operator','');
    `);
    const sql = name => fs.readFileSync(path.join(__dirname, '../supabase', name), 'utf8');
    await db.exec(sql('common-users-001.sql'));
    await db.exec(sql('common-users-004-remove-legacy-pin-conflict.sql'));
    await db.exec(sql('common-users-007-login-display-order.sql'));
    await db.exec(`update business_private.users set system_admin=(worker_id='admin'),
      pin_hash=extensions.crypt('124578',extensions.gen_salt('bf',4));`);
    await db.exec(sql('migrations/20261217044526_business_login_email_preparation.sql'));
    await db.exec(sql('migrations/20261217045321_business_login_combined_profile_save.sql'));
    await db.exec(sql('migrations/20261217050151_business_login_mfa.sql'));
    await db.exec(sql('migrations/20261217051040_business_login_pending_email_correction.sql'));
    await db.exec(sql('migrations/20261217052821_business_session_rolling_expiry.sql'));
    await db.exec(sql('migrations/20261217054814_business_mfa_account_recovery.sql'));
    await db.exec(sql('migrations/20261221022644_business_email_mfa.sql'));
    await db.exec(sql('migrations/20261221032000_business_email_mfa_plain_text.sql'));
    await db.exec(sql('migrations/20261224001322_business_session_migration_notice.sql'));
    const call = (functionName, args = [], token = '', claims = {}, role = '') => db.transaction(async tx => {
      await tx.query("select set_config('request.headers',$1,true),set_config('request.jwt.claims',$2,true)", [
        JSON.stringify({ 'x-business-session': token }), JSON.stringify(claims),
      ]);
      if (role) await tx.exec('set local role ' + role);
      const bind = args.map((_, i) => '$'+(i+1)).join(',');
      return (await tx.query(`select public.${functionName}(${bind}) as data`,args)).rows[0].data;
    });
    const login = id => call('business_login',[id,'124578',id==='admin'?'management':'garlic_fridge']);
    const admin = (await login('admin')).token;
    const worker = (await login('worker')).token;
    assert.equal((await call('business_session',[],worker)).loginMigrationRequired,true);
    assert.equal((await call('business_session',[],worker)).loginInvitationReady,false);
    const secondPinSession = (await login('worker')).token;
    const expireIn = (token,seconds) => db.query(
      "update business_private.sessions set expires_at=now()+$2*interval '1 second' where token_hash=encode(extensions.digest($1,'sha256'),'hex')",
      [token,seconds],
    );
    const remaining = async token => Number((await db.query(
      "select extract(epoch from expires_at-now()) as ttl from business_private.sessions where token_hash=encode(extensions.digest($1,'sha256'),'hex')",
      [token],
    )).rows[0]?.ttl);
    await expireIn(worker,600);
    assert.equal((await call('business_session',[],worker)).ok,true);
    assert.ok(await remaining(worker)>11*3600);
    const expiredPin=(await login('worker')).token;
    await expireIn(expiredPin,-60);
    assert.equal((await call('business_session',[],expiredPin)).ok,false);
    assert.ok(await remaining(expiredPin)<0);
    const save = (id,email,token) => call('business_admin_save',[id,'登録名',true,'{"garlic_fridge":"operator"}',null,email],token);
    const target = (action,id,token,role) => call('business_mfa_admin_target',[id,action],token,{},role);
    const finish = (action,id,authId) => call('business_mfa_admin_complete',[id,action,authId],admin,{},'service_role');
    await assert.rejects(save('new','new@example.test',worker), /管理者/);
    await assert.rejects(target('invite','worker',admin,'anon'), /permission denied/);
    await assert.rejects(target('invite','worker',worker,'service_role'), /管理者/);
    await assert.rejects(call('business_admin_save',['new','新規',true,'{}','124578'],admin), /メールアドレス/);
    await save('new','new@example.test',admin);
    assert.equal((await login('new')).ok,false);
    const originalNewAuth = randomUUID();
    await db.query("insert into auth.users values($1,'new@example.test',now(),'test-hash')",[originalNewAuth]);
    await finish('invite','new',originalNewAuth);
    const correctEmail = (id,email,previous,token=admin) =>
      call('business_admin_set_login_email',[id,email,previous],token,{},'anon');
    await assert.rejects(correctEmail('new','corrected@example.test','new@example.test',worker), /管理者/);
    await assert.rejects(correctEmail('new','corrected@example.test','stale@example.test'), /別の管理者/);
    const oldInviteSession = randomUUID(), oldInviteFactor = randomUUID();
    await db.query("insert into auth.mfa_factors(id,user_id,factor_type,status) values($1,$2,'totp','verified')",[oldInviteFactor,originalNewAuth]);
    await db.query("insert into auth.sessions(id,user_id,aal,factor_id) values($1,$2,'aal2',$3)",[oldInviteSession,originalNewAuth,oldInviteFactor]);
    await call('business_admin_save_user_profile',['new','新規',true,'{}',null,'corrected@example.test','new@example.test',false],admin,{},'anon');
    assert.equal((await target('invite','new',admin,'service_role')).email,'corrected@example.test');
    await assert.rejects(finish('invite','new',originalNewAuth), /状態が変わりました/);
    await assert.rejects(call('business_mfa_exchange',['menu'],'',{sub:originalNewAuth,session_id:oldInviteSession,aal:'aal2'},'authenticated'), /認証状態/);
    const correctedAuth = randomUUID();
    await db.query("insert into auth.users values($1,'corrected@example.test',now(),'test-hash')",[correctedAuth]);
    await finish('invite','new',correctedAuth);
    await save('worker','Worker@example.test',admin);
    assert.equal((await target('invite','worker',admin,'service_role')).email,'worker@example.test');
    const authId = randomUUID();
    const addFactor = async () => {
      const session = randomUUID(), factor = randomUUID();
      await db.query("insert into auth.mfa_factors(id,user_id,factor_type,status) values($1,$2,'totp','verified')",[factor,authId]);
      await db.query("insert into auth.sessions(id,user_id,aal,factor_id) values($1,$2,'aal2',$3)",[session,authId,factor]);
      return { sub:authId, session_id:session, aal:'aal2' };
    };
    await db.query("insert into auth.users values($1,'worker@example.test',now(),'test-hash')",[authId]);
    await finish('invite','worker',authId);
    const claims = await addFactor();
    const exchange = (jwt,token='') => call('business_mfa_exchange',['menu'],token,jwt,'authenticated');
    await assert.rejects(exchange({...claims,aal:'aal1'},worker), /本人確認/);
    await assert.rejects(exchange(claims), /PINでログイン/);
    assert.equal((await login('worker')).ok,true);
    const modern = (await exchange(claims,worker)).token;
    assert.equal((await login('worker')).ok,false);
    assert.equal((await call('business_session',[],secondPinSession)).ok,false);
    await expireIn(modern,600);
    assert.equal((await call('business_session',[],modern)).workerName,'登録名');
    assert.ok(await remaining(modern)>29*86400);
    assert.equal((await call('business_login_users',['garlic_fridge'])).some(user=>user.workerId==='worker'),false);
    await assert.rejects(target('reset','worker',modern,'service_role'), /管理者/);
    await target('reset','worker',admin,'service_role');
    assert.equal((await call('business_session',[],modern)).ok,false);
    await assert.rejects(exchange(claims), /認証状態/);
    await assert.rejects(finish('reset','worker',authId), /状態が変わりました/);
    await db.query('delete from auth.mfa_factors where user_id=$1',[authId]);
    await finish('reset','worker',authId);
    await assert.rejects(exchange(claims), /認証状態/);
    const restored=(await exchange(await addFactor())).token;
    assert.ok(restored);
    await call('business_logout',[],restored);
    assert.equal((await call('business_session',[],restored)).ok,false);
    assert.equal((await login('worker')).ok,false);
    const audited = await db.query("select action from business_private.audit where target_id='worker' and action like 'mfa_%' order by id");
    assert.deepEqual(audited.rows.map(row=>row.action),['mfa_invite_completed','mfa_activated','mfa_reset_started','mfa_reset_completed']);

    const oldSession = (await exchange(await addFactor())).token;
    assert.equal((await target('invite','worker',admin,'service_role')).authUserId,authId);
    await finish('invite','worker',authId);
    await assert.rejects(correctEmail('worker','corrected@example.test','worker@example.test'), /別のユーザー/);
    await assert.rejects(correctEmail('worker','replacement@example.test','worker@example.test',oldSession),/管理者/);
    await correctEmail('worker','replacement@example.test','worker@example.test');
    assert.equal((await call('business_session',[],oldSession)).ok,true);
    assert.equal((await call('business_admin_data',[],admin)).users.find(user=>user.workerId==='worker').pendingLoginEmail,'replacement@example.test');
    assert.equal((await target('email_change','worker',admin,'service_role')).email,'replacement@example.test');

    const replacement = randomUUID(), newSession = randomUUID(), newFactor = randomUUID();
    const newClaims={sub:replacement,session_id:newSession,aal:'aal2'};
    await db.query("insert into auth.users values($1,'replacement@example.test',now(),'test-hash')",[replacement]);
    await db.query("insert into auth.mfa_factors(id,user_id,factor_type,status) values($1,$2,'totp','verified')",[newFactor,replacement]);
    await db.query("insert into auth.sessions(id,user_id,aal,factor_id) values($1,$2,'aal2',$3)",[newSession,replacement,newFactor]);
    await assert.rejects(exchange(newClaims),/認証状態/);
    await assert.rejects(finish('email_change','worker',authId),/状態が変わりました/);
    await finish('email_change','worker',replacement);
    await finish('email_change','worker',replacement);
    await assert.rejects(exchange({...newClaims,aal:'aal1'}),/本人確認/);
    assert.equal((await call('business_session',[],oldSession)).ok,true);

    const replacementToken=(await exchange(newClaims)).token;
    assert.equal((await call('business_session',[],replacementToken)).workerName,'登録名');
    assert.equal((await call('business_session',[],oldSession)).ok,false);
    assert.equal((await login('worker')).ok,false);
    assert.equal((await target('invite','worker',admin,'service_role')).email,'replacement@example.test');
    assert.equal((await call('business_admin_data',[],admin)).users.find(user=>user.workerId==='worker').pendingLoginEmail,null);

    const selectMethod=(method,previous,token=admin)=>call('business_admin_save_profile_mfa',
      ['worker','登録名',true,'{"garlic_fridge":"operator"}',null,'replacement@example.test','replacement@example.test',false,method,previous],token,{},'anon');
    const authSession=async(method,user=replacement)=>{
      const id=randomUUID();
      await db.query("insert into auth.sessions(id,user_id,aal) values($1,$2,'aal1')",[id,user]);
      await db.query('insert into auth.mfa_amr_claims values($1,$2)',[id,method]);
      return {sub:user,session_id:id,aal:'aal1'};
    };
    assert.equal((await call('business_admin_data',[],admin)).users.find(user=>user.workerId==='worker').mfaMethod,'totp');
    await assert.rejects(selectMethod('email','totp',replacementToken),/管理者/);
    await selectMethod('email','totp');
    assert.equal((await call('business_session',[],replacementToken)).ok,false);
    assert.equal((await call('business_login_factor',[],'',newClaims,'authenticated')).method,'email');
    await assert.rejects(exchange(newClaims),/認証状態/);
    const oldEmail=await authSession('otp');
    await assert.rejects(call('business_email_mfa_begin',[],'',oldEmail,'authenticated'),/パスワード/);
    const password=await authSession('password');
    const challenge=await call('business_email_mfa_begin',[],'',password,'authenticated');
    assert.equal(challenge.email,'replacement@example.test');
    assert.match(challenge.challenge,/^[0-9a-f]{64}$/);
    const sendTarget=(session,role='service_role')=>call('business_email_mfa_send_target',[challenge.challenge,session.sub,session.session_id],'',{},role);
    await assert.rejects(sendTarget(password,'authenticated'),/permission denied/);
    await assert.rejects(sendTarget(oldEmail),/やり直し/);
    assert.equal((await sendTarget(password)).email,'replacement@example.test');
    await assert.rejects(sendTarget(password),/1分後/);
    assert.equal((await db.query('select attempts from business_private.email_mfa_challenges')).rows[0].attempts,0);
    await assert.rejects(call('business_email_mfa_target',[challenge.challenge],'',password,'authenticated'),/permission denied/);
    await assert.rejects(call('business_email_mfa_exchange',[challenge.challenge,replacement,password.session_id,'menu'],'',password,'authenticated'),/permission denied/);
    assert.equal((await call('business_email_mfa_target',[challenge.challenge],'',{},'service_role')).email,'replacement@example.test');
    await assert.rejects(call('business_email_mfa_exchange',[challenge.challenge,replacement,oldEmail.session_id,'menu'],'',{},'service_role'),/やり直し/);
    const emailSession=await authSession('otp');
    const emailToken=(await call('business_email_mfa_exchange',[challenge.challenge,replacement,emailSession.session_id,'menu'],'',{},'service_role')).token;
    assert.equal((await call('business_session',[],emailToken)).workerName,'登録名');
    assert.equal((await call('business_session',[],emailToken)).loginMigrationRequired,false);
    assert.equal((await call('business_session',[],emailToken)).loginInvitationReady,true);
    await assert.rejects(call('business_email_mfa_exchange',[challenge.challenge,replacement,emailSession.session_id,'menu'],'',{},'service_role'),/やり直し/);
    await selectMethod('totp','email');
    assert.equal((await call('business_session',[],emailToken)).ok,false);
    await assert.rejects(exchange(newClaims),/認証状態/);
    const freshSession=randomUUID();
    await db.query("insert into auth.sessions(id,user_id,aal,factor_id) values($1,$2,'aal2',$3)",[freshSession,replacement,newFactor]);
    assert.equal((await call('business_session',[],(await exchange({...newClaims,session_id:freshSession})).token)).ok,true);
  } finally {
    await db.close();
  }
});
