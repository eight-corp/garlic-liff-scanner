(function () {
  'use strict';

  window.bindSupplierTabs = function (tablist, onSelect = () => {}) {
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];

    function select(tab, focus) {
      for (const button of tabs) {
        const selected = button === tab;
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        document.getElementById(button.getAttribute('aria-controls')).hidden = !selected;
      }
      if (focus) tab.focus();
      onSelect();
    }

    for (const tab of tabs) {
      tab.addEventListener('click', () => select(tab, false));
      tab.addEventListener('keydown', event => {
        const index = tabs.indexOf(tab);
        const next = {
          ArrowLeft: (index + tabs.length - 1) % tabs.length,
          ArrowRight: (index + 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1
        }[event.key];
        if (!Number.isInteger(next)) return;
        event.preventDefault();
        select(tabs[next], true);
      });
    }
  };
})();
