'use strict';

const cleanReportText = value => String(value ?? '').trim();
const escapeReportHtml = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function printStockReport(printWindow, matrix, coolerFilter) {
  const headerCells = matrix.coolers.map(cooler => `<th>${escapeReportHtml(cooler.coolerName)}</th>`).join('');
  const bodyRows = matrix.rows.map((row, index) => `<tr>
    <td class="number">${index + 1}</td>
    <th>${escapeReportHtml(row.standardName)}</th>
    ${matrix.coolers.map(cooler => `<td>${kg.format(row.weights[cooler.coolerId] || 0)}</td>`).join('')}
    <td class="total">${kg.format(row.total)}</td>
  </tr>`).join('');
  const footerCells = matrix.coolers.map(cooler => `<td>${kg.format(matrix.coolerTotals[cooler.coolerId] || 0)}</td>`).join('');
  const createdAt = new Date().toLocaleString('ja-JP');
  const searchConditions = [['冷蔵庫', coolerFilter], ['状態', '保管中']].map(([label, value]) => `<div class="condition"><span>${escapeReportHtml(label)}</span><strong>${escapeReportHtml(value)}</strong></div>`).join('');
  printWindow.document.open();
  printWindow.document.write(`<!doctype html><html lang="ja"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>冷蔵庫別 規格重量一覧</title>
    <style>
      @page { size: A4 portrait; margin: 12mm 18mm 12mm 22mm; }
      * { box-sizing: border-box; }
      body { margin: 0; color: #000; background: #fff; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
      .toolbar { display: flex; gap: 8px; margin: 0 0 12px; }
      button { min-height: 40px; padding: 8px 14px; border: 1px solid #444; background: #fff; color: #000; font-weight: 700; }
      h1 { margin: 0; font-size: 20px; text-align: center; }
      .meta { display: flex; justify-content: space-between; margin: 6px 0 9px; font-size: 10px; }
      .conditions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 3px 12px; margin: 0 0 9px; padding: 6px 8px; border: 1px solid #000; font-size: 10px; }
      .condition { display: grid; grid-template-columns: 68px minmax(0, 1fr); gap: 5px; min-width: 0; }
      .condition span { font-weight: 700; }
      .condition strong { overflow-wrap: anywhere; }
      table { width: 100%; border: 3px solid #000; border-collapse: collapse; table-layout: fixed; font-size: 10.5px; }
      th, td { border: 1px solid #000; padding: 4.5px 3.5px; }
      thead th, tfoot th, tfoot td, td.total { font-weight: 800; }
      thead tr { border-bottom: 2px solid #000; }
      tfoot tr { border-top: 2px solid #000; }
      th { text-align: center; overflow-wrap: anywhere; }
      tbody th { width: 22%; text-align: left; }
      td { text-align: right; }
      .number { width: 7%; border-right: 2px solid #000; text-align: center; }
      thead th:last-child, tbody td:last-child, tfoot td:last-child { border-left: 2px solid #000; }
      @media print { .toolbar { display: none; } }
    </style></head><body>
    <div class="toolbar"><button type="button" onclick="window.print()">印刷・PDF保存</button><button type="button" onclick="window.close()">閉じる</button></div>
    <h1>冷蔵庫別 規格重量一覧</h1>
    <div class="meta"><span>単位：kg</span><span>作成日時：${escapeReportHtml(createdAt)}</span></div>
    <div class="conditions">${searchConditions}</div>
    <table><thead><tr><th class="number">No.</th><th>規格名</th>${headerCells}<th>合計</th></tr></thead>
    <tbody>${bodyRows}</tbody>
    <tfoot><tr><td class="number"></td><th>合計</th>${footerCells}<td>${kg.format(matrix.grandTotal)}</td></tr></tfoot></table>
    </body></html>`);
  printWindow.document.close();
  setTimeout(() => {
    printWindow.focus();
    printWindow.print();
  }, 250);
}

function buildStockWeightMatrix(rows, standards, coolers) {
  const standardsById = new Map(standards.map(standard => [cleanReportText(standard.standardId), standard]));
  const standardsByName = new Map();
  standards.forEach(standard => {
    const name = cleanReportText(standard.standardName || standard.standardId);
    if (name && !standardsByName.has(name)) standardsByName.set(name, standard);
  });
  const coolersById = new Map(coolers.map((cooler, index) => [cooler.coolerId, { ...cooler, sourceOrder: index }]));
  const usedCoolerIds = new Set();
  const groups = new Map();
  rows.forEach(row => {
    const coolerId = cleanReportText(row.location && row.location.coolerId);
    if (!coolerId) return;
    usedCoolerIds.add(coolerId);
    const rawStandard = cleanReportText(row.standard);
    const standard = standardsById.get(rawStandard) || standardsByName.get(rawStandard) || null;
    const standardName = cleanReportText(standard && (standard.standardName || standard.standardId)) || rawStandard || '(規格なし)';
    const displayOrder = standard ? Number(standard.displayOrder || 0) : Number.MAX_SAFE_INTEGER;
    if (!groups.has(standardName)) {
      groups.set(standardName, { standardName, displayOrder, weights: Object.create(null), total: 0 });
    }
    const group = groups.get(standardName);
    group.displayOrder = Math.min(group.displayOrder, displayOrder);
    const weight = Number(row.detailNo ? row.weight : (row.pallet && row.pallet.weight)) || 0;
    group.weights[coolerId] = (group.weights[coolerId] || 0) + weight;
    group.total += weight;
  });
  const matrixCoolers = Array.from(usedCoolerIds).map(coolerId => {
    return coolersById.get(coolerId) || { coolerId, coolerName: coolerId, sourceOrder: Number.MAX_SAFE_INTEGER };
  }).sort((a, b) => a.sourceOrder - b.sourceOrder || a.coolerName.localeCompare(b.coolerName, 'ja'));
  const matrixRows = Array.from(groups.values()).sort((a, b) => {
    return a.displayOrder - b.displayOrder || a.standardName.localeCompare(b.standardName, 'ja');
  });
  const coolerTotals = Object.create(null);
  matrixCoolers.forEach(cooler => {
    coolerTotals[cooler.coolerId] = matrixRows.reduce((total, row) => total + Number(row.weights[cooler.coolerId] || 0), 0);
  });
  return {
    coolers: matrixCoolers,
    rows: matrixRows,
    coolerTotals,
    grandTotal: matrixRows.reduce((total, row) => total + row.total, 0)
  };
}
