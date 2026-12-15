'use strict';

const auth = window.BusinessAuth;
auth.init(window.BusinessConfig.url, window.BusinessConfig.key);
const reference = location.hash.slice(1);
const receiptId = decodeReceiptId(reference);
const byNumber = /^(\d{2})([1-9]\d{0,9})$/.exec(reference);
const harvestYear = byNumber ? 2019 + Number(byNumber[1]) : null;
const entryNo = byNumber ? Number(byNumber[2]) : null;
const validNumber = harvestYear != null && harvestYear <= 2117 && entryNo <= 2147483647;
const status = document.getElementById('status');
const login = document.getElementById('price-login');
const result = document.getElementById('price-result');
const user = document.getElementById('price-user');
const number = new Intl.NumberFormat('ja-JP', {maximumFractionDigits: 8});
let request = 0;

function decodeReceiptId(reference) {
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(reference)) return reference;
  if (!/^[A-Za-z0-9_-]{21}[AQgw]$/.test(reference)) return '';
  const bytes = atob(reference.replaceAll('-', '+').replaceAll('_', '/') + '==');
  const hex = Array.from(bytes, byte => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function clearPrice() {
  request++;
  result.hidden = true;
  for (const value of result.querySelectorAll('dd[id]')) value.textContent = '';
  user.textContent = '';
}

function showCardDetails(receipt) {
  const isVendor = receipt.supplier_kind === '業者';
  const returned = receipt.return_containers?.trim();
  const prices = [receipt.price_low, receipt.price_high].filter(value => value != null);
  const [year, month, day] = receipt.receipt_date.split('-').map(Number);
  const eraYear = year === 2019 ? '元' : year - 2018;
  const details = {
    'management-no': receipt.management_no,
    supplier: receipt.supplier_name,
    'supplier-code': receipt.supplier_code == null ? '' : String(receipt.supplier_code).padStart(isVendor ? 2 : 3, '0'),
    'receipt-date': '令和' + eraYear + '年' + month + '月' + day + '日',
    grade: receipt.grade,
    brix: receipt.brix == null ? '' : number.format(receipt.brix),
    marks: ['白', '黒', 'むき'].filter(mark => receipt.marks?.includes(mark)).join('・'),
    amount: prices.map(value => '￥' + number.format(value)).join(' ～ ') || '未登録',
    return: returned,
    handler: receipt.handler
  };
  for (const [field, value] of Object.entries(details)) {
    document.getElementById('price-' + field).textContent = value || '—';
  }
  document.getElementById('price-supplier-code-label').textContent = isVendor ? '業者番号' : '生産者番号';
  document.getElementById('price-return-row').hidden = !returned;
  result.hidden = false;
}

async function loadPrice() {
  clearPrice();
  const current = request;
  login.hidden = true;
  if (!receiptId && !validNumber) {
    status.textContent = 'ラベルのQRコードを読み取り直してください。';
    return;
  }
  status.textContent = 'ログインを確認しています。';
  const session = await auth.session();
  if (current !== request) return;
  if (!session) {
    status.textContent = '業務メニューへのログインが必要です。';
    login.href = './menu.html?purchasePrice=' + (receiptId || reference);
    login.hidden = false;
    return;
  }
  if (!auth.allows(session, 'garlic_purchase')) {
    status.textContent = 'にんにく仕入管理の閲覧権限を管理者に確認してください。';
    return;
  }
  try {
    const receipt = receiptId
      ? await auth.rpc('garlic_purchase_card_price', {p_id: receiptId})
      : await auth.rpc('garlic_purchase_card_price_by_number', {p_year: harvestYear, p_no: entryNo});
    if (current !== request) return;
    if (!receipt) {
      status.textContent = 'このラベルに対応する有効な仕入明細が見つかりません。';
      return;
    }
    showCardDetails(receipt);
    user.textContent = session.workerName;
    status.textContent = '';
  } catch (error) {
    if (current !== request) return;
    status.textContent = error.message;
  }
}

window.addEventListener('pageshow', loadPrice);
window.addEventListener('pagehide', clearPrice);
window.addEventListener('hashchange', () => location.reload());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearPrice();
  else loadPrice();
});
