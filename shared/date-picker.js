(() => {
  'use strict';

  // Delegation also covers date fields created dynamically in dialogs and tables.
  document.addEventListener('click', event => {
    const target = event.target;
    if (!(target instanceof Element) || event.defaultPrevented) return;
    const input = target.closest('input[type="date"]')
      || target.closest('[data-order-date]')?.querySelector('input[type="date"]');
    if (!(input instanceof HTMLInputElement) || input.disabled || input.readOnly) return;
    if (typeof input.showPicker !== 'function') return;
    try {
      input.showPicker();
      event.preventDefault();
    } catch {
      // Native date controls remain usable when the browser cannot open a picker explicitly.
    }
  });
})();
