(() => {
  'use strict';
  document.addEventListener('click', async event => {
    const button = event.target.closest('[data-business-logout]');
    if (!button || button.disabled) return;
    const menu = button.closest('.business-header-actions')?.querySelector('a');
    if (!menu || !window.BusinessAuth || !confirm('ログアウトしますか？')) return;
    button.disabled = true;
    try {
      await window.BusinessAuth.logout();
    } catch {
      // The browser session is cleared by BusinessAuth even when the server is unreachable.
    } finally {
      window.location.replace(menu.href);
    }
  });
})();
