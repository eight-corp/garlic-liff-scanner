
'use strict';

const appId = 'garlic_purchase';
const markOptions = ['白', '黒', 'むき'];
const producerChangeKey = 'garlic.producers.changed';
const auth = window.BusinessAuth;
auth.init(window.BusinessConfig.url, window.BusinessConfig.key);

const $ = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]);
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Tokyo'}).format(new Date());
const currentYear = Number(today.slice(0, 4));
const yearLabel = year => year === 2019 ? '令和元年' : '令和' + (year - 2018) + '年';
const dateLabel = date => {
  const [year, month, day] = date.split('-').map(Number);
  return yearLabel(year) + month + '月' + day + '日';
};
const number = value => value == null ? '—' : Number(value).toLocaleString('ja-JP', {maximumFractionDigits: 8});
const supplierCode = (kind, code) => String(code).padStart(kind === '農家' ? 3 : 2, '0');
const producerNo = (year, code) => String((year - 2018) % 10) + supplierCode('農家', code);
const supplierKey = (kind, code) => kind + ':' + code;
const managementNo = receipt => receipt.management_no;
const priceLabel = receipt => {
  if (receipt.price_low == null) return '—';
  const low = '¥' + number(receipt.price_low);
  return receipt.price_high == null ? low : low + ' ～ ¥' + number(receipt.price_high);
};

const pageSize = 30;
const queue = new Map();
let state = {suppliers: [], receipts: [], years: [], masters: [], handlers: []};
let session;
let canEdit = false;
let canManageMasters = false;
let editingMaster;
let activeYear = currentYear;
let page = 0;
let requestNo = 0;
let suppliersRequestNo = 0;
let editingReceipt;
let editingSupplier;
let receiptId;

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
}

function renderReceipts() {
  const query = normalize($('receipt-search').value);
  const rows = state.receipts.filter(receipt => normalize([
    receipt.entry_no, receipt.supplier_name, managementNo(receipt), receipt.grade
  ].join(' ')).includes(query));
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  page = Math.min(page, pages - 1);
  $('receipt-count').textContent = rows.length + '件';
  $('page').textContent = (page + 1) + ' / ' + pages;
  $('previous').disabled = page === 0;
  $('next').disabled = page + 1 >= pages;
  $('receipt-rows').innerHTML = rows.slice(page * pageSize, (page + 1) * pageSize).map(receipt => {
    const r = receipt;
    const id = escapeHtml(r.id);
    return '<tr><td>' + r.entry_no + '</td><td>' + dateLabel(r.receipt_date) + '</td><td>' +
      escapeHtml(r.supplier_name) + '</td><td>' + managementNo(r) + '</td><td>' + escapeHtml(r.grade) +
      '</td><td>' + priceLabel(r) +
      '</td><td>' + number(r.brix) + '</td><td>' + escapeHtml(r.handler) +
      '</td><td><button type="button" data-print-id="' + id + '">印刷に追加</button>' +
      (canEdit ? '<button type="button" data-edit-id="' + id + '">編集</button>' : '') + '</td></tr>';
  }).join('') || '<tr><td colspan="9">該当するカードがありません。</td></tr>';
}

function matchesSupplier(supplier, query) {
  return normalize(supplier.name + ' ' + supplier.code + ' ' + supplierCode(supplier.kind, supplier.code)).includes(query);
}

function renderSuppliers() {
  const year = Number($('producer-year').value);
  const query = normalize($('supplier-search').value);
  const suppliers = state.suppliers.filter(s => s.kind === '農家' &&
    (matchesSupplier(s, query) || producerNo(year, s.code).includes(query)));
  $('supplier-count').textContent = suppliers.length + '件';
  $('supplier-rows').innerHTML = suppliers.map(supplier =>
    editableListRow(supplier, supplier.code, producerNo(year, supplier.code), canEdit)
  ).join('') || '<tr><td colspan="3">該当する生産者がいません。</td></tr>';
}

function editableListRow(item, key, number, editable) {
  const name = escapeHtml(item.name);
  const editAttrs = editable ? ' class="editable-row" tabindex="0" aria-label="' + name + 'を編集"' : '';
  return '<tr data-row-key="' + key + '"' + editAttrs + '><td>' + escapeHtml(number) +
    '</td><td>' + name + '</td><td><label class="status-switch">' +
    '<input type="checkbox" role="switch" data-row-active aria-label="' + name + 'の有効・無効"' +
    (item.active ? ' checked' : '') + (editable ? '' : ' disabled') + '>' +
    '<span class="switch-track" aria-hidden="true"></span><span class="switch-on" aria-hidden="true">有効</span>' +
    '<span class="switch-off" aria-hidden="true">無効</span></label></td></tr>';
}

function renderMasters() {
  $('grade-rows').innerHTML = state.masters.map(grade =>
    editableListRow(grade, grade.display_order, grade.display_order, canManageMasters)
  ).join('') || '<tr><td colspan="3">登録がありません。</td></tr>';
}

async function refreshSuppliers() {
  if (!session || $('workspace').hidden) return;
  const request = ++suppliersRequestNo;
  try {
    const data = await auth.rpc('garlic_purchase_list', {p_year: null});
    if (request !== suppliersRequestNo) return;
    state.suppliers = data.suppliers;
    state.handlers = data.handlers;
    renderSuppliers();
    if ($('receipt-dialog').open) {
      const form = $('receipt-form');
      fillSupplierPicker(form.elements.supplier.value);
      fillHandlerSelect(form.elements.handler_worker_id.value);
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
  activeYear = year;
  page = 0;
  const years = [...new Set([currentYear - 1, currentYear, currentYear + 1, year, ...data.years])].sort((a, b) => b - a);
  $('year').replaceChildren(...years.map(item => new Option(yearLabel(item), item)));
  $('year').value = String(year);
  $('producer-year').replaceChildren(...years.map(item => new Option(yearLabel(item), item)));
  $('producer-year').value = String(year);
  for (const receipt of state.receipts) {
    if (queue.has(receipt.id)) queue.get(receipt.id).receipt = receipt;
  }
  renderReceipts();
  renderSuppliers();
  renderMasters();
  renderQueue();
}

function fillSupplierPicker(key) {
  const select = $('receipt-form').elements.supplier;
  const query = normalize($('pick-search').value);
  const year = selectedHarvestYear();
  const initialKey = editingReceipt && supplierKey(editingReceipt.supplier_kind, editingReceipt.supplier_code);
  const available = state.suppliers.filter(supplier => {
    const id = supplierKey(supplier.kind, supplier.code);
    return id === key || id === initialKey || (supplier.kind === '農家' && supplier.active &&
      (matchesSupplier(supplier, query) || (year && producerNo(year, supplier.code).includes(query))));
  });
  const choices = available.map(s => {
    const code = year && s.kind === '農家' ? producerNo(year, s.code) : supplierCode(s.kind, s.code);
    return new Option(code + '　' + s.name, supplierKey(s.kind, s.code));
  });
  select.replaceChildren(new Option('選択してください', ''), ...choices);
  select.value = choices.some(option => option.value === key) ? key : '';
  renderNumberPreview();
}

function selectedHarvestYear() {
  const input = $('receipt-form').elements.harvest_year;
  return input.validity.valid ? input.valueAsNumber + 2018 : null;
}

function renderNumberPreview() {
  const year = selectedHarvestYear();
  const [kind, code] = $('receipt-form').elements.supplier.value.split(':');
  $('number-preview').textContent = year && kind === '農家' ? '生産者番号 ' + producerNo(year, Number(code)) : '';
}

function fillGradeSelect(saved) {
  const select = $('receipt-form').elements.grade;
  const choices = state.masters.filter(item => item.active)
    .map(item => new Option(item.name, item.name));
  if (saved && !choices.some(option => option.value === saved)) choices.unshift(new Option(saved, saved));
  select.replaceChildren(new Option(choices.length ? '選択してください' : '規格一覧に規格を登録してください', ''), ...choices);
  select.value = saved || '';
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
  $('receipt-title').textContent = receipt ? 'カード №' + receipt.entry_no : 'カードを登録';
  for (const field of ['company', 'price_low', 'price_high', 'brix', 'return_containers']) {
    form.elements[field].value = receipt?.[field] ?? '';
  }
  form.elements.harvest_year.readOnly = Boolean(receipt);
  form.elements.harvest_year.value = receipt ? receipt.harvest_year - 2018 : '';
  form.elements.receipt_date.value = receipt?.receipt_date ?? today;
  if (!receipt) form.elements.company.value = 'エイト';
  fillGradeSelect(receipt?.grade);
  fillHandlerSelect(receipt ? '' : session.workerId);
  fillSupplierPicker(receipt ? supplierKey(receipt.supplier_kind, receipt.supplier_code) : '');
  $('receipt-dialog').showModal();
}

function openSupplier(supplier) {
  editingSupplier = supplier;
  const form = $('supplier-form');
  form.reset();
  form.querySelector('.form-status').textContent = '';
  $('supplier-title').textContent = supplier ? '生産者を編集' : '生産者を登録';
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

saveForm($('receipt-form'), async () => {
  const formData = new FormData($('receipt-form'));
  const data = Object.fromEntries(formData);
  data.marks = formData.getAll('marks');
  const [kind, code] = data.supplier.split(':');
  delete data.supplier;
  for (const key of ['price_low', 'price_high', 'brix']) {
    data[key] = data[key] === '' ? null : Number(data[key]);
  }
  if (data.price_high != null && (data.price_low == null || data.price_high < data.price_low)) {
    throw new Error('価格（上）は価格（下）以上で入力してください。');
  }
  const result = await auth.rpc('garlic_purchase_save_receipt', {
    p_receipt: {...data, harvest_year: Number(data.harvest_year) + 2018, id: receiptId, supplier_kind: kind, supplier_code: Number(code)},
    p_version: editingReceipt?.updated_at ?? null
  });
  return [result.harvest_year, 'カード №' + result.entry_no + 'を保存しました。'];
});

async function saveProducer(code, name, active, previous) {
  const result = await auth.rpc('save_shared_garlic_producer', {
    p_code: code, p_name: name, p_active: active,
    p_create: !previous, p_version: previous?.updated_at ?? null
  });
  try { localStorage.setItem(producerChangeKey, String(Date.now())); } catch {}
  return result.producer;
}

saveForm($('supplier-form'), async () => {
  const form = $('supplier-form').elements;
  await saveProducer(Number(form.code.value), form.name.value.trim(), form.active.checked, editingSupplier);
  return [activeYear, '生産者を保存しました。'];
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

function labelCard(item) {
  const r = item.receipt;
  const value = content => {
    const text = String(content ?? '');
    return '<span class="card-value' + (text.length > 17 ? ' compact' : '') + '">' + escapeHtml(text) + '</span>';
  };
  const line = (title, content, extra = '') =>
    '<div class="card-line"><span class="card-field">' + title + '</span>' + value(content) + extra + '</div>';
  const selected = item.marks ?? receiptMarks(r);
  const markings = '<span class="markings">' + markOptions.map(mark =>
    '<span' + (selected.includes(mark) ? ' class="marked"' : '') + '>' + mark + '</span>').join('') + '</span>';
  return '<article class="card-label"><div class="card-head">' + value(r.company) + '<span class="card-crop">' + yearLabel(r.harvest_year) + '産</span>' + value(managementNo(r)) + '</div>' +
    line(r.supplier_kind === '農家' ? '生産者' : '仕入先', r.supplier_name) +
    line('仕入日', dateLabel(r.receipt_date)) + line('規格', r.grade) +
    line('糖度', r.brix == null ? '' : number(r.brix), markings) +
    line('仕入価格', r.price_low == null ? '' : priceLabel(r)) + line('返却コンテナ', r.return_containers) + line('担当', r.handler) + '</article>';
}

function sheets(limit = Infinity) {
  const pages = [];
  let cards = [];
  for (const item of queue.values()) {
    const card = labelCard(item);
    for (let i = 0; i < item.count; i++) {
      cards.push(card);
      if (cards.length === 12) {
        pages.push('<div class="sheet">' + cards.join('') + '</div>');
        if (pages.length === limit) return pages.join('');
        cards = [];
      }
    }
  }
  if (cards.length) pages.push('<div class="sheet">' + cards.join('') + '</div>');
  return pages.join('');
}

function updatePrintPreview() {
  const count = [...queue.values()].reduce((sum, item) => sum + item.count, 0);
  $('print-button').disabled = count === 0 || count > 1200;
  $('print-count').textContent = count === 0 ? '選択された明細はありません。' : count > 1200 ?
    '一度に印刷できる枚数は1,200枚です。枚数を減らしてください。' :
    count + '枚 / A4 ' + Math.ceil(count / 12) + 'ページ' + (count > 12 ? '（先頭ページを表示）' : '');
  $('label-preview').innerHTML = sheets(1);
}

function renderQueue() {
  $('label-count').textContent = queue.size ? '(' + queue.size + ')' : '';
  $('label-queue').innerHTML = [...queue.values()].map(({receipt: r, count, marks = receiptMarks(r)}) =>
    '<div class="queue-item" data-id="' + escapeHtml(r.id) + '"><strong>' + yearLabel(r.harvest_year) +
    ' №' + r.entry_no + '　' + escapeHtml(r.supplier_name) + '　' + escapeHtml(r.grade) +
    '</strong><label>枚数<input type="number" min="1" max="1200" step="1" value="' + count +
    '" data-count required></label><fieldset class="mark-options"><legend>○を付ける</legend>' +
    markOptions.map(mark => '<label><input type="checkbox" value="' + mark + '" data-mark' +
      (marks.includes(mark) ? ' checked' : '') + '>' + mark + '</label>').join('') +
    '</fieldset><button type="button" data-remove>外す</button></div>').join('');
  updatePrintPreview();
}

$('label-queue').addEventListener('change', event => {
  const row = event.target.closest('.queue-item');
  const item = queue.get(row?.dataset.id);
  if (!item) return;
  if (event.target.matches('[data-count]')) {
    if (event.target.validity.valid) item.count = event.target.valueAsNumber;
    else event.target.value = item.count;
  }
  if (event.target.matches('[data-mark]')) {
    item.marks = Array.from(row.querySelectorAll('[data-mark]:checked'), option => option.value);
  }
  updatePrintPreview();
});
$('label-queue').addEventListener('click', event => {
  if (!event.target.matches('[data-remove]')) return;
  queue.delete(event.target.closest('.queue-item').dataset.id);
  renderQueue();
});
$('print-button').addEventListener('click', () => {
  $('print-output').innerHTML = sheets();
  window.print();
});
window.addEventListener('afterprint', () => $('print-output').replaceChildren());

for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => {
    showView(button.dataset.view);
    if (button.dataset.view === 'suppliers') refreshSuppliers();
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
$('receipt-search').addEventListener('input', () => { page = 0; renderReceipts(); });
$('previous').addEventListener('click', () => { page--; renderReceipts(); });
$('next').addEventListener('click', () => { page++; renderReceipts(); });
$('supplier-search').addEventListener('input', renderSuppliers);
$('producer-year').addEventListener('change', renderSuppliers);
$('pick-search').addEventListener('input', () => fillSupplierPicker($('receipt-form').elements.supplier.value));
$('receipt-form').elements.harvest_year.addEventListener('input', () =>
  fillSupplierPicker($('receipt-form').elements.supplier.value));
$('receipt-form').elements.supplier.addEventListener('change', renderNumberPreview);
document.querySelector('[data-master-create]').addEventListener('click', () => {
  if (canManageMasters) openMaster();
});

function bindEditableRows(tbody, lookup, openEditor, updateStatus, label) {
  function openRow(event) {
    if (event.target.closest('.status-switch')) return;
    const row = event.target.closest('.editable-row');
    if (!row || row.querySelector('[data-row-active]').disabled) return;
    if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
    const item = lookup(Number(row.dataset.rowKey));
    if (!item) return;
    event.preventDefault();
    openEditor(item);
  }

  tbody.addEventListener('click', openRow);
  tbody.addEventListener('keydown', openRow);
  tbody.addEventListener('change', async event => {
    const input = event.target;
    const row = input.closest('.editable-row');
    if (!row || !input.matches('[data-row-active]') || input.disabled) return;
    const item = lookup(Number(row.dataset.rowKey));
    if (!item) return;
    const active = input.checked;
    input.disabled = true;
    try {
      await updateStatus(item, active);
      setStatus(label + (active ? 'を有効にしました。' : 'を無効にしました。'), true);
    } catch (error) {
      input.checked = item.active;
      setStatus(error.message);
    } finally {
      input.disabled = false;
    }
  });
}

bindEditableRows($('grade-rows'), position => state.masters.find(item => item.display_order === position), openMaster,
  async (grade, active) => {
    await saveGrade(grade.name, grade.name, active);
    const saved = state.masters.find(item => item.name === grade.name);
    if (saved) saved.active = active;
  }, '規格');

const findProducer = code => state.suppliers.find(item => item.kind === '農家' && item.code === code);
bindEditableRows($('supplier-rows'), findProducer, openSupplier,
  async (supplier, active) => {
    const result = await saveProducer(supplier.code, supplier.name, active, supplier);
    suppliersRequestNo++;
    const saved = findProducer(supplier.code);
    if (!saved) return;
    saved.active = result.active;
    saved.updated_at = result.updated_at;
    const input = $('supplier-rows').querySelector('[data-row-key="' + supplier.code + '"] [data-row-active]');
    if (input) input.checked = saved.active;
  }, '生産者');

$('receipt-create').addEventListener('click', () => { openReceipt(); refreshSuppliers(); });
$('supplier-refresh').addEventListener('click', refreshSuppliers);
window.addEventListener('storage', event => { if (event.key === producerChangeKey) refreshSuppliers(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (!$('suppliers').hidden || $('receipt-dialog').open)) refreshSuppliers();
});
$('supplier-create').addEventListener('click', () => openSupplier());
$('receipt-rows').addEventListener('click', event => {
  const {editId, printId} = event.target.dataset;
  if (editId && canEdit) openReceipt(state.receipts.find(r => r.id === editId));
  if (printId) {
    const receipt = state.receipts.find(r => r.id === printId);
    if (!queue.has(printId)) queue.set(printId, {receipt, count: 1});
    renderQueue();
    showView('labels');
  }
});
async function start() {
  session = await auth.session();
  if (!session) return setStatus('業務メニューからログインしてください。');
  if (!auth.allows(session, appId)) return setStatus('にんにく仕入管理の利用権限を管理者に確認してください。');
  canEdit = auth.allows(session, appId, 'operator');
  $('session-user').textContent = session.workerName;
  $('receipt-create').hidden = $('supplier-create').hidden = !canEdit;
  canManageMasters = auth.allows(session, appId, 'admin');
  for (const button of document.querySelectorAll('[data-master-create]')) button.hidden = !canManageMasters;
  await load(currentYear, true);
  $('workspace').hidden = false;
  setStatus('');
}
start().catch(error => setStatus(error.message));
