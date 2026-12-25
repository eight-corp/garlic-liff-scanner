
'use strict';

const appId = 'garlic_purchase';
const cardCompany = 'エイト';
const markOptions = ['白', '黒', 'むき'];
const supplierKinds = ['農家', '業者'];
const supplierLabel = kind => kind === '業者' ? '業者' : '生産者';
const producerChangeKey = 'garlic.producers.changed';
const priceDisplayKey = 'garlic.purchase.showPrice';
const auth = window.BusinessAuth;
auth.init(window.BusinessConfig.url, window.BusinessConfig.key);

const $ = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]);
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const japanDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Tokyo'});
const todayInJapan = () => japanDate.format(new Date());
const currentYear = Number(todayInJapan().slice(0, 4));
const yearLabel = year => year === 2019 ? '令和元年' : '令和' + (year - 2018) + '年';
const dateLabel = date => {
  const [year, month, day] = date.split('-').map(Number);
  return yearLabel(year) + month + '月' + day + '日';
};
const number = value => value == null ? '—' : Number(value).toLocaleString('ja-JP', {maximumFractionDigits: 8});
const supplierCode = (kind, code) => String(code).padStart(kind === '農家' ? 3 : 2, '0');
function supplierNumber(supplier, year, date) {
  const base = supplierCode(supplier.kind, supplier.code);
  if (!year) return base;
  const prefix = String((year - 2018) % 10);
  const monthDay = supplier.kind === '業者' ? (date ? date.slice(5).replace('-', '') : 'MMDD') : '';
  return prefix + monthDay + base;
}
const supplierKey = (kind, code) => kind + ':' + code;
const managementNo = receipt => receipt.management_no;
const receiptReturn = receipt => String(receipt.return_containers ?? '').trim();
const formatPrice = (receipt, symbol, separator) => [receipt.price_low, receipt.price_high]
  .filter(value => value != null).map(value => symbol + number(value)).join(separator);

const queue = new Map();
const receiptStatusPending = new Set();
let state = {suppliers: [], receipts: [], years: [], masters: [], handlers: []};
let session;
let canEdit = false;
let canEditVendors = false;
let canManageMasters = false;
let showPrintPrice = true;
let priceMarkRules = [];
let priceMarkRequest = 0;
let editingPriceMark;
let editingMaster;
let activeYear = currentYear;
let requestNo = 0;
let suppliersRequestNo = 0;
let editingReceipt;
let editingSupplier;
let editingSupplierKind;
let receiptId;
const filterPopover = $('column-filters');
const clearColumnFilter = $('column-filter-clear');
let openFilter = null;

function setStatus(message, success = false) {
  $('status').textContent = message;
  $('status').classList.toggle('success', success);
}

function showView(view) {
  for (const button of document.querySelectorAll('[data-view]')) {
    const selected = button.dataset.view === view;
    button.setAttribute('aria-pressed', String(selected));
    $(button.dataset.view).hidden = !selected;
  }
  closeCardPopup();
  filterPopover.hidePopover();
  if (view === 'receipts') fitCardText($('label-preview'));
}

const columnCollator = new Intl.Collator('ja', {numeric: true, sensitivity: 'base'});

function compareColumn(first, second, direction) {
  const firstBlank = first == null || first === '';
  const secondBlank = second == null || second === '';
  if (firstBlank || secondBlank) return Number(firstBlank) - Number(secondBlank);
  const compare = typeof first === 'number' && typeof second === 'number' ?
    first - second : columnCollator.compare(normalize(first), normalize(second));
  return direction * compare;
}

function inputField(type) {
  const input = document.createElement('input');
  input.type = type;
  if (type === 'number') input.step = 'any';
  return input;
}

function selectField(choices = []) {
  const select = document.createElement('select');
  select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
  return select;
}

function textColumn(value, searchValue = value) {
  return {
    value, fields: [[null, inputField('search')]],
    matches: (item, [query]) => normalize(searchValue(item)).includes(normalize(query))
  };
}

function rangeColumn(value, upper = value) {
  return {
    value, fields: [['下限', inputField('number')], ['上限', inputField('number')]],
    matches: (item, [start, end]) => {
      if (!start && !end) return true;
      const min = start ? Number(start) : -Infinity;
      const max = end ? Number(end) : Infinity;
      const low = value(item);
      const high = upper(item);
      return min <= max && low != null && high != null && low <= max && high >= min;
    }
  };
}

function statusColumn(isActive, defaultStatus = 'all') {
  const choices = defaultStatus === 'active' ?
    [['', '有効のみ'], ['inactive', '無効のみ'], ['all', 'すべて']] :
    [['', 'すべて'], ['active', '有効のみ'], ['inactive', '無効のみ']];
  return {
    value: item => Number(!isActive(item)), fields: [['状態', selectField(choices)]],
    matches: (item, [selected]) => {
      const status = selected || defaultStatus;
      return status === 'all' || isActive(item) === (status === 'active');
    }
  };
}

function columnHasFilter(column) {
  return column.fields.some(([, control]) => control.value !== '');
}

function resetColumnFilter(column) {
  for (const [, control] of column.fields) control.value = '';
}

function bindTableColumns(prefix, columns, defaultSort, render, {
  defaultDirection = 1, tieBreak = () => 0
} = {}) {
  let sort = defaultSort;
  let direction = defaultDirection;
  const clear = $(prefix + '-filter-clear');
  for (const heading of $(prefix + '-columns').querySelectorAll('[data-column]')) {
    const key = heading.dataset.column;
    const column = columns[key];
    const label = heading.textContent.trim();
    const content = $('table-heading').content.cloneNode(true);
    const sortButton = content.querySelector('.sort-column');
    const filterButton = content.querySelector('.filter-column');
    sortButton.textContent = label;
    filterButton.title = (key === 'active' ? '状態' : label) + 'で絞り込む';
    filterButton.setAttribute('aria-label', filterButton.title);
    Object.assign(column, {heading, label, filterButton, render});
    sortButton.addEventListener('click', () => {
      direction = key === sort ? -direction : 1;
      sort = key;
      render();
    });
    filterButton.addEventListener('click', () => showColumnFilter(column));
    heading.replaceChildren(content);
  }
  clear.addEventListener('click', () => {
    for (const column of Object.values(columns)) resetColumnFilter(column);
    render();
  });
  return {
    rows(items) {
      let filtered = false;
      const filters = [];
      for (const [key, column] of Object.entries(columns)) {
        if (key === sort) column.heading.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
        else column.heading.removeAttribute('aria-sort');
        const hasFilter = columnHasFilter(column);
        column.filterButton.classList.toggle('is-filtered', hasFilter);
        filtered ||= hasFilter;
        const values = column.fields.map(([, control]) => control.value);
        filters.push(item => column.matches(item, values));
      }
      clear.hidden = !filtered;
      if (openFilter) clearColumnFilter.disabled = !columnHasFilter(openFilter);
      const {value} = columns[sort];
      return items.filter(item => filters.every(test => test(item)))
        .sort((a, b) => compareColumn(value(a), value(b), direction) || tieBreak(a, b));
    },
    resetColumn(key) {
      const column = columns[key];
      const changed = columnHasFilter(column) || sort === key;
      resetColumnFilter(column);
      if (sort === key) {
        sort = defaultSort;
        direction = defaultDirection;
      }
      if (openFilter === column) filterPopover.hidePopover();
      return changed;
    }
  };
}

const receiptGradeFilter = selectField([['', 'すべて']]);
const receiptDate = receipt => receipt.receipt_date;
const receiptPrice = receipt => receipt.price_low ?? receipt.price_high;
const receiptList = bindTableColumns('receipt', {
  entry_no: rangeColumn(receipt => receipt.entry_no),
  receipt_date: {
    value: receiptDate, fields: [['開始日', inputField('date')], ['終了日', inputField('date')]],
    matches: (receipt, [start, end]) => (!start || receiptDate(receipt) >= start) && (!end || receiptDate(receipt) <= end)
  },
  supplier_name: textColumn(receipt => receipt.supplier_name),
  management_no: textColumn(managementNo),
  grade: {
    value: receipt => receipt.grade, fields: [['規格', receiptGradeFilter]],
    matches: (receipt, [grade]) => !grade || receipt.grade === grade
  },
  required_cards: rangeColumn(receipt => receipt.required_cards ?? 1),
  price: rangeColumn(receiptPrice, receipt => receipt.price_high ?? receipt.price_low),
  brix: rangeColumn(receipt => receipt.brix),
  returns: {
    value: receiptReturn,
    fields: [['返却', selectField([['', 'すべて'], ['with', 'あり'], ['without', 'なし']])],
      ['返却内容', inputField('search')]],
    matches: (receipt, [status, query]) => {
      const returned = receiptReturn(receipt);
      return (!status || Boolean(returned) === (status === 'with')) &&
        normalize(returned).includes(normalize(query));
    }
  },
  handler: textColumn(receipt => receipt.handler),
  active: statusColumn(receipt => receipt.active !== false, 'active')
}, 'entry_no', refreshReceiptList, {defaultDirection: -1, tieBreak: (a, b) => b.entry_no - a.entry_no});

function supplierColumns() {
  return {
    code: textColumn(supplier => supplier.code, supplier => supplierCode(supplier.kind, supplier.code)),
    name: textColumn(supplier => supplier.name),
    active: statusColumn(supplier => Boolean(supplier.active))
  };
}

const farmList = bindTableColumns('farm', supplierColumns(), 'code', renderSuppliers);
const vendorList = bindTableColumns('vendor', supplierColumns(), 'code', renderSuppliers);
const gradeList = bindTableColumns('grade', {
  position: rangeColumn(grade => grade.display_order),
  name: textColumn(grade => grade.name),
  active: statusColumn(grade => Boolean(grade.active))
}, 'position', renderMasters);

function renderReceiptGradeFilter() {
  const selected = receiptGradeFilter.value;
  const names = [...new Set(state.receipts.map(receipt => receipt.grade).filter(Boolean))].sort(columnCollator.compare);
  receiptGradeFilter.replaceChildren(new Option('すべて', ''), ...names.map(name => new Option(name, name)));
  receiptGradeFilter.value = names.includes(selected) ? selected : '';
}

function renderReceipts() {
  const rows = receiptList.rows(state.receipts);
  $('receipt-count').textContent = rows.length + '件';
  $('receipt-rows').innerHTML = rows.map(receipt => {
    const r = receipt;
    const id = escapeHtml(r.id);
    const active = r.active !== false;
    const pending = receiptStatusPending.has(r.id);
    const editAttrs = canEdit && active ? ' class="editable-row" tabindex="0" aria-label="№' + r.entry_no + ' ' +
      escapeHtml(r.supplier_name) + 'の仕入を編集"' : '';
    const price = '<td>' + (formatPrice(r, '¥', ' ～ ') || '—') + '</td>';
    const print = active ? '<button type="button" data-print-id="' + id + '"' + (pending ? ' disabled' : '') +
      '>印刷に追加</button>' : '<span class="receipt-inactive">無効</span>';
    const toggle = canEdit ? '<button type="button" data-receipt-status="' + id + '"' + (pending ? ' disabled' : '') +
      '>' + (active ? '無効にする' : '有効に戻す') + '</button>' : '';
    return '<tr data-row-key="' + id + '"' + editAttrs + '><td>' + r.entry_no + '</td><td>' + dateLabel(r.receipt_date) + '</td><td>' +
      escapeHtml(r.supplier_name) + '</td><td>' + managementNo(r) + '</td><td>' + escapeHtml(r.grade) +
      '</td><td class="receipt-card-count">' + number(r.required_cards ?? 1) + '</td>' + price + '<td>' + number(r.brix) +
      '</td><td class="receipt-return">' + escapeHtml(receiptReturn(r)) + '</td><td>' + escapeHtml(r.handler) +
      '</td><td><div class="receipt-actions">' + print + toggle + '</div></td></tr>';
  }).join('') || '<tr><td colspan="11">該当するラベルがありません。</td></tr>';
}

function matchesSupplier(supplier, query) {
  return normalize(supplier.name + ' ' + supplier.code + ' ' + supplierCode(supplier.kind, supplier.code)).includes(query);
}

const supplierRows = kind => $(kind === '業者' ? 'vendor-rows' : 'supplier-rows');
const selectedSupplierKind = () => $('purchase-supplier-tabs').querySelector('[aria-selected="true"]').dataset.kind;

function renderSuppliers() {
  const kind = selectedSupplierKind();
  const isFarm = kind === '農家';
  const list = isFarm ? farmList : vendorList;
  const suppliers = list.rows(state.suppliers.filter(supplier => supplier.kind === kind));
  const editable = canEdit && (kind === '農家' || canEditVendors);
  const label = supplierLabel(kind);
  const add = $('supplier-create');
  add.hidden = !editable;
  add.textContent = '＋ ' + label + 'を登録';
  $(isFarm ? 'farm-count' : 'vendor-count').textContent = suppliers.length + '件';
  supplierRows(kind).innerHTML = suppliers.map(supplier =>
    editableListRow(supplier, supplierKey(kind, supplier.code), supplierCode(kind, supplier.code), editable)
  ).join('') || '<tr><td colspan="3">該当する' + label + 'がいません。</td></tr>';
}

function editableListRow(item, key, number, editable) {
  const name = escapeHtml(item.name);
  const editAttrs = editable ? ' class="editable-row" tabindex="0" aria-label="' + name + 'を編集"' : '';
  return '<tr data-row-key="' + escapeHtml(key) + '"' + editAttrs + '><td>' + escapeHtml(number) +
    '</td><td>' + name + '</td><td><label class="status-switch">' +
    '<input type="checkbox" role="switch" data-row-active aria-label="' + name + 'の有効・無効"' +
    (item.active ? ' checked' : '') + (editable ? '' : ' disabled') + '>' +
    '<span class="switch-track" aria-hidden="true"></span><span class="switch-on" aria-hidden="true">有効</span>' +
    '<span class="switch-off" aria-hidden="true">無効</span></label></td></tr>';
}

function renderMasters() {
  const rows = gradeList.rows(state.masters);
  $('grade-count').textContent = rows.length + '件';
  $('grade-rows').innerHTML = rows.map(grade =>
    editableListRow(grade, grade.display_order, grade.display_order, canManageMasters)
  ).join('') || '<tr><td colspan="3">該当する規格がありません。</td></tr>';
}

const priceMarkForm = $('price-mark-form');
const priceMarkLabels = new Map([...priceMarkForm.elements.condition.options].map(option => [option.value, option.label]));

function renderPriceMarkRules() {
  $('price-mark-rows').innerHTML = priceMarkRules.map(rule =>
    '<tr><td>¥' + number(rule.threshold) + '</td><td>' + escapeHtml(rule.mark) + '</td><td>' +
    escapeHtml(priceMarkLabels.get(rule.condition)) + '</td>' +
    (canManageMasters ? '<td><button type="button" data-price-mark="' + escapeHtml(rule.id) +
      '" aria-label="' + escapeHtml(rule.mark) + 'の価格マーク設定を編集">編集</button></td>' : '') + '</tr>'
  ).join('') || '<tr><td colspan="' + (canManageMasters ? 4 : 3) + '">価格マークの設定はありません。</td></tr>';
}

function applyPriceMarkRules(rules) {
  priceMarkRules = rules;
  renderPriceMarkRules();
  if ($('receipt-dialog').open) renderReceiptPreview();
  updatePrintPreview();
}

async function loadPriceMarkRules() {
  const request = ++priceMarkRequest;
  const rules = await auth.rpc('garlic_purchase_list_price_marks');
  if (request === priceMarkRequest) applyPriceMarkRules(rules);
}

function editPriceMark(rule) {
  editingPriceMark = rule;
  $('price-mark-status').textContent = '';
  priceMarkForm.reset();
  $('price-mark-submit').textContent = rule ? '保存' : '追加';
  $('price-mark-cancel').hidden = !rule;
  if (!rule) return;
  priceMarkForm.elements.threshold.value = rule.threshold;
  priceMarkForm.elements.mark.value = rule.mark;
  priceMarkForm.elements.condition.value = rule.condition;
  priceMarkForm.elements.threshold.focus();
}

$('price-mark-rows').addEventListener('click', event => {
  const button = event.target.closest('[data-price-mark]');
  if (!canManageMasters || !button || $('price-mark-submit').disabled) return;
  editPriceMark(priceMarkRules.find(rule => rule.id === button.dataset.priceMark));
});
$('price-mark-cancel').addEventListener('click', () => editPriceMark());
priceMarkForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!canManageMasters || $('price-mark-submit').disabled) return;
  const {threshold, mark, condition} = priceMarkForm.elements;
  const text = mark.value.trim().normalize('NFC');
  const output = $('price-mark-status');
  output.textContent = '';
  if ([...text].length !== 1) {
    output.textContent = 'マークは1文字で入力してください。';
    mark.focus();
    return;
  }
  const controls = [...priceMarkForm.elements];
  controls.forEach(control => control.disabled = true);
  try {
    const saved = await auth.rpc('garlic_purchase_save_price_mark', {
      p_id: editingPriceMark?.id ?? null, p_version: editingPriceMark?.updated_at ?? null,
      p_threshold: threshold.valueAsNumber, p_mark: text, p_condition: condition.value
    });
    priceMarkRequest++;
    applyPriceMarkRules(editingPriceMark
      ? priceMarkRules.map(rule => rule.id === saved.id ? saved : rule)
      : [...priceMarkRules, saved]);
    editPriceMark();
    setStatus('価格マークを保存しました。', true);
  } catch (error) {
    output.textContent = error.message;
  } finally {
    controls.forEach(control => control.disabled = false);
  }
});

async function refreshSuppliers() {
  if (!session || $('workspace').hidden) return;
  const request = ++suppliersRequestNo;
  try {
    const data = await auth.rpc('garlic_purchase_list', {p_year: null});
    if (request !== suppliersRequestNo) return;
    state.suppliers = data.suppliers;
    state.handlers = data.handlers;
    state.masters = data.masters;
    renderSuppliers();
    renderMasters();
    if ($('receipt-dialog').open) {
      const form = $('receipt-form');
      supplierPicker.refresh();
      gradePicker.refresh();
      fillHandlerSelect(form.elements.handler_worker_id.value);
      renderNumberPreview();
      renderReceiptPreview();
    }
  } catch (error) {
    if (request === suppliersRequestNo) setStatus(error.message);
  }
}

async function load(year, useLatest = false) {
  const request = ++requestNo;
  const data = await auth.rpc('garlic_purchase_list', {p_year: year});
  if (request !== requestNo) return;
  if (useLatest && !data.receipts.length && data.years.length && data.years[0] !== year) {
    return load(data.years[0]);
  }
  suppliersRequestNo++;
  state = data;
  if (year !== activeYear) $('receipt-table-scroll').scrollTop = 0;
  activeYear = year;
  const years = [...new Set([currentYear - 1, currentYear, currentYear + 1, year, ...data.years])].sort((a, b) => b - a);
  $('year').replaceChildren(...years.map(item => new Option(yearLabel(item), item)));
  $('year').value = String(year);
  for (const receipt of state.receipts) {
    if (receipt.active === false) queue.delete(receipt.id);
    else if (queue.has(receipt.id)) queue.get(receipt.id).receipt = receipt;
  }
  renderReceiptGradeFilter();
  renderReceipts();
  renderSuppliers();
  renderMasters();
  renderQueue();
}

function bindReceiptPicker(input, field, choices) {
  const list = $(input.getAttribute('aria-controls'));
  let results = [];
  let active = -1;

  function highlight(index, scroll = false) {
    if (active >= 0) list.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const option = index >= 0 ? list.children[index] : null;
    if (option) {
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      if (scroll) option.scrollIntoView({block: 'nearest'});
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    highlight(-1);
  }

  function render() {
    results = choices(field.value ? '' : normalize(input.value));
    highlight(-1);
    const options = results.map(({label}, index) => {
      const option = document.createElement('div');
      option.id = list.id + '-' + index;
      option.dataset.index = index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.textContent = label;
      return option;
    });
    if (!options.length) {
      const empty = document.createElement('div');
      empty.className = 'receipt-no-match';
      empty.textContent = '該当なし';
      options.push(empty);
    }
    list.replaceChildren(...options);
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function set(choice) {
    field.value = choice?.value ?? '';
    input.value = choice?.label ?? '';
    input.setCustomValidity('');
    close();
  }

  function invalidate() {
    field.value = '';
    input.setCustomValidity(input.value ? '候補から選択してください。' : '');
  }

  function select(choice) {
    set(choice);
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }

  input.addEventListener('focus', render);
  input.addEventListener('click', () => { if (list.hidden) render(); });
  input.addEventListener('blur', close);
  input.addEventListener('input', () => { invalidate(); render(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) render();
      if (!results.length) return;
      const first = event.key === 'ArrowDown' ? 0 : results.length - 1;
      const next = active + (event.key === 'ArrowDown' ? 1 : -1);
      highlight(active < 0 ? first : Math.max(0, Math.min(results.length - 1, next)), true);
    } else if (!list.hidden && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (!list.hidden && event.key === 'Enter') {
      const choice = results[active] ?? (results.length === 1 ? results[0] : null);
      if (choice || !field.value) event.preventDefault();
      if (choice) select(choice);
    }
  });
  list.addEventListener('pointerdown', event => {
    if (event.target.closest('[role="option"]')) event.preventDefault();
  });
  list.addEventListener('click', event => {
    const option = event.target.closest('[role="option"]');
    if (option) select(results[Number(option.dataset.index)]);
  });

  const find = value => choices('').find(choice => choice.value === value);
  return {
    setValue(value) { set(find(value)); },
    refresh() {
      if (field.value) {
        const choice = find(field.value);
        if (choice) input.value = choice.label;
        else invalidate();
      }
      if (!list.hidden) render();
    }
  };
}

function supplierChoices(query) {
  const form = $('receipt-form').elements;
  const year = selectedHarvestYear();
  const initialKey = editingReceipt && supplierKey(editingReceipt.supplier_kind, editingReceipt.supplier_code);
  return supplierKinds.flatMap(kind => state.suppliers.filter(supplier => supplier.kind === kind).flatMap(supplier => {
    const value = supplierKey(kind, supplier.code);
    const number = supplierNumber(supplier, year, form.receipt_date.value);
    if ((!supplier.active && value !== initialKey) ||
        (!matchesSupplier(supplier, query) && !normalize(number).includes(query))) return [];
    return [{value, label: number + '　' + supplier.name}];
  }));
}

function selectedHarvestYear() {
  const input = $('receipt-form').elements.harvest_year;
  return input.validity.valid ? input.valueAsNumber + 2018 : null;
}

function renderNumberPreview() {
  const year = selectedHarvestYear();
  const form = $('receipt-form').elements;
  const [kind, code] = form.supplier.value.split(':');
  $('number-preview').textContent = year && code ? supplierLabel(kind) + '番号 ' +
    supplierNumber({kind, code}, year, form.receipt_date.value) : '';
}

function gradeChoices(query) {
  const names = state.masters.filter(item => item.active).map(item => item.name);
  if (editingReceipt?.grade && !names.includes(editingReceipt.grade)) names.unshift(editingReceipt.grade);
  return names.filter(name => normalize(name).includes(query)).map(name => ({value: name, label: name}));
}

function fillHandlerSelect(selected) {
  const select = $('receipt-form').elements.handler_worker_id;
  const names = new Map();
  for (const user of state.handlers) names.set(user.workerName, (names.get(user.workerName) || 0) + 1);
  const choices = state.handlers.map(user => new Option(
    names.get(user.workerName) > 1 ? user.workerName + '（' + user.workerId + '）' : user.workerName,
    user.workerId
  ));
  const savedHandler = editingReceipt?.handler;
  const prompt = editingReceipt ?
    (savedHandler ? '変更しない（' + savedHandler + '）' : '変更しない（担当者なし）') :
    (choices.length ? '選択してください' : 'ログイン可能なユーザーがいません');
  select.required = !editingReceipt;
  select.replaceChildren(new Option(prompt, ''), ...choices);
  select.value = choices.some(option => option.value === selected) ? selected : '';
}

function openReceipt(receipt) {
  editingReceipt = receipt;
  receiptId = receipt?.id || crypto.randomUUID();
  const form = $('receipt-form');
  form.reset();
  const marks = receiptMarks(receipt);
  for (const option of form.querySelectorAll('[name="marks"]')) option.checked = marks.includes(option.value);
  form.querySelector('.form-status').textContent = '';
  $('receipt-title').textContent = receipt ? 'No. ' + receipt.entry_no : 'ラベルを登録';
  for (const field of ['price_low', 'price_high', 'brix', 'return_containers']) {
    form.elements[field].value = receipt?.[field] ?? '';
  }
  form.elements.required_cards.value = receipt?.required_cards ?? 1;
  const today = todayInJapan();
  form.elements.harvest_year.value = (receipt?.harvest_year ?? Number(today.slice(0, 4))) - 2018;
  form.elements.receipt_date.value = receipt?.receipt_date ?? today;
  gradePicker.setValue(receipt?.grade);
  fillHandlerSelect(receipt ? '' : session.workerId);
  supplierPicker.setValue(receipt ? supplierKey(receipt.supplier_kind, receipt.supplier_code) : '');
  renderNumberPreview();
  $('receipt-dialog').showModal();
  renderReceiptPreview();
}

function openSupplier(supplier) {
  editingSupplier = supplier;
  const form = $('supplier-form');
  form.reset();
  form.querySelector('.form-status').textContent = '';
  editingSupplierKind = supplier?.kind ?? selectedSupplierKind();
  const isVendor = editingSupplierKind === '業者';
  const name = supplierLabel(editingSupplierKind);
  $('supplier-title').textContent = name + (supplier ? 'を編集' : 'を登録');
  $('supplier-code-label').textContent = isVendor ? '番号の下2桁' : '番号の下3桁';
  $('supplier-name-label').textContent = name + '名';
  form.elements.code.max = isVendor ? 99 : 999;
  form.elements.code.disabled = Boolean(supplier);
  form.elements.code.value = supplier?.code ?? '';
  form.elements.name.value = supplier?.name ?? '';
  form.elements.active.checked = supplier?.active ?? true;
  $('supplier-dialog').showModal();
}

function openMaster(item) {
  editingMaster = item?.name ?? null;
  const form = $('master-form');
  form.reset();
  form.querySelector('.form-status').textContent = '';
  $('master-title').textContent = item ? '規格を編集' : '規格を追加';
  form.elements.position.max = state.masters.length + (item ? 0 : 1);
  form.elements.position.value = item?.display_order ?? form.elements.position.max;
  form.elements.name.value = item?.name ?? '';
  form.elements.active.checked = item?.active ?? true;
  $('master-dialog').showModal();
}

function saveForm(form, commit) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const dialog = form.closest('dialog');
    const output = form.querySelector('.form-status');
    output.textContent = '';
    dialog.dataset.saving = '1';
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach(button => button.disabled = true);
    try {
      const [year, message] = await commit();
      dialog.close();
      setStatus(message, true);
      try {
        await load(year);
      } catch {
        setStatus(message + ' 一覧の再取得に失敗しました。画面を再読み込みしてください。');
      }
    } catch (error) {
      output.textContent = error.message;
    } finally {
      delete dialog.dataset.saving;
      buttons.forEach(button => button.disabled = false);
    }
  });
}

function receiptInput() {
  const formData = new FormData($('receipt-form'));
  const data = Object.fromEntries(formData);
  const [kind, code] = data.supplier.split(':');
  delete data.supplier;
  for (const key of ['price_low', 'price_high', 'brix']) {
    data[key] = data[key] === '' ? null : Number(data[key]);
  }
  return {...data, required_cards: Number(data.required_cards),
    marks: formData.getAll('marks'), harvest_year: selectedHarvestYear(),
    supplier_kind: kind, supplier_code: code ? Number(code) : null};
}

function renderReceiptPreview() {
  const draft = receiptInput();
  const supplier = state.suppliers.find(item => item.kind === draft.supplier_kind && item.code === draft.supplier_code);
  const handler = state.handlers.find(user => user.workerId === draft.handler_worker_id);
  const code = draft.harvest_year && supplier && (supplier.kind === '農家' || draft.receipt_date)
    ? supplierNumber(supplier, draft.harvest_year, draft.receipt_date) : '';
  const preview = $('receipt-preview-card');
  preview.innerHTML = labelCard({
    ...draft, management_no: code,
    handler: draft.handler_worker_id ? handler?.workerName : editingReceipt?.handler
  }, undefined, editingReceipt ?? null);
  fitCardText(preview);
}

saveForm($('receipt-form'), async () => {
  const data = receiptInput();
  if (data.price_low != null && data.price_high != null && data.price_high < data.price_low) {
    throw new Error('価格（上）は価格（下）以上で入力してください。');
  }
  const result = await auth.rpc('garlic_purchase_save_receipt', {
    p_receipt: {...data, id: receiptId},
    p_version: editingReceipt?.updated_at ?? null
  });
  const queued = queue.get(result.id);
  if (queued) {
    queued.receipt = result;
    renderQueue();
  }
  if (editingReceipt && result.harvest_year !== editingReceipt.harvest_year) {
    state.receipts = state.receipts.filter(receipt => receipt.id !== result.id);
    renderReceiptGradeFilter();
    renderReceipts();
    return [result.harvest_year, yearLabel(result.harvest_year) + '産の No. ' + result.entry_no + ' に変更しました。'];
  }
  return [result.harvest_year, 'ラベル №' + result.entry_no + 'を保存しました。'];
});

async function saveProducer(kind, code, name, active, previous) {
  const method = kind === '業者' ? 'save_fridge_vendor' : 'save_shared_garlic_producer';
  const result = await auth.rpc(method, {
    p_code: code, p_name: name, p_active: active,
    p_create: !previous, p_version: previous?.updated_at ?? null
  });
  try { localStorage.setItem(producerChangeKey, String(Date.now())); } catch {}
  return result.producer;
}

saveForm($('supplier-form'), async () => {
  const form = $('supplier-form').elements;
  await saveProducer(editingSupplierKind, Number(form.code.value), form.name.value.trim(), form.active.checked, editingSupplier);
  return [activeYear, supplierLabel(editingSupplierKind) + 'を保存しました。'];
});

function saveGrade(previous, name, active, position = null) {
  return auth.rpc('garlic_purchase_save_grade', {
    p_previous: previous, p_name: name, p_active: active, p_position: position
  });
}

saveForm($('master-form'), async () => {
  const form = $('master-form').elements;
  await saveGrade(editingMaster, form.name.value, form.active.checked, form.position.valueAsNumber);
  return [activeYear, '規格を保存しました。'];
});

function receiptMarks(receipt) {
  return receipt?.marks ?? (receipt?.mark ? [receipt.mark] : []);
}

function matchingPriceMarks(receipt) {
  const prices = [receipt.price_low, receipt.price_high].filter(price => price != null).map(Number);
  if (!prices.length) return [];
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  return priceMarkRules.filter(({condition, threshold}) => {
    const price = Number(threshold);
    switch (condition) {
      case 'above': return high > price;
      case 'at_least': return high >= price;
      case 'at_most': return low <= price;
      case 'below': return low < price;
      default: return false;
    }
  }).map(rule => rule.mark);
}

// Positions and sizes in PDF points from the Excel A4 landscape printout.
const cardColumns = [19.08, 226.70, 434.35, 641.98];
const cardRows = [17.28, 211.61, 405.94];
const cardsPerPage = cardRows.length * cardColumns.length;
const cardPosition = index => 'left:' + cardColumns[index % cardColumns.length] + 'pt;top:' +
  cardRows[Math.floor(index / cardColumns.length)] + 'pt';
const cardBodyBottom = 158.06;
const cardWidth = 180.74;
const cardHeadingWidth = 56.46;
const cardPriceMarkRight = cardWidth - 1.44;
const cardPriceMarkMaxWidth = 18;
const cardSupplierRow = 1;
const cardQrColumnLeft = 136;
const cardFooterBaseline = 168.38;
const cardOutline = '<path d="M0 0H180.74V158.06H0Z" stroke-width="1.68"/>' +
  '<path d="M56.46 .84V157.22" stroke-width=".84"/>';

function cardGrid(rowCount, rowTop) {
  const horizontal = Array.from({length: rowCount - 1}, (_, i) =>
    'M.84 ' + rowTop(i + 1) + 'H179.90').join(' ');
  const vertical = 'M121.88 ' + rowTop(3) + 'V' + rowTop(4);
  const supplierDivider = 'M' + cardQrColumnLeft + ' ' + rowTop(cardSupplierRow) + 'V' + rowTop(cardSupplierRow + 1);
  return cardOutline + '<path d="' + horizontal + ' ' + vertical + '" stroke-width=".14"/>' +
    '<path d="' + supplierDivider + '" stroke-width=".45"/>';
}
const sheetGuides = '<svg class="sheet-guides" viewBox="0 0 841.68 595.2" aria-hidden="true">' +
  '<path d="M213.32 17.34V564.06 M420.95 17.34V564.06 M628.60 17.34V564.06 ' +
  'M19.14 198.68H822.78 M19.14 393.01H822.78" fill="none" stroke="#000" stroke-width=".14"/></svg>';
function cardText(value, x, y, size, {width, anchor = 'middle', bold = false, centered = false} = {}) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const fit = width ? ' data-fit-width="' + width + '"' : '';
  const style = bold ? ' class="card-number"' : '';
  const baseline = centered ? ' dominant-baseline="central" data-center-y="' + y + '"' : '';
  return '<text x="' + x + '" y="' + y + '" font-size="' + size +
    '" text-anchor="' + anchor + '"' + baseline + style + fit + '>' + escapeHtml(text) + '</text>';
}

const priceQrCache = new Map();
function cardPriceQr(receipt, centerY, size) {
  if (!receipt?.id || !receipt.entry_no || typeof window.qrcode !== 'function') return '';
  const reference = String(receipt.harvest_year - 2019).padStart(2, '0') + receipt.entry_no;
  if (!priceQrCache.has(reference)) {
    const url = new URL('../p/', location.href);
    const qr = window.qrcode(0, 'L');
    const host = url.host.toUpperCase();
    if (/^[A-Z0-9.:-]+$/.test(host)) {
      qr.addData(url.protocol + '//');
      qr.addData(host + '/', 'Alphanumeric');
      qr.addData(url.pathname.slice(1) + '#');
    } else {
      qr.addData(url.href + '#');
    }
    qr.addData(reference, 'Numeric');
    qr.make();
    const size = qr.getModuleCount();
    const quiet = 4;
    const extent = size + 2 * quiet;
    let path = '';
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size;) {
        if (!qr.isDark(y, x)) { x++; continue; }
        const start = x++;
        while (x < size && qr.isDark(y, x)) x++;
        path += 'M' + (start + quiet) + ' ' + (y + quiet) + 'h' + (x - start) + 'v1H' + (start + quiet) + 'z';
      }
    }
    priceQrCache.set(reference, {extent, path});
  }
  const {extent, path} = priceQrCache.get(reference);
  const x = (cardQrColumnLeft + cardWidth - size) / 2;
  const y = centerY - size / 2;
  return '<g class="card-price-qr" transform="translate(' + x.toFixed(2) + ' ' + y.toFixed(2) +
    ') scale(' + size / extent + ')" shape-rendering="crispEdges"><title>仕入価格の確認</title><rect width="' +
    extent + '" height="' + extent + '" fill="#fff"/><path fill="#000" d="' + path + '"/></g>';
}

function labelCard(r, index, priceReceipt = r) {
  const position = index == null ? '' : ' style="' + cardPosition(index) + '"';
  const returnValue = receiptReturn(r);
  const labels = ['仕入日', '仕入先', '規格', '糖度', ...(showPrintPrice ? ['仕入価格'] : []), ...(returnValue ? ['返却'] : [])];
  const supplierHeight = Math.max(36, cardBodyBottom / labels.length);
  const rowHeight = (cardBodyBottom - supplierHeight) / (labels.length - 1);
  const standardRowHeight = 26;
  const rowScale = Math.min(1, rowHeight / standardRowHeight);
  const rowTop = row => row > cardSupplierRow ? (row - 1) * rowHeight + supplierHeight : row * rowHeight;
  const rowY = (row, offset) => {
    const height = row === cardSupplierRow ? supplierHeight : rowHeight;
    const padding = (height - standardRowHeight * rowScale) / 2;
    return (rowTop(row) + padding + offset * rowScale).toFixed(2);
  };
  const supplierCenterY = rowTop(cardSupplierRow) + supplierHeight / 2;
  const qrSize = supplierHeight - .5;
  const rowText = (row, value, x, offset, size, options) =>
    cardText(value, x, rowY(row, offset), Number((size * rowScale).toFixed(2)), options);
  const headings = labels.map((label, row) => rowText(row, label, 28.68, 17.4, 12, {width: 50})).join('');
  const besideQrCenter = (cardHeadingWidth + cardQrColumnLeft) / 2;
  const besideQrWidth = cardQrColumnLeft - cardHeadingWidth - 8;
  const selected = receiptMarks(r);
  const priceMarks = matchingPriceMarks(r);
  const priceMarkStack = priceMarks.length ?
    '<g class="card-price-marks" font-size="' + (10.5 * rowScale).toFixed(2) +
    '" data-top-y="' + (rowTop(2) + .6).toFixed(2) + '" data-bottom-y="' + (rowTop(3) - .6).toFixed(2) + '">' +
    priceMarks.map(mark => '<text class="card-price-mark card-mark-text" text-anchor="end">' +
      escapeHtml(mark) + '</text>').join('') + '</g>' : '';
  const markFontSize = (8.64 * rowScale).toFixed(2);
  const centers = [129.74, 148.87, 169.16];
  const radii = [8.5, 10.43, 9.85];
  const circles = markOptions.map((mark, i) => selected.includes(mark) ?
    '<g class="marked"><title>' + mark + '</title><ellipse cx="' + centers[i] +
    '" cy="' + rowY(3, 14.31) + '" rx="' + radii[i] + '" ry="' + (10.82 * rowScale).toFixed(2) +
    '" fill="none" stroke="#000" stroke-width=".645"/></g>' :
    '').join('');
  return '<article class="card-label"' + position + '>' +
    '<svg viewBox="-1 -1 183 179" role="img" aria-label="コンテナラベル">' +
    cardPriceQr(priceReceipt, supplierCenterY, qrSize) +
    '<g stroke="#000" fill="none">' + cardGrid(labels.length, row => rowTop(row).toFixed(2)) + '</g>' +
    headings +
    rowText(0, r.receipt_date ? dateLabel(r.receipt_date) : '', 118.86, 18.06, 15.48, {width: 120}) +
    cardText(managementNo(r), besideQrCenter, supplierCenterY, 20.64 * rowScale,
      {width: besideQrWidth, bold: true, centered: true}) +
    '<g class="card-grade-name">' + rowText(2, r.grade, 119.04, 19.64, 20.64, {width: 118.08}) + '</g>' +
    priceMarkStack +
    rowText(3, r.brix == null ? '' : number(r.brix), 89.52, 19.98, 20.64, {width: 61}) +
    '<text class="card-mark-text" x="125.42" y="' + rowY(3, 16.14) + '" font-size="' +
    markFontSize + '" letter-spacing=".12">白・黒・むき</text>' + circles +
    (showPrintPrice ? rowText(4, formatPrice(r, '￥', '～'), 119.04, 19.62, 20.64, {width: 118.08}) : '') +
    (returnValue ? rowText(labels.length - 1, returnValue, 119.04, 17.85, 14, {width: 118.08}) : '') +
    cardText(cardCompany, 3.12, cardFooterBaseline, 10.32, {width: 48, anchor: 'start'}) +
    cardText('担当: ' + (r.handler ?? ''), 179.90, cardFooterBaseline, 10.32, {width: 125, anchor: 'end'}) + '</svg></article>';
}

const cardTextMetrics = document.createElement('canvas').getContext('2d');

function fitCardPriceMarks(container) {
  const cardLayouts = [...container.querySelectorAll('.card-price-marks')].map(group => {
    const marks = [...group.children];
    const fontSize = Number(group.getAttribute('font-size'));
    const {fontFamily} = getComputedStyle(marks[0]);
    cardTextMetrics.font = fontSize + 'px ' + fontFamily;
    cardTextMetrics.textAlign = 'right';
    const ink = marks.map(mark => cardTextMetrics.measureText(mark.textContent));
    cardTextMetrics.textAlign = 'start';
    const gap = .8;
    const bottom = Number(group.dataset.bottomY);
    const naturalHeight = ink.reduce((sum, glyph) => sum + glyph.actualBoundingBoxAscent + glyph.actualBoundingBoxDescent, 0) +
      (marks.length - 1) * gap;
    const widestMark = Math.max(...ink.map(glyph => glyph.actualBoundingBoxLeft + glyph.actualBoundingBoxRight));
    const scale = Math.min(1, (bottom - Number(group.dataset.topY)) / naturalHeight, cardPriceMarkMaxWidth / widestMark);
    let top = bottom - naturalHeight * scale;
    const positions = ink.map(glyph => {
      const x = cardPriceMarkRight / scale - glyph.actualBoundingBoxRight;
      const y = top / scale + glyph.actualBoundingBoxAscent;
      const markBottom = (y + glyph.actualBoundingBoxDescent) * scale;
      const position = {x, y, top, bottom: markBottom, left: (x - glyph.actualBoundingBoxLeft) * scale};
      top = markBottom + gap * scale;
      return position;
    });

    const grade = group.parentElement.querySelector('.card-grade-name text');
    let gradeWidth;
    if (grade) {
      const style = getComputedStyle(grade);
      cardTextMetrics.font = style.fontSize + ' ' + style.fontFamily;
      const gradeInk = cardTextMetrics.measureText(grade.textContent);
      const gradeY = Number(grade.getAttribute('y'));
      const gradeTop = gradeY - gradeInk.actualBoundingBoxAscent;
      const gradeBottom = gradeY + gradeInk.actualBoundingBoxDescent;
      const overlappingMarks = positions.filter(mark => mark.top < gradeBottom + .4 && mark.bottom > gradeTop - .4);
      if (overlappingMarks.length) {
        const markLeft = Math.min(...overlappingMarks.map(mark => mark.left));
        const availableWidth = 2 * (markLeft - 1 - Number(grade.getAttribute('x')));
        if (grade.getComputedTextLength() > availableWidth) gradeWidth = availableWidth;
      }
    }
    return {group, marks, positions, scale, grade, gradeWidth};
  });

  for (const {group, marks, positions, scale, grade, gradeWidth} of cardLayouts) {
    if (scale < 1) group.setAttribute('transform', 'scale(' + scale + ')');
    marks.forEach((mark, index) => {
      mark.setAttribute('x', positions[index].x.toFixed(2));
      mark.setAttribute('y', positions[index].y.toFixed(2));
    });
    if (gradeWidth != null) {
      grade.setAttribute('textLength', gradeWidth.toFixed(2));
      grade.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  }
}

function fitCardText(container) {
  const oversized = [];
  for (const field of container.querySelectorAll('[data-fit-width]')) {
    const width = Number(field.dataset.fitWidth);
    const measured = field.getComputedTextLength();
    if (measured <= width) continue;
    const baseSize = Number(field.getAttribute('font-size'));
    const fitted = Math.floor(baseSize * width / measured * 100) / 100;
    const y = Number(field.getAttribute('y')) - (baseSize - fitted) * .24;
    oversized.push({field, fitted, y, width});
  }
  for (const {field, fitted, y} of oversized) {
    field.setAttribute('font-size', String(fitted));
    if (!field.hasAttribute('data-center-y')) field.setAttribute('y', y.toFixed(3));
  }
  const stillWide = oversized.filter(({field, width}) => field.getComputedTextLength() > width);
  for (const {field, width} of stillWide) {
    field.setAttribute('textLength', String(width));
    field.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  }
  const centered = [...container.querySelectorAll('[data-center-y]')].map(field => {
    const {fontSize, fontFamily} = getComputedStyle(field);
    cardTextMetrics.font = fontSize + ' ' + fontFamily;
    const metrics = cardTextMetrics.measureText(field.textContent);
    // Align the visible digits to the center of the cell.
    const offset = (metrics.fontBoundingBoxDescent - metrics.fontBoundingBoxAscent -
      metrics.actualBoundingBoxDescent + metrics.actualBoundingBoxAscent) / 2;
    return {field, y: Number(field.dataset.centerY) + (Number.isFinite(offset) ? offset : 0)};
  });
  for (const {field, y} of centered) field.setAttribute('y', y.toFixed(3));
  fitCardPriceMarks(container);
}

function renderSheet(cards) {
  return '<div class="sheet">' + sheetGuides + cards.join('') + '</div>';
}

const printCount = item => item.count ?? item.receipt.required_cards ?? 1;
const totalPrintCount = () => [...queue.values()].reduce((sum, item) => sum + printCount(item), 0);
const printLimit = 1200;
const printLimitMessage = '一度に印刷できる枚数は1,200枚です。';

function confirmPrintRemoval(item, count) {
  const {receipt} = item;
  return window.confirm(yearLabel(receipt.harvest_year) + ' No. ' + receipt.entry_no + ' ' + receipt.supplier_name +
    'のラベルを印刷対象から' + count + '枚外しますか？');
}

let printPages = [];
let arrangePrint = false;

function placeNextCard(id, start = 0) {
  for (let i = start; i < printPages.length; i++) {
    const slot = printPages[i].indexOf(null);
    if (slot !== -1) {
      printPages[i][slot] = id;
      return;
    }
  }
  const page = Array(cardsPerPage).fill(null);
  page[0] = id;
  printPages.push(page);
}

function syncPrintPages() {
  if (!arrangePrint) printPages = [];
  const remaining = new Map([...queue].map(([id, item]) => [id, printCount(item)]));
  for (const page of printPages) {
    page.forEach((id, index) => {
      const count = remaining.get(id);
      if (count > 0) remaining.set(id, count - 1);
      else page[index] = null;
    });
  }
  printPages = printPages.filter(page => page.some(Boolean));
  for (const [id, count] of remaining) {
    for (let i = 0; i < count; i++) placeNextCard(id);
  }
  if (!printPages.length) arrangePrint = false;
}

const printPanel = $('labels');
const labelPreview = $('label-preview');
const copyMenu = $('card-copy-menu');
const placeForm = $('card-place-form');
const copyRight = copyMenu.querySelector('[data-copy="right"]');
const copyBelow = copyMenu.querySelector('[data-copy="below"]');
let activeCardPopup = null;
let cardPopupAnchor = null;
let drag = null;
let skipPreviewClick = false;
const cardLongPressDelay = 600;

function scalePrintPreview() {
  const preview = labelPreview.firstElementChild;
  if (!preview?.clientWidth) return;
  const width = parseFloat(getComputedStyle(preview.firstElementChild).width);
  labelPreview.style.setProperty('--preview-scale', String(preview.clientWidth / width));
}
new ResizeObserver(scalePrintPreview).observe(labelPreview);

function renderPrintPreview() {
  closeCardPopup();
  clearCardDrag();
  const pages = printPages.length ? printPages.slice(0, Math.ceil(printLimit / cardsPerPage)) :
    [Array(cardsPerPage).fill(null)];
  const hasActiveReceipts = state.receipts.some(receipt => receipt.active !== false);
  const scrollTop = printPanel.scrollTop;
  labelPreview.innerHTML = pages.map((page, pageIndex) => {
    const slots = page.map((id, index) => {
      const receipt = queue.get(id)?.receipt;
      const card = receipt ? labelCard(receipt) +
        '<button type="button" class="preview-card" aria-controls="card-copy-menu" aria-expanded="false" aria-label="' + escapeHtml(receipt.supplier_name) +
        ' №' + receipt.entry_no + 'のコピー"><span class="preview-drag-handle" aria-hidden="true"></span></button>' :
        '<button type="button" class="preview-empty" aria-controls="card-place-form" aria-expanded="false" aria-label="枠' +
        (index + 1) + 'にラベルを配置"' + (hasActiveReceipts ? '' : ' disabled') + '>＋</button>';
      return '<div class="preview-slot' + (receipt ? '' : ' is-empty') + '" style="' + cardPosition(index) +
        '" data-slot="' + index + '">' + card + '</div>';
    });
    return '<div class="preview-page" data-page="' + pageIndex + '" role="group" aria-label="印刷ページ ' +
      (pageIndex + 1) + '">' + renderSheet(slots) + '</div>';
  }).join('');
  scalePrintPreview();
  fitCardText(labelPreview);
  printPanel.scrollTop = scrollTop;
}

function updatePrintPreview() {
  syncPrintPages();
  const count = totalPrintCount();
  const qrUnavailable = typeof window.qrcode !== 'function';
  $('print-button').disabled = count === 0 || count > printLimit || qrUnavailable;
  $('print-count').textContent = count === 0 ? '「印刷に追加」または空き枠からラベルを選びます。' : count > printLimit ?
    printLimitMessage + '枚数を減らしてください。' :
    qrUnavailable ? 'QRコードを読み込めませんでした。画面を再読み込みしてください。' :
    count + '枚 / A4 ' + printPages.length + 'ページ';
  renderPrintPreview();
}

function closeCardPopup(restoreFocus = false) {
  if (!activeCardPopup) return;
  activeCardPopup.hidden = true;
  cardPopupAnchor.setAttribute('aria-expanded', 'false');
  if (restoreFocus) cardPopupAnchor.focus({preventScroll: true});
  activeCardPopup = null;
  cardPopupAnchor = null;
}

function positionCardPopup() {
  const area = activeCardPopup.parentElement.getBoundingClientRect();
  const card = cardPopupAnchor.getBoundingClientRect();
  const panel = printPanel.getBoundingClientRect();
  const top = Math.max(area.top, panel.top, 0);
  const bottom = Math.min(area.bottom, panel.bottom, window.innerHeight);
  const height = activeCardPopup.offsetHeight;
  const preferred = card.bottom + height <= bottom ? card.bottom : card.top - height;
  activeCardPopup.style.left = Math.max(0, Math.min(card.left - area.left, area.width - activeCardPopup.offsetWidth)) + 'px';
  activeCardPopup.style.top = (Math.max(top, Math.min(preferred, bottom - height)) - area.top) + 'px';
}

function openCardPopup(popup, anchor, focus) {
  closeCardPopup();
  activeCardPopup = popup;
  cardPopupAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  popup.hidden = false;
  positionCardPopup();
  focus.focus({preventScroll: true});
}

function openCopyMenu(button) {
  const slot = Number(button.closest('[data-slot]').dataset.slot);
  copyRight.disabled = slot % cardColumns.length === cardColumns.length - 1;
  copyBelow.disabled = slot + cardColumns.length >= cardsPerPage;
  openCardPopup(copyMenu, button, copyMenu.querySelector('button'));
}

function openPlaceForm(button) {
  placeForm.reset();
  $('card-place-status').textContent = '';
  openCardPopup(placeForm, button, placeForm.elements.entry_no);
}

function slotPosition(element) {
  const slot = element.closest('[data-slot]');
  return {page: Number(slot.closest('[data-page]').dataset.page), slot: Number(slot.dataset.slot)};
}

function previewSlot(page, slot) {
  return labelPreview.children[page]?.querySelector('[data-slot="' + slot + '"]');
}

function copyTargets(from, mode) {
  if (mode === 'all') return Array.from({length: cardsPerPage}, (_, index) => index);
  const columns = cardColumns.length;
  const step = mode === 'right' ? 1 : columns;
  const end = mode === 'right' ? (Math.floor(from / columns) + 1) * columns : cardsPerPage;
  const targets = [];
  for (let index = from + step; index < end; index += step) targets.push(index);
  return targets;
}

function copyCards(id, targets) {
  const copied = targets.filter(({page, slot}) => printPages[page][slot] !== id);
  if (!copied.length) return false;
  if (totalPrintCount() + copied.length > printLimit) {
    $('print-count').textContent = printLimitMessage;
    return false;
  }
  const displaced = [];
  for (const {page, slot} of copied) {
    const previous = printPages[page][slot];
    if (previous) displaced.push({id: previous, page});
    printPages[page][slot] = id;
  }
  for (const card of displaced) placeNextCard(card.id, card.page);
  const item = queue.get(id);
  item.count = printCount(item) + copied.length;
  arrangePrint = true;
  renderQueue();
  return true;
}

labelPreview.addEventListener('click', event => {
  if (skipPreviewClick && (event.detail || event.pointerType === 'touch')) return;
  const card = event.target.closest('.preview-card');
  const empty = event.target.closest('.preview-empty');
  if (card) openCopyMenu(card);
  else if (empty && !empty.disabled) openPlaceForm(empty);
});
copyMenu.addEventListener('click', event => {
  const action = event.target.closest('[data-copy]');
  if (!action || activeCardPopup !== copyMenu || action.disabled) return;
  const {page, slot: from} = slotPosition(cardPopupAnchor);
  const targets = copyTargets(from, action.dataset.copy).map(slot => ({page, slot}));
  if (copyCards(printPages[page][from], targets)) {
    previewSlot(page, from)?.querySelector('button').focus({preventScroll: true});
  } else closeCardPopup(true);
});
placeForm.addEventListener('submit', event => {
  event.preventDefault();
  if (activeCardPopup !== placeForm) return;
  const entryNo = placeForm.elements.entry_no.valueAsNumber;
  const receipt = state.receipts.find(item =>
    Number(item.entry_no) === entryNo && item.active !== false && !receiptStatusPending.has(item.id));
  if (!receipt || totalPrintCount() >= printLimit) {
    $('card-place-status').textContent = receipt ? printLimitMessage : '該当する有効なNo.がありません。';
    positionCardPopup();
    return;
  }
  const {page: pageIndex, slot: index} = slotPosition(cardPopupAnchor);
  const page = printPages[pageIndex] ??= Array(cardsPerPage).fill(null);
  if (page[index] != null) return;
  const item = queue.get(receipt.id);
  if (item) item.count = printCount(item) + 1;
  else queue.set(receipt.id, {receipt, count: 1});
  page[index] = receipt.id;
  arrangePrint = true;
  renderQueue();
  previewSlot(pageIndex, index)?.querySelector('button').focus({preventScroll: true});
});
function removePreviewCard(pageIndex, slot) {
  const page = printPages[pageIndex];
  const id = page?.[slot];
  const item = queue.get(id);
  if (!item || !confirmPrintRemoval(item, 1)) return;
  page[slot] = null;
  const count = printCount(item) - 1;
  if (count > 0) item.count = count;
  else queue.delete(id);
  arrangePrint = true;
  renderQueue();
}
function confirmHeldCard(active) {
  if (drag !== active || active.moving || active.longPressed || document.hidden) return;
  window.clearTimeout(active.longPressTimer);
  active.longPressed = true;
  skipPreviewClick = true;
  removePreviewCard(active.sourcePage, active.sourceSlot);
}
labelPreview.addEventListener('contextmenu', event => {
  const card = event.target.closest('.preview-card');
  if (!card) return;
  event.preventDefault();
  if (drag?.longPressTimer && (event.pointerType !== 'mouse' || event.sourceCapabilities?.firesTouchEvents)) {
    confirmHeldCard(drag);
    return;
  }
  if (drag || event.pointerType === 'touch' || event.sourceCapabilities?.firesTouchEvents) return;
  const {page, slot} = slotPosition(card);
  removePreviewCard(page, slot);
});
document.addEventListener('pointerdown', event => {
  if (activeCardPopup && !activeCardPopup.contains(event.target)) closeCardPopup();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && activeCardPopup) closeCardPopup(true);
  if (drag && event.key === 'Shift') drag.shiftKey = true;
});
document.addEventListener('keyup', event => {
  if (drag && event.key === 'Shift') drag.shiftKey = false;
});

function crossesSlot(from, to, rect) {
  let enter = 0;
  let exit = 1;
  for (const [start, end, low, high] of [
    [from.x, to.x, rect.left, rect.right],
    [from.y, to.y, rect.top, rect.bottom]
  ]) {
    const delta = end - start;
    if (delta === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const a = (low - start) / delta;
    const b = (high - start) / delta;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (enter > exit) return false;
  }
  return true;
}

function previewDragCard(className) {
  const copy = drag.original.cloneNode(true);
  copy.classList.add(className);
  copy.setAttribute('aria-hidden', 'true');
  return copy;
}

function previewDragCopies(from, to) {
  drag.copying = true;
  drag.sourceElement.classList.add('drag-copy-source');
  const top = Math.min(from.y, to.y);
  const bottom = Math.max(from.y, to.y);
  for (const preview of labelPreview.children) {
    const bounds = preview.getBoundingClientRect();
    if (bounds.top > bottom || bounds.bottom < top) continue;
    const page = printPages[Number(preview.dataset.page)];
    for (const slot of preview.querySelectorAll('[data-slot]')) {
      if (page[Number(slot.dataset.slot)] === drag.cardId || drag.copies.has(slot) ||
          !crossesSlot(from, to, slot.getBoundingClientRect())) continue;
      drag.copies.add(slot);
      slot.classList.add('drag-copy-target');
      slot.append(previewDragCard('drag-copy'));
    }
  }
}

function dragTargetAt(point) {
  const slot = document.elementFromPoint(point.x, point.y)?.closest('[data-slot]');
  return slot && labelPreview.contains(slot) ? slot : null;
}

function highlightDragTarget(point) {
  drag.target?.classList.remove('drop-target');
  drag.target = dragTargetAt(point);
  if (drag.target !== drag.sourceElement) drag.target?.classList.add('drop-target');
}

function scrollPrintDrag() {
  drag.scrollFrame = 0;
  const point = drag.previous;
  const bounds = printPanel.getBoundingClientRect();
  const top = Math.max(bounds.top, 0);
  const bottom = Math.min(bounds.bottom, window.innerHeight);
  if (point.x < bounds.left || point.x > bounds.right || point.y < top || point.y > bottom) return;
  const edge = Math.min(44, (bottom - top) / 2);
  const scroll = Math.max(0, point.y - bottom + edge) - Math.max(0, top + edge - point.y);
  if (!scroll) return;
  const previousTop = printPanel.scrollTop;
  const previousWindowTop = window.scrollY;
  const step = Math.sign(scroll) * Math.ceil(Math.abs(scroll) / 3);
  printPanel.scrollTop += step;
  if (printPanel.scrollTop === previousTop) window.scrollBy(0, step);
  const distance = printPanel.scrollTop - previousTop + window.scrollY - previousWindowTop;
  if (!distance) return;
  if (drag.shiftKey) previewDragCopies({x: point.x, y: point.y - distance}, point);
  highlightDragTarget(point);
  drag.scrollFrame = requestAnimationFrame(scrollPrintDrag);
}

function clearCardDrag() {
  if (!drag) return;
  const active = drag;
  drag = null;
  window.clearTimeout(active.longPressTimer);
  cancelAnimationFrame(active.scrollFrame);
  active.follower?.remove();
  active.sourceElement.classList.remove('drag-source', 'drag-copy-source');
  active.target?.classList.remove('drop-target');
  for (const slot of active.copies) {
    slot.classList.remove('drag-copy-target');
    slot.querySelector('.drag-copy').remove();
  }
  if (labelPreview.hasPointerCapture(active.pointerId)) labelPreview.releasePointerCapture(active.pointerId);
}

labelPreview.addEventListener('pointerdown', event => {
  if (event.button !== 0 || drag || (event.pointerType === 'touch' && !event.isPrimary)) return;
  skipPreviewClick = false;
  const card = event.target.closest('.preview-card');
  if (!card) return;
  const sourceElement = card.closest('[data-slot]');
  const {page: sourcePage, slot: sourceSlot} = slotPosition(card);
  const start = {x: event.clientX, y: event.clientY};
  const canDrag = event.pointerType !== 'touch' || Boolean(event.target.closest('.preview-drag-handle'));
  drag = {pointerId: event.pointerId, sourcePage, sourceSlot, sourceElement, cardId: printPages[sourcePage][sourceSlot],
    original: sourceElement.querySelector('.card-label'), start, previous: start, target: null, moving: false,
    canDrag, copying: false, copies: new Set(), scrollFrame: 0};
  card.setPointerCapture(event.pointerId);
  if (!canDrag) {
    const active = drag;
    active.longPressTimer = window.setTimeout(() => confirmHeldCard(active), cardLongPressDelay);
  }
});
labelPreview.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.pointerId || drag.longPressed) return;
  const point = {x: event.clientX, y: event.clientY};
  if (!drag.moving) {
    if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 7) return;
    window.clearTimeout(drag.longPressTimer);
    if (!drag.canDrag) {
      skipPreviewClick = true;
      return;
    }
    drag.moving = true;
    labelPreview.setPointerCapture(event.pointerId);
    const card = drag.original.getBoundingClientRect();
    drag.offsetX = drag.start.x - card.left;
    drag.offsetY = drag.start.y - card.top;
    drag.follower = previewDragCard('drag-follower');
    drag.follower.style.transform = 'scale(' + (labelPreview.style.getPropertyValue('--preview-scale') || 1) + ')';
    document.body.append(drag.follower);
    drag.sourceElement.classList.add('drag-source');
  }
  drag.follower.style.left = (point.x - drag.offsetX) + 'px';
  drag.follower.style.top = (point.y - drag.offsetY) + 'px';
  drag.shiftKey = event.shiftKey;
  if (drag.shiftKey) previewDragCopies(drag.previous, point);
  drag.previous = point;
  highlightDragTarget(point);
  if (!drag.scrollFrame) drag.scrollFrame = requestAnimationFrame(scrollPrintDrag);
});
function finishCardDrag(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  // Ignore the card button losing capture when the preview takes over the drag.
  if (event.type === 'lostpointercapture' && drag.moving && event.target !== labelPreview) return;
  const dropped = event.type === 'pointerup';
  const point = {x: event.clientX, y: event.clientY};
  const active = drag;
  if (dropped && active.moving && event.shiftKey) previewDragCopies(active.previous, point);
  clearCardDrag();
  if (!active.moving) return;
  skipPreviewClick = true;
  if (!dropped) return;
  if (active.copying) {
    copyCards(active.cardId, [...active.copies].map(slotPosition));
    return;
  }
  const target = dragTargetAt(point);
  if (!target || target === active.sourceElement) return;
  const {page: targetPage, slot: targetSlot} = slotPosition(target);
  const from = printPages[active.sourcePage];
  const to = printPages[targetPage];
  [from[active.sourceSlot], to[targetSlot]] = [to[targetSlot], from[active.sourceSlot]];
  arrangePrint = true;
  updatePrintPreview();
}
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  labelPreview.addEventListener(event, finishCardDrag);
}

function renderQueue() {
  $('label-queue').hidden = queue.size === 0;
  $('label-queue-rows').innerHTML = [...queue.values()].map(item => {
    const r = item.receipt;
    return '<tr class="queue-item" data-id="' + escapeHtml(r.id) + '"><td>' + yearLabel(r.harvest_year) +
      ' №' + r.entry_no + '</td><td>' + escapeHtml(r.supplier_name) + '</td><td>' + escapeHtml(r.grade) +
      '</td><td><input type="number" aria-label="枚数" min="1" max="1200" step="1" value="' + printCount(item) +
      '" data-count required></td><td><button type="button" data-remove>外す</button></td></tr>';
  }).join('');
  updatePrintPreview();
}

$('label-queue').addEventListener('change', event => {
  const input = event.target;
  if (!input.matches('[data-count]')) return;
  const item = queue.get(input.closest('.queue-item').dataset.id);
  if (!item) return;
  if (!input.validity.valid) {
    input.value = printCount(item);
    return;
  }
  item.count = input.valueAsNumber;
  updatePrintPreview();
});
$('label-queue').addEventListener('click', event => {
  if (!event.target.matches('[data-remove]')) return;
  const id = event.target.closest('.queue-item').dataset.id;
  const item = queue.get(id);
  if (!item || !confirmPrintRemoval(item, printCount(item))) return;
  queue.delete(id);
  renderQueue();
});
$('print-button').addEventListener('click', () => {
  $('print-output').innerHTML = printPages.map(page => renderSheet(page.map((id, index) =>
    id ? labelCard(queue.get(id).receipt, index) : ''))).join('');
  fitCardText($('print-output'));
  window.print();
});
window.addEventListener('afterprint', () => $('print-output').replaceChildren());

function bindReceiptSplitter() {
  const workspace = $('receipts');
  const splitter = $('receipt-splitter');
  const storageKey = 'garlic.purchase.receiptListWidth';
  const min = Number(splitter.getAttribute('aria-valuemin'));
  const max = Number(splitter.getAttribute('aria-valuemax'));
  let listPercent = 50;
  let pointer = null;

  function setListPercent(value) {
    listPercent = Math.max(min, Math.min(value, max));
    const rounded = Math.round(listPercent);
    workspace.style.setProperty('--receipt-list-fraction', String(listPercent / 100));
    splitter.setAttribute('aria-valuenow', String(rounded));
    splitter.setAttribute('aria-valuetext', rounded + '%');
  }

  function rememberWidth() {
    try { localStorage.setItem(storageKey, String(listPercent)); } catch {}
  }

  try {
    const saved = Number.parseFloat(localStorage.getItem(storageKey));
    if (Number.isFinite(saved)) setListPercent(saved);
  } catch {}

  splitter.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || pointer) return;
    pointer = {
      id: event.pointerId, x: event.clientX, startPercent: listPercent,
      availableWidth: workspace.clientWidth - splitter.offsetWidth
    };
    event.preventDefault();
    splitter.focus({preventScroll: true});
    splitter.setPointerCapture(event.pointerId);
    workspace.classList.add('is-resizing');
  });
  splitter.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer?.id) return;
    setListPercent(pointer.startPercent + (event.clientX - pointer.x) / pointer.availableWidth * 100);
  });
  splitter.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== pointer?.id) return;
    pointer = null;
    workspace.classList.remove('is-resizing');
    rememberWidth();
  });
  splitter.addEventListener('keydown', event => {
    const changes = {ArrowLeft: listPercent - 5, ArrowRight: listPercent + 5, Home: min, End: max};
    if (!Object.hasOwn(changes, event.key)) return;
    event.preventDefault();
    setListPercent(changes[event.key]);
    rememberWidth();
  });
  splitter.addEventListener('dblclick', () => {
    setListPercent(50);
    rememberWidth();
  });
}
bindReceiptSplitter();

for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => {
    showView(button.dataset.view);
    if (button.dataset.view === 'suppliers') refreshSuppliers();
    else loadPriceMarkRules().catch(error => setStatus(error.message));
  });
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (dialog.dataset.saving) event.preventDefault(); });
}
$('year').addEventListener('change', async () => {
  const select = $('year');
  select.disabled = true;
  try {
    await load(Number(select.value));
    setStatus('');
  } catch (error) {
    select.value = String(activeYear);
    setStatus(error.message);
  } finally {
    select.disabled = false;
  }
});
function applyPriceDisplay(visible) {
  showPrintPrice = visible;
  $('show-price').checked = visible;
  if ($('receipt-dialog').open) renderReceiptPreview();
  updatePrintPreview();
}

$('show-price').addEventListener('change', event => {
  const visible = event.target.checked;
  localStorage.setItem(priceDisplayKey, String(visible));
  applyPriceDisplay(visible);
});
window.addEventListener('storage', event => {
  if (event.key === priceDisplayKey) applyPriceDisplay(event.newValue !== 'false');
});
function refreshReceiptList() {
  $('receipt-table-scroll').scrollTop = 0;
  renderReceipts();
}

function positionColumnFilter() {
  if (!openFilter || !filterPopover.matches(':popover-open')) return;
  const button = openFilter.filterButton;
  const anchor = button.getBoundingClientRect();
  const table = button.closest('.table-wrap').getBoundingClientRect();
  const panel = button.closest('.panel').getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const right = left + (viewport?.width ?? innerWidth);
  const bottom = top + (viewport?.height ?? innerHeight);
  if (anchor.right <= Math.max(left, table.left) || anchor.left >= Math.min(right, table.right) ||
      anchor.bottom <= Math.max(top, panel.top) || anchor.top >= Math.min(bottom, panel.bottom)) {
    filterPopover.hidePopover();
    return;
  }
  const margin = 8;
  const gap = 4;
  const width = Math.min(260, right - left - margin * 2);
  filterPopover.style.width = width + 'px';
  filterPopover.style.maxHeight = (bottom - top - margin * 2) + 'px';
  const height = filterPopover.offsetHeight;
  const below = anchor.bottom + gap;
  const preferAbove = below + height > bottom - margin && anchor.top - top > bottom - anchor.bottom;
  const preferredTop = preferAbove ? anchor.top - gap - height : below;
  filterPopover.style.left = Math.max(left + margin, Math.min(anchor.left, right - width - margin)) + 'px';
  filterPopover.style.top = Math.max(top + margin, Math.min(preferredTop, bottom - height - margin)) + 'px';
}

function showColumnFilter(column) {
  if (openFilter === column && filterPopover.matches(':popover-open')) {
    filterPopover.hidePopover();
    return;
  }
  openFilter?.filterButton.setAttribute('aria-expanded', 'false');
  openFilter = column;
  const button = column.filterButton;
  $('column-filter-title').textContent = button.title;
  $('column-filter-fields').replaceChildren(...column.fields.map(([name, control]) => {
    const label = document.createElement('label');
    label.append(name ?? column.label, control);
    return label;
  }));
  clearColumnFilter.disabled = !columnHasFilter(column);
  if (!filterPopover.matches(':popover-open')) filterPopover.showPopover({source: button});
  positionColumnFilter();
  if (filterPopover.matches(':popover-open')) {
    button.setAttribute('aria-expanded', 'true');
    column.fields[0][1].focus({preventScroll: true});
  }
}

filterPopover.addEventListener('beforetoggle', event => {
  if (event.newState !== 'closed') return;
  openFilter?.filterButton.setAttribute('aria-expanded', 'false');
  openFilter = null;
});
document.addEventListener('scroll', event => {
  if (!filterPopover.contains(event.target)) positionColumnFilter();
}, true);
window.addEventListener('resize', positionColumnFilter);
window.visualViewport?.addEventListener('resize', positionColumnFilter);
window.visualViewport?.addEventListener('scroll', positionColumnFilter);
filterPopover.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault();
  filterPopover.hidePopover();
});
filterPopover.addEventListener('input', () => openFilter?.render());
clearColumnFilter.addEventListener('click', () => {
  const column = openFilter;
  if (!column) return;
  resetColumnFilter(column);
  column.render();
  column.fields[0][1].focus({preventScroll: true});
});
bindSupplierTabs($('purchase-supplier-tabs'), () => {
  filterPopover.hidePopover();
  renderSuppliers();
});
const receiptForm = $('receipt-form');
const supplierPicker = bindReceiptPicker($('receipt-supplier-input'), receiptForm.elements.supplier, supplierChoices);
const gradePicker = bindReceiptPicker($('receipt-grade-input'), receiptForm.elements.grade, gradeChoices);
for (const control of [receiptForm.elements.harvest_year, receiptForm.elements.receipt_date]) {
  control.addEventListener('input', () => {
    supplierPicker.refresh();
    renderNumberPreview();
  });
}
$('receipt-supplier-input').addEventListener('input', renderNumberPreview);
$('receipt-supplier-input').addEventListener('change', renderNumberPreview);
receiptForm.addEventListener('input', renderReceiptPreview);
receiptForm.addEventListener('change', renderReceiptPreview);
document.querySelector('[data-master-create]').addEventListener('click', () => {
  if (canManageMasters) openMaster();
});

function bindEditableRows(tbody, lookup, openEditor, updateStatus, label) {
  function openRow(event) {
    if (event.target.closest('button, .status-switch')) return;
    const row = event.target.closest('.editable-row');
    if (!row || row.querySelector('[data-row-active]')?.disabled) return;
    if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
    const item = lookup(row.dataset.rowKey);
    if (!item) return;
    event.preventDefault();
    openEditor(item);
  }

  tbody.addEventListener('click', openRow);
  tbody.addEventListener('keydown', openRow);
  if (!updateStatus) return;
  tbody.addEventListener('change', async event => {
    const input = event.target;
    const row = input.closest('.editable-row');
    if (!row || !input.matches('[data-row-active]') || input.disabled) return;
    const item = lookup(row.dataset.rowKey);
    if (!item) return;
    const active = input.checked;
    input.disabled = true;
    try {
      await updateStatus(item, active);
      setStatus(label(item) + (active ? 'を有効にしました。' : 'を無効にしました。'), true);
    } catch (error) {
      input.checked = item.active;
      setStatus(error.message);
    } finally {
      input.disabled = false;
    }
  });
}

bindEditableRows($('grade-rows'), position => state.masters.find(item => item.display_order === Number(position)), openMaster,
  async (grade, active) => {
    await saveGrade(grade.name, grade.name, active);
    const saved = state.masters.find(item => item.name === grade.name);
    if (saved) saved.active = active;
    renderMasters();
  }, () => '規格');

const findSupplier = key => state.suppliers.find(item => supplierKey(item.kind, item.code) === key);
for (const kind of supplierKinds) {
  bindEditableRows(supplierRows(kind), findSupplier, openSupplier,
    async (supplier, active) => {
      const result = await saveProducer(supplier.kind, supplier.code, supplier.name, active, supplier);
      if (!result) {
        await refreshSuppliers();
        return;
      }
      suppliersRequestNo++;
      const saved = findSupplier(supplierKey(supplier.kind, supplier.code));
      if (!saved) return;
      saved.active = result.active;
      saved.updated_at = result.updated_at;
      renderSuppliers();
    }, supplier => supplierLabel(supplier.kind));
}

$('receipt-create').addEventListener('click', () => { openReceipt(); refreshSuppliers(); });
$('supplier-refresh').addEventListener('click', refreshSuppliers);
window.addEventListener('storage', event => { if (event.key === producerChangeKey) refreshSuppliers(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (!$('suppliers').hidden || $('receipt-dialog').open)) refreshSuppliers();
});
$('supplier-create').addEventListener('click', () => openSupplier());
const findReceipt = id => state.receipts.find(receipt => receipt.id === id);
const receiptRows = $('receipt-rows');
bindEditableRows(receiptRows, id => {
  const receipt = findReceipt(id);
  return receipt && receipt.active !== false && !receiptStatusPending.has(id) ? receipt : null;
}, openReceipt);
receiptRows.addEventListener('click', event => {
  const button = event.target.closest('button[data-print-id]');
  if (!button) return;
  const id = button.dataset.printId;
  const receipt = findReceipt(id);
  if (!receipt || receipt.active === false || receiptStatusPending.has(id)) return;
  if (!queue.has(id)) queue.set(id, {receipt});
  renderQueue();
});
receiptRows.addEventListener('click', async event => {
  const button = event.target.closest('button[data-receipt-status]');
  if (!button || !canEdit) return;
  const receipt = findReceipt(button.dataset.receiptStatus);
  if (!receipt || receiptStatusPending.has(receipt.id)) return;
  const active = receipt.active === false;
  const label = yearLabel(receipt.harvest_year) + '産 No. ' + receipt.entry_no;
  if (!active && !window.confirm(label + 'の仕入明細を無効にしますか？')) return;
  receiptStatusPending.add(receipt.id);
  renderReceipts();
  try {
    const saved = await auth.rpc('garlic_purchase_set_receipt_active', {
      p_id: receipt.id, p_active: active, p_version: receipt.updated_at
    });
    const current = findReceipt(receipt.id);
    if (current) Object.assign(current, saved);
    if (!saved.active) {
      queue.delete(receipt.id);
      renderQueue();
    }
    const message = label + (saved.active ? 'を有効に戻しました。' : 'を無効にしました。');
    setStatus(message, true);
    try {
      await load(Number($('year').value) || activeYear);
    } catch {
      setStatus(message + ' 一覧の再取得に失敗しました。画面を再読み込みしてください。');
    }
  } catch (error) {
    setStatus(error.message);
  } finally {
    receiptStatusPending.delete(receipt.id);
    renderReceipts();
  }
});
async function start() {
  session = await auth.session();
  if (!session) return setStatus('業務メニューからログインしてください。');
  if (!auth.allows(session, appId)) return setStatus('にんにく仕入管理の利用権限を管理者に確認してください。');
  canEdit = auth.allows(session, appId, 'operator');
  canEditVendors = auth.allows(session, 'garlic_fridge', 'admin');
  $('session-user').textContent = session.workerName;
  $('businessLogout').hidden = false;
  $('receipt-create').hidden = !canEdit;
  canManageMasters = auth.allows(session, appId, 'admin');
  for (const button of document.querySelectorAll('[data-master-create]')) button.hidden = !canManageMasters;
  editPriceMark();
  priceMarkForm.hidden = !canManageMasters;
  $('price-mark-edit-heading').hidden = !canManageMasters;
  applyPriceDisplay(localStorage.getItem(priceDisplayKey) !== 'false');
  await Promise.all([load(currentYear, true), loadPriceMarkRules()]);
  $('price-display').hidden = false;
  $('workspace').hidden = false;
  setStatus('');
}
start().catch(error => setStatus(error.message));
