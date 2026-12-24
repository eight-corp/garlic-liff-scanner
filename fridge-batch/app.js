'use strict';

const appId = 'garlic_fridge';
const $ = id => document.getElementById(id);
const auth = window.BusinessAuth;
const kg = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 });
const inboundStatuses = ['未配置', '出庫済', '仮移動中'];
const actionNames = { inbound: '入庫', outbound: '出庫' };
const batchLimit = 100;
const queues = { inbound: new Set(), outbound: new Set() };
const stockSelection = new Set();
let mode = 'inventory';
let busy = false;
let ready = false;
let session;
let canWrite;
let pallets = new Map();
let coolers = new Map();
let scanRun = null;
let decoder;
let stockDetailRequest;

function palletNumber(value) {
  const text = String(value || '').trim();
  if (/^\d{4}-\d{4,}$/.test(text)) return text;
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    const nested = new URLSearchParams(url.searchParams.get('liff.state') || '');
    for (const params of [url.searchParams, nested]) {
      for (const key of ['pallet', 'palletNo', 'p', 'qr']) {
        const number = params.get(key);
        if (/^\d{4}-\d{4,}$/.test(number || '')) return number;
      }
    }
  } catch { /* An incomplete number is not a URL. */ }
  return '';
}

function notice(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

function options(select, entries) {
  const previous = select.value;
  select.replaceChildren(...entries.map(([id, name]) => new Option(name, id)));
  if (entries.some(([id]) => id === previous)) select.value = previous;
}

async function fetchInventory() {
  const data = await auth.rpc('fridge_batch_inventory');
  pallets = new Map(data.pallets.map(pallet => [pallet.number, pallet]));
  for (const number of stockSelection) {
    if (pallets.get(number)?.status !== '保管中') stockSelection.delete(number);
  }
  coolers = new Map(data.coolers.map(cooler => [cooler.id, cooler]));
  const locations = [...coolers.values()];
  options($('cooler'), [['', '選択してください'], ...locations.filter(c => c.active).map(c => [c.id, c.name])]);
  options($('filter'), [['', 'すべての冷蔵庫'], ...locations.map(c => [c.id, c.name])]);
  ready = true;
}

function coolerName(id) { return coolers.get(id)?.name || id || '未設定'; }
function weight(pallet) { return Number(pallet?.weight || 0); }
function detailText(pallet) {
  return pallet.details.map(detail => `${detail.standard} ${kg.format(detail.weight)} kg`).join(' / ') || '明細なし';
}

function eligibility(pallet) {
  if (!pallet) return '未登録';
  const allowed = mode === 'inbound' ? inboundStatuses.includes(pallet.status) : pallet.status === '保管中';
  return allowed ? '' : `${pallet.status}のため${actionNames[mode]}できません`;
}

function tableRow(values) {
  const row = document.createElement('tr');
  for (const value of values) row.insertCell().textContent = value;
  return row;
}

function renderQueue() {
  const queue = queues[mode];
  if (!queue) return;
  let total = 0;
  let invalid = false;
  $('queue').replaceChildren(...[...queue].map(number => {
    const pallet = pallets.get(number);
    const problem = eligibility(pallet);
    invalid ||= Boolean(problem);
    total += weight(pallet);
    const status = problem || [pallet.status, pallet.cooler && coolerName(pallet.cooler)].filter(Boolean).join(' / ');
    const row = tableRow([number, status, pallet ? detailText(pallet) : '', `${kg.format(weight(pallet))} kg`]);
    row.classList.toggle('error', Boolean(problem));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '除外';
    remove.setAttribute('aria-label', `${number} を除外`);
    remove.disabled = busy;
    remove.onclick = () => { queue.delete(number); renderQueue(); };
    row.insertCell().append(remove);
    return row;
  }));
  $('queue-total').textContent = `${queue.size}枚 / ${kg.format(total)} kg`;
  $('commit').textContent = `${queue.size}枚を一括${actionNames[mode]}`;
  $('commit').disabled = busy || !ready || invalid || !queue.size || (mode === 'inbound' && !$('cooler').value);
  $('clear').disabled = busy || !queue.size;
  if ($('scanner').open) renderScanList(queue);
}

function renderScanList(queue) {
  $('scan-list-title').textContent = `追加済み ${queue.size}枚`;
  $('scan-list').hidden = !queue.size;
  $('scan-list').replaceChildren(...[...queue].reverse().map(number => {
    const item = document.createElement('li');
    item.textContent = number;
    return item;
  }));
  $('scan-list').scrollTop = 0;
}

function visibleStock() {
  const filter = $('filter').value;
  return [...pallets.values()].filter(p => p.status === '保管中' && (!filter || p.cooler === filter));
}

function renderStock() {
  const rows = visibleStock();
  $('stock-print').disabled = busy || !ready || !rows.length;
  const standards = new Map();
  let total = 0;
  for (const pallet of rows) {
    total += weight(pallet);
    for (const detail of pallet.details) standards.set(detail.standard, (standards.get(detail.standard) || 0) + Number(detail.weight));
  }
  $('stock-total').textContent = `合計（${rows.length}枚）`;
  $('stock-weight').textContent = kg.format(total);
  $('standard-totals').replaceChildren(...[...standards].sort(([a], [b]) => a.localeCompare(b, 'ja'))
    .map(([standard, amount]) => tableRow([standard, kg.format(amount)])));
  $('stock-pick-column').hidden = !canWrite;
  $('stock-actions').hidden = !canWrite;
  $('stock').replaceChildren(...rows.map(p => {
    const row = tableRow([p.number, coolerName(p.cooler), '明細なし', `${kg.format(weight(p))} kg`]);
    row.cells[0].classList.add('stock-number');
    const detailButton = document.createElement('button');
    detailButton.type = 'button';
    detailButton.className = 'stock-detail-button';
    detailButton.textContent = p.number;
    detailButton.setAttribute('aria-label', `${p.number} の詳細`);
    detailButton.setAttribute('aria-haspopup', 'dialog');
    detailButton.onclick = event => {
      if (canWrite && event.detail !== 0) return;
      event.stopPropagation();
      openStockDetail(p.number);
    };
    bindStockDetailGesture(row, p.number);
    row.cells[0].replaceChildren(detailButton);
    if (p.details.length) {
      const details = row.cells[2];
      details.classList.add('stock-details');
      details.replaceChildren(...p.details.map(detail => {
        const item = document.createElement('span');
        item.textContent = `${detail.standard} ${kg.format(detail.weight)} kg`;
        return item;
      }));
    }
    if (canWrite) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = stockSelection.has(p.number);
      checkbox.disabled = busy || !ready;
      checkbox.setAttribute('aria-label', `${p.number} を出庫・移動対象に選択`);
      row.classList.add('stock-selectable');
      row.classList.toggle('selected', checkbox.checked);
      row.insertCell(0).append(checkbox);
      checkbox.onchange = () => {
        if (checkbox.checked) stockSelection.add(p.number);
        else stockSelection.delete(p.number);
        row.classList.toggle('selected', checkbox.checked);
        renderStockActions();
      };
      row.onclick = event => {
        if (event.target !== checkbox && !checkbox.disabled) checkbox.click();
      };
    }
    return row;
  }));
  if (!rows.length) {
    const empty = tableRow(['保管中のパレットはありません。']);
    empty.cells[0].colSpan = canWrite ? 5 : 4;
    $('stock').append(empty);
  }
  renderStockActions();
}

function bindStockDetailGesture(row, number) {
  let timeout;
  let start;
  let longPress = false;
  const cancel = () => {
    clearTimeout(timeout);
    start = null;
  };
  row.addEventListener('pointerdown', event => {
    cancel();
    longPress = false;
    if (event.pointerType === 'mouse' || !event.isPrimary || event.target.closest('input')) return;
    start = { x: event.clientX, y: event.clientY };
    timeout = setTimeout(() => {
      longPress = true;
      openStockDetail(number);
    }, 550);
  });
  row.addEventListener('pointermove', event => {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancel();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) row.addEventListener(type, cancel);
  row.addEventListener('click', event => {
    if (longPress && event.detail !== 0) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  row.addEventListener('contextmenu', event => {
    if (event.target.closest('input')) return;
    event.preventDefault();
    cancel();
    if (!longPress) {
      longPress = event.pointerType !== 'mouse';
      openStockDetail(number);
    }
  });
}

async function fetchPalletRows(table, select, number, signal, order) {
  const { url, key } = window.BusinessConfig;
  const query = new URLSearchParams({ select, pallet_no: 'eq.' + number });
  if (order) query.set('order', order);
  const response = await auth.authorizedFetch(`${url}/rest/v1/${table}?${query}`, {
    headers: { apikey: key, Authorization: 'Bearer ' + key }, signal
  });
  if (!response.ok) throw new Error('パレットの詳細を取得できませんでした。');
  return response.json();
}

async function openStockDetail(number) {
  const dialog = $('stock-detail');
  stockDetailRequest?.abort();
  const request = new AbortController();
  stockDetailRequest = request;
  $('stock-detail-title').textContent = number;
  $('stock-detail-content').hidden = true;
  notice('stock-detail-status', '明細を読み込み中です。');
  if (!dialog.open) dialog.showModal();
  try {
    const [palletRows, details] = await Promise.all([
      fetchPalletRows('pallets', 'registered_at,status,weight,memo,current_cooler_id,locations(cooler_id)', number, request.signal),
      fetchPalletRows('pallet_details', 'standard,weight,memo', number, request.signal, 'detail_no')
    ]);
    if (request.signal.aborted || !dialog.open) return;
    const pallet = palletRows[0];
    if (!pallet) throw new Error('パレットが見つかりません。在庫を更新してください。');
    const date = pallet.registered_at ? new Date(pallet.registered_at) : null;
    const fields = [
      ['登録日時', date ? date.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) : '―'],
      ['状態', pallet.status],
      ['冷蔵庫', coolerName(pallet.current_cooler_id || pallet.locations?.cooler_id)],
      ['合計重量', `${kg.format(weight(pallet))} kg`],
      ['備考', pallet.memo || '―']
    ];
    $('stock-detail-fields').replaceChildren(...fields.flatMap(([label, value]) => {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      return [term, description];
    }));
    $('stock-detail-rows').replaceChildren(...details.map(detail => tableRow([
      detail.standard || '―', kg.format(weight(detail)), detail.memo || '―'
    ])));
    $('stock-detail-content').hidden = false;
    notice('stock-detail-status', details.length ? '' : '登録された明細はありません。');
  } catch (error) {
    if (!request.signal.aborted && dialog.open) notice('stock-detail-status', error.message, true);
  }
}

const stockDetailDialog = $('stock-detail');
let stockDetailBackdropPress = false;
function isStockDetailBackdrop(event) {
  if (event.target !== stockDetailDialog) return false;
  const bounds = stockDetailDialog.getBoundingClientRect();
  return event.clientX < bounds.left || event.clientX > bounds.right
    || event.clientY < bounds.top || event.clientY > bounds.bottom;
}

stockDetailDialog.addEventListener('pointerdown', event => {
  stockDetailBackdropPress = event.button === 0 && isStockDetailBackdrop(event);
});
stockDetailDialog.addEventListener('click', event => {
  if (stockDetailBackdropPress && isStockDetailBackdrop(event)) stockDetailDialog.close();
  stockDetailBackdropPress = false;
});
stockDetailDialog.addEventListener('close', () => {
  stockDetailBackdropPress = false;
  if (!stockDetailDialog.open) stockDetailRequest?.abort();
});

function renderStockActions() {
  const outboundCount = new Set([...queues.outbound, ...stockSelection]).size;
  const tooMany = outboundCount > batchLimit;
  $('stock-selected').textContent = `${stockSelection.size}枚を選択${tooMany ? `（一括上限${batchLimit}枚）` : ''}`;
  $('stock-outbound').disabled = busy || !ready || !stockSelection.size || tooMany;
  $('stock-transfer').disabled = busy || !ready || !stockSelection.size || stockSelection.size > batchLimit;
}

function render() {
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.hidden = !canWrite && !['inventory', 'register-print'].includes(button.dataset.mode);
    button.disabled = busy;
    button.setAttribute('aria-pressed', button.dataset.mode === mode);
  }
  $('operations').hidden = !queues[mode];
  $('inventory').hidden = mode !== 'inventory';
  $('pallet-tools').hidden = !isPalletTool(mode);
  document.body.classList.toggle('pallet-tools-open', isPalletTool(mode));
  $('workspace').closest('main').classList.toggle('wide-print', isPalletTool(mode));
  $('destination').hidden = mode !== 'inbound';
  for (const id of ['camera', 'number', 'cooler', 'reload']) $(id).disabled = busy;
  $('known-pallets').replaceChildren(...[...pallets.values()].filter(p => queues[mode] && !eligibility(p)).map(p => new Option(p.number)));
  if (mode === 'inventory') renderStock();
  else renderQueue();
}

function isPalletTool(tab) { return tab === 'register-print'; }

function showPalletTool(refresh) {
  if (!isPalletTool(mode)) return;
  const frame = $('pallet-tools');
  if (!frame.hasAttribute('src')) {
    frame.src = '../?batchTab=' + mode + '&v=batch-pallet-preview-fit';
    return;
  }
  frame.contentWindow.postMessage({ type: 'garlic-batch-tab', tab: mode, refresh }, location.origin);
}

$('pallet-tools').addEventListener('load', () => {
  if ($('pallet-tools').hasAttribute('src')) showPalletTool(false);
});

function addPallet(value, messageId) {
  const number = palletNumber(value);
  const queue = queues[mode];
  const problem = number ? eligibility(pallets.get(number)) : 'パレット番号を読み取れません。';
  if (problem) {
    notice(messageId, number ? `${number} / ${problem}` : problem, true);
    return false;
  }
  if (queue.has(number)) {
    notice(messageId, `${number} は追加済みです（${queue.size}枚）。`);
    return true;
  }
  if (queue.size >= batchLimit) {
    notice(messageId, `一括処理は${batchLimit}枚までです。`, true);
    return false;
  }
  queue.add(number);
  renderQueue();
  notice(messageId, `${number} を追加しました（${queue.size}枚）。`);
  if (messageId === 'scan-status') navigator.vibrate?.(40);
  return true;
}

function loadDecoder() {
  if (!decoder) decoder = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
    script.onload = () => window.jsQR ? resolve(window.jsQR) : reject(new Error('QR読み取りを開始できません。'));
    script.onerror = () => { script.remove(); reject(new Error('QR読み取り機能を読み込めません。')); };
    document.head.append(script);
  }).catch(error => { decoder = null; throw error; });
  return decoder;
}

function stopCamera() {
  const previous = scanRun;
  scanRun = null;
  if (previous) {
    cancelAnimationFrame(previous.frame);
    previous.stream?.getTracks().forEach(track => track.stop());
  }
  $('video').srcObject = null;
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    notice('feedback', 'カメラを利用できません。パレット番号を入力してください。', true);
    return;
  }
  const run = {};
  scanRun = run;
  $('scanner').showModal();
  renderScanList(queues[mode]);
  notice('scan-status', 'カメラを起動中です。');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    if (scanRun !== run) { stream.getTracks().forEach(track => track.stop()); return; }
    run.stream = stream;
    const decode = await loadDecoder();
    if (scanRun !== run) return;
    const video = $('video');
    video.srcObject = stream;
    await video.play();
    if (scanRun !== run) return;
    notice('scan-status', 'パレットのQRコードを映してください。');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    let lastTime = 0;
    let lastCode = '';
    function scan(time) {
      if (scanRun !== run) return;
      if (video.readyState >= 2 && time - lastTime >= 150) {
        lastTime = time;
        canvas.width = Math.min(video.videoWidth, 960);
        canvas.height = Math.round(video.videoHeight * canvas.width / video.videoWidth);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = decode(frame.data, frame.width, frame.height, { inversionAttempts: 'attemptBoth' })?.data || '';
        if (code && code !== lastCode) addPallet(code, 'scan-status');
        lastCode = code;
      }
      run.frame = requestAnimationFrame(scan);
    }
    run.frame = requestAnimationFrame(scan);
  } catch (error) {
    if (scanRun !== run) return;
    stopCamera();
    notice('scan-status', error.name === 'NotAllowedError' ? 'カメラが許可されていません。完了を押して番号を入力できます。' : 'カメラまたはQR読み取りを開始できません。完了を押して番号を入力できます。', true);
  }
}

async function record() {
  if (busy || $('commit').disabled) return;
  const action = mode;
  const queue = queues[action];
  const numbers = [...queue];
  const destination = action === 'inbound' ? $('cooler').value : null;
  busy = true;
  render();
  notice('feedback', `一括${actionNames[action]}を処理中です。`);
  let saved = false;
  try {
    await auth.rpc('fridge_batch_record', { p_worker_id: session.workerId, p_action: action, p_pallet_nos: numbers, p_cooler_id: destination });
    saved = true;
    queue.clear();
    notice('feedback', `${numbers.length}枚を${actionNames[action]}しました。`);
  } catch (error) {
    notice('feedback', `処理結果を確認してください。${error.message}`, true);
  }
  try {
    await fetchInventory();
  } catch {
    ready = false;
    $('retry').hidden = false;
    notice('feedback', `${saved ? '登録済みです。' : '処理結果の確認が必要です。'}在庫を再読み込みしてください。`, true);
  } finally {
    busy = false;
    render();
  }
}

async function refresh(messageId) {
  if (busy) return;
  busy = true;
  render();
  notice(messageId, '在庫を読み込み中です。');
  try { await fetchInventory(); notice(messageId, '在庫を更新しました。'); $('retry').hidden = true; }
  catch (error) { notice(messageId, error.message, true); }
  finally { busy = false; render(); }
}

for (const button of document.querySelectorAll('[data-mode]')) button.onclick = () => {
  if (busy) return;
  const previous = mode;
  mode = button.dataset.mode;
  if (mode === previous) return;
  notice('feedback', '');
  render();
  if (isPalletTool(mode)) showPalletTool(!isPalletTool(previous));
  else if (isPalletTool(previous)) refresh(mode === 'inventory' ? 'inventory-feedback' : 'feedback');
};
$('manual').onsubmit = event => {
  event.preventDefault();
  if (!busy && addPallet($('number').value, 'feedback')) $('number').value = '';
};
$('clear').onclick = () => { queues[mode].clear(); notice('feedback', ''); renderQueue(); };
$('cooler').onchange = renderQueue;
$('filter').onchange = renderStock;
$('reload').onclick = () => refresh('inventory-feedback');
$('stock-print').onclick = async () => {
  const rows = visibleStock();
  const filter = $('filter').value;
  const reportCoolers = [...coolers.values()].map(c => ({ coolerId: c.id, coolerName: c.name }));
  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    notice('inventory-feedback', '印刷ページを開けませんでした。ポップアップを許可してください。', true);
    return;
  }
  printWindow.document.body.textContent = '印刷用の一覧を作成中です。';
  try {
    const { url, key } = window.BusinessConfig;
    const response = await auth.authorizedFetch(url + '/rest/v1/standards?select=standard_id,standard_name,display_order&order=display_order,standard_id', {
      headers: { apikey: key, Authorization: 'Bearer ' + key }
    });
    if (!response.ok) throw new Error('規格マスタを取得できませんでした。');
    const standards = (await response.json()).map(s => ({
      standardId: s.standard_id, standardName: s.standard_name, displayOrder: s.display_order
    }));
    const details = rows.flatMap(pallet => {
      const location = { coolerId: pallet.cooler };
      return pallet.details.length
        ? pallet.details.map(detail => ({ ...detail, detailNo: 1, location }))
        : [{ pallet, location }];
    });
    const matrix = buildStockWeightMatrix(details, standards, reportCoolers);
    if (!matrix.rows.length) throw new Error('PDFに集計できる保管中の明細がありません。');
    if (!printWindow.closed) printStockReport(printWindow, matrix, filter ? coolerName(filter) : 'すべて');
  } catch (error) {
    printWindow.close();
    notice('inventory-feedback', error.message, true);
  }
};
$('stock-outbound').onclick = () => {
  if (!canWrite || $('stock-outbound').disabled) return;
  for (const number of stockSelection) queues.outbound.add(number);
  stockSelection.clear();
  mode = 'outbound';
  notice('feedback', '在庫から選択したパレットを出庫一覧に追加しました。');
  render();
  document.querySelector('[data-mode="outbound"]').focus();
};
$('camera').onclick = openCamera;
$('stock-transfer').onclick = () => {
  if (!canWrite || $('stock-transfer').disabled) return;
  const selected = [...stockSelection].map(number => pallets.get(number));
  const sources = new Set(selected.map(pallet => pallet.cooler));
  const destinations = [...coolers.values()].filter(cooler => cooler.active && !sources.has(cooler.id));
  if (selected.some(pallet => !pallet?.cooler) || !destinations.length) {
    notice('inventory-feedback', '移動元と異なる有効な冷蔵庫がありません。選択内容を確認してください。', true);
    return;
  }
  $('transfer-summary').textContent = `${selected.length}枚 / ${kg.format(selected.reduce((total, pallet) => total + weight(pallet), 0))} kg`;
  $('transfer-pallets').replaceChildren(...selected.map(pallet => {
    const item = document.createElement('li');
    item.textContent = `${pallet.number} / ${coolerName(pallet.cooler)}`;
    return item;
  }));
  options($('transfer-destination'), [['', '選択してください'], ...destinations.map(cooler => [cooler.id, cooler.name])]);
  $('transfer-destination').value = '';
  $('transfer-dialog').showModal();
};
$('transfer-cancel').onclick = () => $('transfer-dialog').close();
$('transfer-form').onsubmit = async event => {
  event.preventDefault();
  if (busy || !canWrite || !$('transfer-dialog').open || !$('transfer-destination').value) return;
  const numbers = [...stockSelection];
  const destination = $('transfer-destination').value;
  $('transfer-dialog').close();
  busy = true;
  render();
  notice('inventory-feedback', '移動を処理中です。');
  let saved = false;
  let failure;
  try {
    await auth.rpc('fridge_batch_record', {
      p_worker_id: session.workerId, p_action: 'transfer', p_pallet_nos: numbers, p_cooler_id: destination
    });
    saved = true;
    for (const number of numbers) {
      stockSelection.delete(number);
      queues.outbound.delete(number);
    }
  } catch (error) {
    failure = error;
  }
  try {
    await fetchInventory();
    if (saved && $('filter').value) $('filter').value = destination;
    notice('inventory-feedback', saved
      ? `${numbers.length}枚を${coolerName(destination)}へ移動しました。`
      : `移動結果を確認してください。${failure.message}`, !saved);
  } catch {
    ready = false;
    $('retry').hidden = false;
    notice('inventory-feedback', saved ? '移動は登録済みです。在庫を再読み込みしてください。' : '移動結果を確認するため、在庫を再読み込みしてください。', true);
  } finally {
    busy = false;
    render();
  }
};
$('close-camera').onclick = () => $('scanner').close();
$('scanner').addEventListener('close', stopCamera);
document.addEventListener('visibilitychange', () => { if (document.hidden && $('scanner').open) $('scanner').close(); });
window.addEventListener('pagehide', stopCamera);
$('commit').onclick = () => {
  $('confirm-text').textContent = `${mode === 'inbound' ? `${coolerName($('cooler').value)}へ ` : ''}${$('queue-total').textContent} を${actionNames[mode]}します。`;
  $('confirm').returnValue = '';
  $('confirm').showModal();
};
$('confirm').addEventListener('close', () => { if ($('confirm').returnValue === 'commit') record(); });
$('retry').onclick = () => $('workspace').hidden ? location.reload() : refresh(mode === 'inventory' ? 'inventory-feedback' : 'feedback');

async function init() {
  auth.init(window.BusinessConfig.url, window.BusinessConfig.key);
  try {
    session = await auth.session();
    if (!auth.allows(session, appId)) {
      notice('startup', session ? '冷蔵庫管理の閲覧権限がありません。' : '冷蔵庫管理を利用するにはログインしてください。');
      $('login').hidden = false;
      $('retry').hidden = false;
      return;
    }
    $('businessLogout').hidden = false;
    canWrite = auth.allows(session, appId, 'operator');
    $('worker').textContent = session.workerName || session.workerId;
    await fetchInventory();
    mode = canWrite ? 'inbound' : 'inventory';
    $('workspace').hidden = false;
    $('startup').hidden = true;
    const initial = palletNumber(location.href);
    if (initial && canWrite) {
      if (pallets.get(initial)?.status === '保管中') mode = 'outbound';
      addPallet(initial, 'feedback');
    }
    render();
  } catch (error) {
    notice('startup', `在庫を読み込めませんでした。${error.message}`, true);
    $('retry').hidden = false;
  }
}

init();
