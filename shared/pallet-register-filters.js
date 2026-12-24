(function () {
  'use strict';

  window.bindPalletRegisterFilters = function (panel, render) {
    const normalize = text => String(text ?? '').normalize('NFKC').trim().toLowerCase();
    const table = panel.querySelector('.register-list-table');
    const clearAll = panel.querySelector('[data-register-clear]');
    const popover = panel.querySelector('[data-register-popover]');
    const title = popover.querySelector('strong');
    const fields = popover.querySelector('[data-filter-fields]');
    const clearColumn = popover.querySelector('[data-filter-clear]');
    const columns = new Map();
    let openColumn;

    function position() {
      if (!openColumn || !popover.matches(':popover-open')) return;
      const anchor = openColumn.button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? innerWidth);
      const bottom = top + (viewport?.height ?? innerHeight);
      popover.style.left = Math.max(left + 8, Math.min(anchor.left, right - popover.offsetWidth - 8)) + 'px';
      popover.style.top = Math.max(top + 8, Math.min(anchor.bottom + 4, bottom - popover.offsetHeight - 8)) + 'px';
    }

    function field(label, control) {
      const wrapper = document.createElement('label');
      wrapper.append(label, control);
      return wrapper;
    }

    function input(type) {
      const control = document.createElement('input');
      control.type = type;
      if (type === 'number') control.step = 'any';
      return control;
    }

    for (const heading of table.querySelectorAll('th[data-register-column]')) {
      const { registerColumn: key } = heading.dataset;
      const name = heading.textContent.trim();
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'register-column-filter';
      button.title = name + 'で絞り込む';
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', popover.id);
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16l-6 7v6l-4 2v-8z"/></svg>';
      heading.append(button);

      let controls;
      let inputs;
      if (key === 'status') {
        const select = document.createElement('select');
        select.replaceChildren(...['', '未配置', '保管中', '仮移動中', '出庫済'].map(value => new Option(value || 'すべて', value)));
        controls = [select];
        inputs = [field(name, select)];
      } else if (key === 'weight') {
        controls = [input('number'), input('number')];
        inputs = [field('下限（kg）', controls[0]), field('上限（kg）', controls[1])];
      } else {
        controls = [input('search')];
        inputs = [field(name, controls[0])];
      }
      const column = { button, controls, inputs };
      columns.set(key, column);
      button.onclick = () => {
        if (openColumn === column && popover.matches(':popover-open')) {
          popover.hidePopover();
          return;
        }
        openColumn?.button.setAttribute('aria-expanded', 'false');
        openColumn = column;
        title.textContent = button.title;
        fields.replaceChildren(...inputs);
        clearColumn.disabled = !controls.some(control => control.value);
        if (!popover.matches(':popover-open')) popover.showPopover({ source: button });
        button.setAttribute('aria-expanded', 'true');
        position();
        controls[0].focus({ preventScroll: true });
      };
    }

    popover.addEventListener('beforetoggle', event => {
      if (event.newState !== 'closed') return;
      openColumn?.button.setAttribute('aria-expanded', 'false');
      openColumn = null;
    });
    popover.addEventListener('input', render);
    popover.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      const button = openColumn?.button;
      popover.hidePopover();
      button?.focus({ preventScroll: true });
    });
    clearColumn.onclick = () => {
      if (!openColumn) return;
      for (const control of openColumn.controls) control.value = '';
      render();
      openColumn.controls[0].focus({ preventScroll: true });
    };
    clearAll.onclick = () => {
      for (const column of columns.values()) for (const control of column.controls) control.value = '';
      popover.hidePopover();
      render();
    };
    document.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return {
      close: () => popover.hidePopover(),
      rows(items) {
        const active = [];
        for (const [key, column] of columns) {
          const [value, end] = column.controls.map(control => normalize(control.value));
          const filtered = Boolean(value || end);
          column.button.classList.toggle('is-filtered', filtered);
          if (filtered) active.push([key, value, end]);
        }
        clearAll.hidden = !active.length;
        if (openColumn) clearColumn.disabled = !openColumn.controls.some(control => control.value);
        return items.filter(item => active.every(([key, value, end]) => {
          if (key === 'status') return normalize(item[key]) === value;
          if (key === 'weight') return (!value || item.weight >= Number(value)) && (!end || item.weight <= Number(end));
          return normalize(item[key]).includes(value);
        }));
      }
    };
  };
})();
