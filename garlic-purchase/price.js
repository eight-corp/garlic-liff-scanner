'use strict';

const auth = window.BusinessAuth;
auth.init(window.BusinessConfig.url, window.BusinessConfig.key);
const receiptId = decodeReceiptId(location.hash.slice(1));
const status = document.getElementById('status');
const login = document.getElementById('price-login');
const result = document.getElementById('price-result');
const amount = document.getElementById('price-amount');
const user = document.getElementById('price-user');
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
  amount.textContent = '';
  user.textContent = '';
}

async function loadPrice() {
  clearPrice();
  const current = request;
  login.hidden = true;
  if (!receiptId) {
    status.textContent = 'カードのQRコードを読み取り直してください。';
    return;
  }
  status.textContent = 'ログインを確認しています。';
  const session = await auth.session();
  if (current !== request) return;
  if (!session) {
    status.textContent = '業務メニューへのログインが必要です。';
    login.href = './menu.html?purchasePrice=' + receiptId;
    login.hidden = false;
    return;
  }
  if (!auth.allows(session, 'garlic_purchase')) {
    status.textContent = 'にんにく仕入管理の閲覧権限を管理者に確認してください。';
    return;
  }
  try {
    const receipt = await auth.rpc('garlic_purchase_card_price', {p_id: receiptId});
    if (current !== request) return;
    if (!receipt) {
      status.textContent = 'このカードの仕入明細が見つかりません。';
      return;
    }
    const prices = [receipt.price_low, receipt.price_high].filter(value => value != null);
    document.getElementById('price-supplier').textContent = receipt.supplier_name;
    document.getElementById('price-receipt').textContent =
      '仕入先番号 ' + receipt.management_no + '　' + receipt.receipt_date.replaceAll('-', '/');
    amount.textContent = prices.map(value =>
      '￥' + Number(value).toLocaleString('ja-JP', {maximumFractionDigits: 8})).join(' ～ ') || '仕入価格は未登録です。';
    user.textContent = session.workerName;
    status.textContent = '';
    result.hidden = false;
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
