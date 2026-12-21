(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const dialog = byId('modernDialog');
  const forms = ['modernCredentials', 'modernPasswordSetup', 'modernFactor', 'modernEmailFactor'];
  const returnUrl = new URL('menu.html', location.href);
  const target = new URLSearchParams(location.search).get('target') === 'management' ? 'management' : 'menu';
  let clientPromise;
  let factorId = '';
  let emailChallenge = null;
  let onLogin;

  function client() {
    if (!clientPromise) {
      clientPromise = import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.112.4/+esm')
        .then(({ createClient }) => createClient(window.BusinessConfig.url, window.BusinessConfig.key, {
          auth: { persistSession: false, detectSessionInUrl: false, autoRefreshToken: false, flowType: 'implicit' },
        })).catch(error => { clientPromise = null; throw error; });
    }
    return clientPromise;
  }

  function clearSetup() {
    byId('totpSetup').hidden = true;
    byId('totpQr').removeAttribute('src');
    byId('totpSecret').textContent = '';
    byId('totpCopyStatus').textContent = '';
    byId('totpManualSetup').open = false;
    byId('totpCode').value = '';
  }

  function show(form, message = '') {
    for (const id of forms) byId(id).hidden = id !== form;
    byId('modernStatus').textContent = message;
    if (!dialog.open) dialog.showModal();
  }

  async function busy(action) {
    const buttons = [...dialog.querySelectorAll('button')];
    buttons.forEach(button => { button.disabled = true; });
    byId('modernStatus').textContent = '';
    try { await action(await client()); }
    catch (error) { byId('modernStatus').textContent = error.message || '認証処理を完了できませんでした。'; }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  }

  async function beginFactor(supabase) {
    clearSetup();
    const current = await supabase.auth.getSession();
    if (current.error || !current.data.session) throw new Error('ログイン情報を確認できませんでした。');
    const accessToken = current.data.session.access_token;
    const factor = await window.BusinessAuth.rpc('business_login_factor', {}, accessToken);
    if (factor.method === 'email') {
      emailChallenge = await window.BusinessAuth.rpc('business_email_mfa_begin', {}, accessToken);
      show('modernEmailFactor');
      await sendEmailCode(supabase);
      return;
    }
    const factors = await supabase.auth.mfa.listFactors();
    if (factors.error) throw new Error('認証アプリの状態を取得できませんでした。');
    const verified = factors.data.totp[0];
    if (verified) {
      factorId = verified.id;
      show('modernFactor', '認証アプリに表示されているコードを入力してください。');
      return;
    }
    for (const unfinished of factors.data.all.filter(factor => factor.factor_type === 'totp' && factor.status === 'unverified')) {
      const removed = await supabase.auth.mfa.unenroll({ factorId: unfinished.id });
      if (removed.error) throw new Error('途中の登録を解除できませんでした。');
    }
    const enrollment = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'エイト 業務メニュー' });
    if (enrollment.error) throw new Error('認証アプリを登録できませんでした。');
    factorId = enrollment.data.id;
    const { qr_code: qr, secret } = enrollment.data.totp;
    if (qr.startsWith('data:image/svg+xml;')) byId('totpQr').src = qr;
    byId('totpSecret').textContent = secret;
    byId('totpSetup').hidden = false;
    show('modernFactor', '認証アプリに登録し、表示されたコードを入力してください。');
  }

  async function sendEmailCode(supabase) {
    if (!emailChallenge) throw new Error('ログインし直してください。');
    if (Date.parse(emailChallenge.expiresAt) <= Date.now()) throw new Error('認証の有効期限が切れました。ログインし直してください。');
    const current = await supabase.auth.getSession();
    if (current.error || !current.data.session) throw new Error('ログインし直してください。');
    await window.BusinessAuth.sendEmailLoginCode(emailChallenge.challenge, current.data.session.access_token);
    byId('modernStatus').textContent = '登録済みのメールアドレスへ認証コードを送信しました。5分以内に入力してください。';
  }

  async function finishLogin(session) {
    dialog.close();
    if (target === 'management') location.replace('./account/');
    else await onLogin(session);
  }

  byId('copyTotpSecret').addEventListener('click', async () => {
    const key = byId('totpSecret').textContent;
    if (!key) return;
    const status = byId('totpCopyStatus');
    try {
      await navigator.clipboard.writeText(key);
      if (byId('totpSecret').textContent === key) status.textContent = '設定キーをコピーしました。';
    } catch {
      if (byId('totpSecret').textContent === key) status.textContent = '設定キーを長押ししてコピーしてください。';
    }
  });

  byId('closeModern').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    factorId = '';
    emailChallenge = null;
    byId('setupEmail').textContent = '';
    byId('setupEmail').hidden = true;
    clearSetup();
    for (const id of forms) byId(id).reset();
  });
  dialog.addEventListener('cancel', event => {
    if (byId('closeModern').disabled) event.preventDefault();
  });

  byId('modernCredentials').addEventListener('submit', event => {
    event.preventDefault();
    const email = byId('modernEmail').value.trim();
    const password = byId('modernPassword').value;
    byId('modernPassword').value = '';
    void busy(async supabase => {
      const login = await supabase.auth.signInWithPassword({ email, password });
      if (login.error) throw new Error('メールアドレスとパスワードを確認してください。初回の方は招待メールを開いてください。');
      await beginFactor(supabase);
    });
  });

  byId('resetPassword').addEventListener('click', () => {
    const email = byId('modernEmail');
    if (!email.value.trim() || !email.reportValidity()) {
      byId('modernStatus').textContent = '登録済みのメールアドレスを入力してください。';
      email.focus();
      return;
    }
    void busy(async supabase => {
      const reset = await supabase.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: returnUrl.href });
      if (reset.error) throw new Error('再設定メールを送信できませんでした。時間をおいてお試しください。');
      byId('modernStatus').textContent = '登録済みの場合は、再設定メールが届きます。';
    });
  });

  byId('modernPasswordSetup').addEventListener('submit', event => {
    event.preventDefault();
    const password = byId('newPassword').value;
    if (password !== byId('confirmPassword').value) {
      byId('modernStatus').textContent = '確認用パスワードが一致しません。';
      return;
    }
    byId('modernPasswordSetup').reset();
    void busy(async supabase => {
      const update = await supabase.auth.updateUser({ password });
      if (update.error) throw new Error('パスワードを設定できませんでした。リンクの有効期限とパスワードを確認してください。');
      const login = await supabase.auth.signInWithPassword({ email: update.data.user.email, password });
      if (login.error) throw new Error('パスワードを設定しました。ログイン画面からログインしてください。');
      await beginFactor(supabase);
    });
  });

  byId('modernFactor').addEventListener('submit', event => {
    event.preventDefault();
    const code = byId('totpCode').value;
    byId('totpCode').value = '';
    void busy(async supabase => {
      const verification = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
      if (verification.error) throw new Error('認証コードを確認してください。');
      const session = await window.BusinessAuth.exchangeLogin(verification.data.access_token, target);
      await finishLogin(session);
    });
  });

  byId('resendEmailCode').addEventListener('click', () => { void busy(sendEmailCode); });
  byId('modernEmailFactor').addEventListener('submit', event => {
    event.preventDefault();
    const code = byId('emailFactorCode').value;
    byId('emailFactorCode').value = '';
    void busy(async () => {
      if (!emailChallenge) throw new Error('ログインし直してください。');
      await finishLogin(await window.BusinessAuth.exchangeEmailLogin(emailChallenge.challenge, code, target));
    });
  });

  window.BusinessLoginMfa = {
    open(message) { show('modernCredentials', message); },
    async start(callback) {
      onLogin = callback;
      const params = new URLSearchParams(location.hash.slice(1));
      if (params.has('access_token') || params.has('error')) {
        history.replaceState(null, '', location.pathname + location.search);
        show('modernCredentials');
        await busy(async supabase => {
          if (!['invite', 'recovery'].includes(params.get('type')) || !params.get('refresh_token')) {
            throw new Error('メールのリンクを確認できません。最新の招待または再設定メールを開いてください。');
          }
          const result = await supabase.auth.setSession({
            access_token: params.get('access_token'), refresh_token: params.get('refresh_token'),
          });
          if (result.error) throw new Error('メールのリンクが無効です。最新のメールを開いてください。');
          const email = result.data.user?.email;
          const emailLabel = byId('setupEmail');
          emailLabel.textContent = email ? '登録済みのメールアドレス：' + email : '';
          emailLabel.hidden = !email;
          show('modernPasswordSetup');
        });
      } else if (new URLSearchParams(location.search).get('login') === 'modern') show('modernCredentials');
    },
  };
})();
