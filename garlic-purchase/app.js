
'use strict';

const appId = 'garlic_purchase';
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
const supplierKey = (kind, code) => kind + ':' + code;
const managementNo = receipt => {
  const [year, month, day] = receipt.receipt_date.split('-');
  return (Number(year) - 2018) + (receipt.supplier_kind === '農家' ? '' : month + day) +
    supplierCode(receipt.supplier_kind, receipt.supplier_code);
};
const priceLabel = receipt => {
  if (receipt.price_low == null) return '—';
  const low = '¥' + number(receipt.price_low);
  return receipt.price_high == null ? low : low + ' ～ ¥' + number(receipt.price_high);
};

const pageSize = 30;
const queue = new Map();
let state = {suppliers: [], receipts: [], years: []};
let session;
let canEdit = false;
let activeYear = currentYear;
let page = 0;
let requestNo = 0;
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
    receipt.entry_no, receipt.supplier_name, managementNo(receipt), receipt.grade, receipt.statement_no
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
      '</td><td>' + number(r.quantity) + ' ' + escapeHtml(r.quantity_unit) + '</td><td>' + priceLabel(r) +
      '</td><td>' + number(r.brix) + '</td><td>' + escapeHtml(r.handler) +
      '</td><td><button type="button" data-print-id="' + id + '">印刷に追加</button>' +
      (canEdit ? '<button type="button" data-edit-id="' + id + '">編集</button>' : '') + '</td></tr>';
  }).join('') || '<tr><td colspan="10">該当する仕入明細がありません。</td></tr>';
}

function matchesSupplier(supplier, query) {
  return normalize(supplier.name + ' ' + supplier.code + ' ' + supplierCode(supplier.kind, supplier.code)).includes(query);
}

function renderSuppliers() {
  const filter = $('supplier-kind').value;
  const query = normalize($('supplier-search').value);
  const suppliers = state.suppliers.filter(s => (!filter || s.kind === filter) && matchesSupplier(s, query));
  $('supplier-count').textContent = suppliers.length + '件';
  $('supplier-rows').innerHTML = suppliers.map(supplier =>
    '<tr><td>' + escapeHtml(supplier.kind) + '</td><td>' + supplierCode(supplier.kind, supplier.code) +
    '</td><td>' + escapeHtml(supplier.name) + '</td><td>' + escapeHtml(supplier.contact) +
    '</td><td>' + (supplier.active ? '利用中' : '利用停止') + '</td><td>' +
    (canEdit ? '<button type="button" data-supplier="' + escapeHtml(supplierKey(supplier.kind, supplier.code)) +
      '">編集</button>' : '') + '</td></tr>'
  ).join('') || '<tr><td colspan="6">該当する仕入先がありません。</td></tr>';
}

async function load(year) {
  const request = ++requestNo;
  const data = await auth.rpc('garlic_purchase_list', {p_year: year});
  if (request !== requestNo) return;
  state = data;
  activeYear = year;
  page = 0;
  const years = [...new Set([currentYear, year, ...data.years])].sort((a, b) => b - a);
  $('year').replaceChildren(...years.map(item => new Option(yearLabel(item), item)));
  $('year').value = String(year);
  for (const receipt of state.receipts) {
    if (queue.has(receipt.id)) queue.get(receipt.id).receipt = receipt;
  }
  renderReceipts();
  renderSuppliers();
  renderQueue();
}

function fillSupplierPicker(key) {
  const select = $('receipt-form').elements.supplier;
  const query = normalize($('pick-search').value);
  const initialKey = editingReceipt && supplierKey(editingReceipt.supplier_kind, editingReceipt.supplier_code);
  const available = state.suppliers.filter(supplier => {
    const id = supplierKey(supplier.kind, supplier.code);
    return id === key || ((supplier.active || id === initialKey) && matchesSupplier(supplier, query));
  });
  const choices = available.map(s => new Option(s.kind + ' ' + supplierCode(s.kind, s.code) + '　' + s.name,
    supplierKey(s.kind, s.code)));
  select.replaceChildren(new Option('選択してください', ''), ...choices);
  select.value = choices.some(option => option.value === key) ? key : '';
}

function openReceipt(receipt) {
  editingReceipt = receipt;
  receiptId = receipt?.id || crypto.randomUUID();
  const form = $('receipt-form');
  form.reset();
  form.querySelector('.form-status').textContent = '';
  $('receipt-title').textContent = receipt ? '仕入明細 №' + receipt.entry_no : '仕入を登録';
  for (const field of ['receipt_date', 'company', 'grade', 'quantity', 'quantity_unit', 'price_low', 'price_high',
    'brix', 'purchase_value', 'statement_no', 'handler']) {
    form.elements[field].value = receipt?.[field] ?? '';
  }
  const date = form.elements.receipt_date;
  date.min = receipt ? (receipt.receipt_year === 2019 ? '2019-05-01' : receipt.receipt_year + '-01-01') : '2019-05-01';
  date.max = receipt ? receipt.receipt_year + '-12-31' : '2117-12-31';
  if (!receipt) {
    date.value = today;
    form.elements.company.value = 'エイト';
    form.elements.handler.value = session.workerName;
  }
  fillSupplierPicker(receipt ? supplierKey(receipt.supplier_kind, receipt.supplier_code) : '');
  $('receipt-dialog').showModal();
}

function openSupplier(supplier) {
  editingSupplier = supplier;
  const form = $('supplier-form');
  form.reset();
  form.querySelector('.form-status').textContent = '';
  $('supplier-title').textContent = supplier ? '仕入先を編集' : '仕入先を登録';
  form.elements.kind.disabled = form.elements.code.disabled = Boolean(supplier);
  for (const field of ['kind', 'code', 'name', 'contact', 'active']) {
    if (supplier) form.elements[field].value = String(supplier[field]);
  }
  form.elements.code.max = form.elements.kind.value === '業者' ? 99 : 999;
  $('supplier-dialog').showModal();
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
  const data = Object.fromEntries(new FormData($('receipt-form')));
  const [kind, code] = data.supplier.split(':');
  delete data.supplier;
  for (const key of ['quantity', 'price_low', 'price_high', 'brix', 'purchase_value']) {
    data[key] = data[key] === '' ? null : Number(data[key]);
  }
  if (data.price_high != null && (data.price_low == null || data.price_high < data.price_low)) {
    throw new Error('価格（上）は価格（下）以上で入力してください。');
  }
  const result = await auth.rpc('garlic_purchase_save_receipt', {
    p_receipt: {...data, id: receiptId, supplier_kind: kind, supplier_code: Number(code)},
    p_version: editingReceipt?.updated_at ?? null
  });
  return [result.receipt_year, '仕入明細 №' + result.entry_no + 'を保存しました。'];
});

saveForm($('supplier-form'), async () => {
  const form = $('supplier-form').elements;
  await auth.rpc('garlic_purchase_save_supplier', {
    p_kind: form.kind.value, p_code: Number(form.code.value), p_name: form.name.value,
    p_contact: form.contact.value, p_active: form.active.value === 'true', p_create: !editingSupplier
  });
  return [activeYear, '仕入先を保存しました。'];
});

function labelCard(item) {
  const r = item.receipt;
  const value = content => {
    const text = String(content ?? '');
    return '<span class="card-value' + (text.length > 17 ? ' compact' : '') + '">' + escapeHtml(text) + '</span>';
  };
  const line = (title, content, extra = '') =>
    '<div class="card-line"><span class="card-field">' + title + '</span>' + value(content) + extra + '</div>';
  const markings = '<span class="markings">' + ['白', '黒', 'むき'].map(mark =>
    '<span' + (item.mark === mark ? ' class="marked"' : '') + '>' + mark + '</span>').join('') + '</span>';
  return '<article class="card-label"><div class="card-head">' + value(r.company) + value(managementNo(r)) + '</div>' +
    line('仕入先', supplierCode(r.supplier_kind, r.supplier_code) + '　' + r.supplier_name) +
    line('仕入日', dateLabel(r.receipt_date)) + line('規格', r.grade) +
    line('糖度', r.brix == null ? '' : number(r.brix), markings) +
    line('仕入価格', r.price_low == null ? '' : priceLabel(r)) + line('担当', r.handler) + '</article>';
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
  $('label-queue').innerHTML = [...queue.values()].map(({receipt: r, count, mark}) =>
    '<div class="queue-item" data-id="' + escapeHtml(r.id) + '"><strong>' + yearLabel(r.receipt_year) +
    ' №' + r.entry_no + '　' + escapeHtml(r.supplier_name) + '　' + escapeHtml(r.grade) +
    '</strong><label>枚数<input type="number" min="1" max="1200" step="1" value="' + count +
    '" data-count required></label><label>○を付ける<select data-mark>' + ['', '白', '黒', 'むき'].map(option =>
      '<option value="' + option + '"' + (mark === option ? ' selected' : '') + '>' +
      (option || 'なし') + '</option>').join('') +
    '</select></label><button type="button" data-remove>外す</button></div>').join('');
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
  if (event.target.matches('[data-mark]')) item.mark = event.target.value;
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
  button.addEventListener('click', () => showView(button.dataset.view));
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
$('supplier-kind').addEventListener('change', renderSuppliers);
$('pick-search').addEventListener('input', () => fillSupplierPicker($('receipt-form').elements.supplier.value));
$('supplier-form').elements.kind.addEventListener('change', event => {
  $('supplier-form').elements.code.max = event.target.value === '業者' ? 99 : 999;
});
$('receipt-create').addEventListener('click', () => openReceipt());
$('supplier-create').addEventListener('click', () => openSupplier());
$('receipt-rows').addEventListener('click', event => {
  const {editId, printId} = event.target.dataset;
  if (editId && canEdit) openReceipt(state.receipts.find(r => r.id === editId));
  if (printId) {
    const receipt = state.receipts.find(r => r.id === printId);
    if (!queue.has(printId)) queue.set(printId, {receipt, count: 1, mark: ''});
    renderQueue();
    showView('labels');
  }
});
$('supplier-rows').addEventListener('click', event => {
  const key = event.target.dataset.supplier;
  if (key && canEdit) openSupplier(state.suppliers.find(s => supplierKey(s.kind, s.code) === key));
});

async function start() {
  session = await auth.session();
  if (!session) return setStatus('業務メニューからログインしてください。');
  if (!auth.allows(session, appId)) return setStatus('にんにく仕入管理の利用権限を管理者に確認してください。');
  canEdit = auth.allows(session, appId, 'operator');
  $('session-user').textContent = session.workerName;
  $('receipt-create').hidden = $('supplier-create').hidden = !canEdit;
  await load(currentYear);
  $('workspace').hidden = false;
  setStatus('');
}
start().catch(error => setStatus(error.message));
