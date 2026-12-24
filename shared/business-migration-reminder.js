const guideUrl = 'https://eight-corp.github.io/garlic-liff-scanner/menu.html?guide=login';
const shownHere = new Set();

function todayInTokyo() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function showLoginMigrationReminder(session) {
  if (session?.loginMigrationRequired !== true || !session.workerId || document.hidden || !document.body) return;
  const key = `business.migrationReminder.v1.${session.workerId}`;
  const day = todayInTokyo();
  const seen = `${key}.${day}`;
  if (shownHere.has(seen) || document.querySelector('dialog[open]')) return;
  try { if (localStorage.getItem(key) === day) return; } catch {}

  const dialog = document.createElement('dialog');
  dialog.id = 'business-migration-reminder';
  dialog.setAttribute('aria-labelledby', 'business-migration-reminder-title');
  dialog.innerHTML = `
    <style>
      #business-migration-reminder{box-sizing:border-box;position:fixed;inset:0;margin:auto;width:min(500px,calc(100% - 24px));max-height:calc(100dvh - 24px);overflow:auto;padding:24px;border:1px solid #c2d6c8;border-radius:14px;background:#fff;color:#26342d;box-shadow:0 15px 48px #15281b44;font:16px/1.65 system-ui,"Meiryo",sans-serif;text-align:left;}
      #business-migration-reminder::backdrop{background:rgb(17 37 24 / 55%);}
      #business-migration-reminder-title{font-size:23px;line-height:1.35;margin:0 0 12px;color:#205e43;}
      #business-migration-reminder p{margin:0 0 12px;}
      #business-migration-reminder .migration-reminder-note{padding:12px;border-radius:8px;background:#edf5ef;}
      #business-migration-reminder .migration-reminder-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:18px;}
      #business-migration-reminder .migration-reminder-actions>*{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 14px;border:1px solid #b9cbbf;border-radius:7px;font:600 15px/1.4 system-ui,"Meiryo",sans-serif;white-space:normal;text-align:center;cursor:pointer;text-decoration:none;}
      #business-migration-reminder a{background:#246747;color:#fff;border-color:#246747;}
      #business-migration-reminder button{background:#fff;color:#26342d;}
      #business-migration-reminder :is(a,button):focus-visible{outline:3px solid #438dc5;outline-offset:2px;}
      @media(max-width:420px){#business-migration-reminder{padding:18px;}#business-migration-reminder .migration-reminder-actions>*{flex:1 1 110px;}}
      @media print{#business-migration-reminder{display:none!important;}}
    </style>
    <h2 id="business-migration-reminder-title">新しいログインへの切り替え案内</h2>
    <p>現在、PINでログインしています。メールによる二次認証への切り替えをお願いします。</p>
    <p class="migration-reminder-note">${session.loginInvitationReady ? '招待メールのURLを、PINでログインしているブラウザーで開いてください。' : '普段確認できるご自身のメールアドレスを、グループLINEではなく久保宛てまたはSMSでお知らせください。'}</p>
    <p>切り替えが完了するとPINでのログインは出来なくなります。</p>
    <div class="migration-reminder-actions">
      <button type="button" autofocus>後で行う</button>
      <a href="${guideUrl}" target="_blank" rel="noopener noreferrer">初回登録の案内を見る</a>
    </div>`;
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  dialog.querySelector('a').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  try {
    dialog.showModal();
  } catch {
    dialog.remove();
    return;
  }
  shownHere.add(seen);
  try { localStorage.setItem(key, day); } catch {}
}
