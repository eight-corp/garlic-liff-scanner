'use strict';
const INVENTORY_TYPES = ['スチール', 'パレット', 'コンテナ'];
const INVENTORY_TYPE_ALIASES = {};

const elements = {
  form: document.getElementById('entryForm'),
  date: document.getElementById('date'),
  equipment: document.getElementById('equipmentName'),
  type: document.getElementById('inventoryType'),
  inbound: document.getElementById('inbound'),
  outbound: document.getElementById('outbound'),
  editingRow: document.getElementById('editingRowNumber'),
  submit: document.getElementById('submitButton'),
  cancelEdit: document.getElementById('cancelEditButton'),
  reload: document.getElementById('reloadButton'),
  message: document.getElementById('message'),
  summary: document.getElementById('summaryList'),
  history: document.getElementById('historyList'),
  operationStartsForm: document.getElementById('operationStartsForm'),
  operationStartsList: document.getElementById('operationStartsList'),
  saveOperationStarts: document.getElementById('saveOperationStartsButton'),
  operationStartsMessage: document.getElementById('operationStartsMessage'),
  temperatureForm: document.getElementById('temperatureForm'),
  temperatureEditingRow: document.getElementById('temperatureEditingRowNumber'),
  temperatureDate: document.getElementById('temperatureDate'),
  temperatureEquipment: document.getElementById('temperatureEquipment'),
  morningTemp: document.getElementById('morningTemp'),
  noonTemp: document.getElementById('noonTemp'),
  eveningTemp: document.getElementById('eveningTemp'),
  morningHumidity: document.getElementById('morningHumidity'),
  noonHumidity: document.getElementById('noonHumidity'),
  eveningHumidity: document.getElementById('eveningHumidity'),
  saveTemperature: document.getElementById('saveTemperatureButton'),
  cancelTemperatureEdit: document.getElementById('cancelTemperatureEditButton'),
  temperatureMessage: document.getElementById('temperatureMessage'),
  temperatureHistoryFilter: document.getElementById('temperatureHistoryFilter'),
  temperatureHistory: document.getElementById('temperatureHistoryList'),
  inventoryStartMonth: document.getElementById('inventoryStartMonth'),
  inventoryEndMonth: document.getElementById('inventoryEndMonth'),
  inventoryTable: document.getElementById('inventoryTableWrap'),
  inventoryMessage: document.getElementById('inventoryMessage'),
  settingsForm: document.getElementById('equipmentSettingsForm'),
  settingsList: document.getElementById('equipmentSettingsList'),
  addEquipment: document.getElementById('addEquipmentButton'),
  saveEquipment: document.getElementById('saveEquipmentButton'),
  settingsMessage: document.getElementById('settingsMessage'),
};
const appState = {
  today: '',
  dateInitialized: false,
  equipmentByKey: new Map(),
  temperatureEquipmentByKey: new Map(),
  temperatureHistoryRows: [],
  equipmentSettingKeys: [],
  confirmedEquipmentDeletes: new Set(),
};

elements.form.addEventListener('submit', handleSubmit);
elements.equipment.addEventListener('change', () => syncTypeFromEquipment());
elements.cancelEdit.addEventListener('click', clearEditMode);
elements.reload.addEventListener('click', () => loadData());
document.getElementById('entryTabButton').addEventListener('click', () => showTab('entry'));
document.getElementById('operationTabButton').addEventListener('click', () => showTab('operation'));
document.getElementById('inventoryTabButton').addEventListener('click', () => showTab('inventory'));
document.getElementById('settingsTabButton').addEventListener('click', () => showTab('settings'));
elements.operationStartsForm.addEventListener('submit', handleOperationStartsSave);
elements.temperatureForm.addEventListener('submit', handleTemperatureSubmit);
elements.cancelTemperatureEdit.addEventListener('click', clearTemperatureEditMode);
elements.temperatureHistoryFilter.addEventListener('change', () => renderTemperatureHistory(appState.temperatureHistoryRows));
elements.inventoryStartMonth.addEventListener('change', handleInventoryPeriodChange);
elements.inventoryEndMonth.addEventListener('change', handleInventoryPeriodChange);
elements.settingsForm.addEventListener('submit', handleSettingsSave);
elements.addEquipment.addEventListener('click', () => {
  elements.settingsList.appendChild(createEquipmentRow({
    originalName: '',
    name: '',
    type: INVENTORY_TYPES[0],
    capacity: '',
    description: '',
    memo: '',
    rowIndex: Date.now(),
  }));
});
installDateInputGuard();
configureDateInput(getLocalTodayValue());
configureTemperatureDateInput(getLocalTodayValue());
openDryingApp().then(active => {
  if (!active) return;
  showTab('entry');
  loadData();
}).catch(error => {
  document.getElementById('loginStatus').firstChild.textContent = error.message + ' ';
});

function installDateInputGuard() {
  const input = elements.date;
  input.addEventListener('click', event => {
    if (typeof input.showPicker !== 'function') return;
    try {
      input.showPicker();
      event.preventDefault();
    } catch {
      // Preserve the browser's native behavior if it cannot open the picker programmatically.
    }
  });
  input.addEventListener('input', () => enforceDateLimit(input));
  input.addEventListener('change', () => enforceDateLimit(input));
  installDateInputGuardFor(elements.temperatureDate);
}

function installDateInputGuardFor(input) {
  ['paste', 'drop'].forEach(eventName => {
    input.addEventListener(eventName, event => event.preventDefault());
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Tab') {
      event.preventDefault();
    }
  });
  input.addEventListener('input', () => enforceDateLimit(input));
  input.addEventListener('change', () => enforceDateLimit(input));
}

function configureDateInput(today) {
  const safeToday = normalizeDateValue(today) || getLocalTodayValue();
  appState.today = safeToday;
  elements.date.max = safeToday;
  if (!elements.date.value || elements.date.value > safeToday) {
    elements.date.value = safeToday;
  }
}

function configureTemperatureDateInput(today) {
  const safeToday = normalizeDateValue(today) || appState.today || getLocalTodayValue();
  elements.temperatureDate.max = safeToday;
  if (!elements.temperatureDate.value || elements.temperatureDate.value > safeToday) {
    elements.temperatureDate.value = safeToday;
  }
}

function initializeDateOnce(today) {
  configureDateInput(today);
  if (!appState.dateInitialized && appState.today) {
    elements.date.value = appState.today;
    appState.dateInitialized = true;
  }
}

function enforceDateLimit(input) {
  if (input.max && input.value > input.max) {
    input.value = input.max;
  }
}

function getLocalTodayValue() {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeDateValue(value) {
  const text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function showTab(tabName) {
  ['entry', 'operation', 'inventory', 'settings'].forEach(name => {
    const panel = document.getElementById(`${name}Tab`);
    const button = document.getElementById(`${name}TabButton`);
    const active = name === tabName;
    panel.style.display = active ? 'grid' : 'none';
    button.classList.toggle('active', active);
  });
}

function loadData() {
  setBusy(true, '読み込み中です');
  dryingRequest('load').then(data => {
    render(data);
    setBusy(false);
    showMessage('', '');
  }).catch(handleFailure);
}

function handleSubmit(event) {
  event.preventDefault();
  if (!canOperate) return;

  const selectedEquipment = getSelectedEquipment();
  const payload = {
    rowNumber: elements.editingRow.value,
    date: elements.date.value,
    equipmentName: selectedEquipment ? selectedEquipment.name : '',
    type: selectedEquipment ? selectedEquipment.type : '',
    inbound: elements.inbound.value,
    outbound: elements.outbound.value,
  };

  if ((Number(payload.inbound) || 0) === 0 && (Number(payload.outbound) || 0) === 0) {
    showMessage('error', '入庫数または出庫数を入力してください');
    return;
  }

  setBusy(true, '登録中です');
  dryingRequest('movement', payload).then(data => {
      const selectedEquipmentKey = elements.equipment.value;
      render(data);
      elements.equipment.value = selectedEquipmentKey;
      syncTypeFromEquipment();
      elements.inbound.value = '';
      elements.outbound.value = '';
      clearEditMode(false);
      setBusy(false);
      showMessage('ok', payload.rowNumber ? '更新しました' : '登録しました');
    }).catch(handleFailure);
}

function handleSettingsSave(event) {
  event.preventDefault();
  if (!canConfigure) return;

  const rows = collectEquipmentRows();
  if (rows.length === 0) {
    showSettingsMessage('error', '設備を1件以上入力してください');
    return;
  }

  const unconfirmedDeletedItems = getPendingDeletedEquipmentItems(rows)
    .filter(item => !appState.confirmedEquipmentDeletes.has(item.key));
  if (unconfirmedDeletedItems.length > 0) {
    const labels = unconfirmedDeletedItems.map(item => item.label).join('、');
    if (!window.confirm(`${labels} を削除して保存します。よろしいですか？`)) {
      return;
    }
  }

  setBusy(true, '保存中です');
  showSettingsMessage('', '保存中です');
  dryingRequest('equipment', rows).then(data => {
      render(data);
      setBusy(false);
      showSettingsMessage('ok', '設備設定を保存しました');
    }).catch(handleSettingsFailure);
}

function handleOperationStartsSave(event) {
  event.preventDefault();
  if (!canOperate) return;

  const rows = collectOperationStartRows();
  setBusy(true, '保存中です');
  showOperationMessage('', '保存中です');
  dryingRequest('starts', rows).then(data => {
      render(data);
      setBusy(false);
      showOperationMessage('ok', '稼働開始日を保存しました');
    }).catch(handleOperationFailure);
}

function handleTemperatureSubmit(event) {
  event.preventDefault();
  if (!canOperate) return;

  const selectedEquipment = getSelectedTemperatureEquipment();
  const payload = {
    rowNumber: elements.temperatureEditingRow.value,
    date: elements.temperatureDate.value,
    equipmentName: selectedEquipment ? selectedEquipment.equipmentName : '',
    type: selectedEquipment ? selectedEquipment.type : '',
    morning: elements.morningTemp.value,
    noon: elements.noonTemp.value,
    evening: elements.eveningTemp.value,
    morningHumidity: elements.morningHumidity.value,
    noonHumidity: elements.noonHumidity.value,
    eveningHumidity: elements.eveningHumidity.value,
  };

  if (!hasTemperatureOrHumidityInput(payload)) {
    showTemperatureMessage('error', '朝・昼・晩の温度または湿度を入力してください');
    return;
  }

  setBusy(true, '登録中です');
  showTemperatureMessage('', '登録中です');
  dryingRequest('temperature', payload).then(data => {
      const selectedEquipmentKey = elements.temperatureEquipment.value;
      render(data);
      elements.temperatureEquipment.value = selectedEquipmentKey;
      clearTemperatureEditMode(false);
      setBusy(false);
      showTemperatureMessage('ok', payload.rowNumber ? '温湿度記録を更新しました' : '温湿度を登録しました');
    }).catch(handleTemperatureFailure);
}

function handleInventoryPeriodChange(event) {
  const {inventoryStartMonth, inventoryEndMonth} = elements;
  if (inventoryStartMonth.value > inventoryEndMonth.value) {
    if (event.target === inventoryStartMonth) inventoryEndMonth.value = inventoryStartMonth.value;
    else inventoryStartMonth.value = inventoryEndMonth.value;
  }
  loadInventoryTable();
}

function loadInventoryTable() {
  const startMonth = elements.inventoryStartMonth.value;
  const endMonth = elements.inventoryEndMonth.value;
  if (!dryingRecords || !startMonth || !endMonth) return;
  renderInventoryTable(dryingInventory(dryingRecords, startMonth, endMonth));
}

function collectEquipmentRows() {
  return Array.from(elements.settingsList.querySelectorAll('.equipment-row'))
    .map(row => ({
      originalName: row.dataset.originalName || '',
      originalType: row.dataset.originalType || '',
      rowIndex: row.dataset.rowIndex || '',
      description: row.dataset.description || '',
      memo: row.dataset.memo || '',
      name: row.querySelector('[data-field="name"]').value,
      type: row.querySelector('[data-field="type"]').value,
      capacity: row.querySelector('[data-field="capacity"]').value,
    }))
    .filter(row => row.name.trim() !== '');
}

function collectOperationStartRows() {
  return Array.from(elements.operationStartsList.querySelectorAll('tr[data-key]'))
    .map(row => ({
      equipmentName: row.dataset.name || '',
      type: row.dataset.type || '',
      startDate: row.querySelector('[data-field="startDate"]').value,
    }));
}

function getPendingDeletedEquipmentItems(rows) {
  const remainingOriginalNames = new Set(
    rows
      .filter(row => row.originalName)
      .map(row => makeEquipmentKey(row.originalName, row.originalType))
  );
  return appState.equipmentSettingKeys
    .filter(item => !remainingOriginalNames.has(item.key));
}

function render(data) {
  initializeDateOnce(data.today);
  renderEquipment(data.equipment || []);
  renderEquipmentSettings(data.equipmentSettings || []);
  renderOperation(data.operation || {});
  renderSummary(data.summary || []);
  renderHistory(data.recentEntries || []);

  renderInventoryMonths(data.inventoryMonths);
  loadInventoryTable();
}

function startEditEntry(row) {
  if (!canOperate) return;
  elements.editingRow.value = row.rowNumber || '';
  elements.date.value = row.rawDate || '';
  elements.equipment.value = makeEquipmentKey(row.equipmentName, row.type);
  elements.type.value = normalizeType(row.type);
  elements.inbound.value = row.inbound || '';
  elements.outbound.value = row.outbound || '';
  elements.submit.textContent = '更新';
  elements.cancelEdit.style.display = 'inline-block';
  showTab('entry');
  showMessage('', elements.equipment.value?'履歴を編集中です':'現行の設備を選択してください。');
  elements.date.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function deleteEntry(row) {
  if (!canOperate) return;
  if (!row || !row.rowNumber) {
    showMessage('error', '削除対象の履歴が見つかりません');
    return;
  }

  const label = `${row.date || ''} ${makeEquipmentLabel(row.equipmentName, row.type)}`.trim();
  if (!window.confirm(`${label} の登録を削除します。よろしいですか？`)) {
    return;
  }

  setBusy(true, '削除中です');
  dryingRequest('delete_movement', {rowNumber: row.rowNumber}).then(data => {
      const editingRowNumber = elements.editingRow.value;
      render(data);
      if (String(editingRowNumber) === String(row.rowNumber)) {
        clearEditMode(false);
        elements.date.value = appState.today || data.today || elements.date.value;
        elements.inbound.value = '';
        elements.outbound.value = '';
      }
      setBusy(false);
      showMessage('ok', '削除しました');
    }).catch(handleFailure);
}

function clearEditMode(clearMessage) {
  elements.editingRow.value = '';
  elements.submit.textContent = '登録';
  elements.cancelEdit.style.display = 'none';
  if (appState.today) {
    elements.date.value = appState.today;
  }
  if (clearMessage !== false) {
    showMessage('', '');
  }
}

function renderEquipment(equipment) {
  const selected = elements.equipment.value;
  const selectedType = elements.type.value;
  appState.equipmentByKey = new Map(equipment.map(item => [item.key || makeEquipmentKey(item.name, item.type), item]));
  elements.equipment.replaceChildren();

  if (equipment.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '設備を設定してください';
    elements.equipment.appendChild(option);
    elements.equipment.disabled = true;
    elements.type.disabled = true;
    elements.submit.disabled = true;
    return;
  }

  equipment.forEach(item => {
    const option = document.createElement('option');
    option.value = item.key || makeEquipmentKey(item.name, item.type);
    const maxText = item.capacity === '' ? '' : ` / MAX ${item.capacity}`;
    option.textContent = `${item.name} / ${normalizeType(item.type)}${maxText}`;
    elements.equipment.appendChild(option);
  });

  elements.equipment.disabled = false;
  elements.type.disabled = false;
  elements.submit.disabled = false;
  if (appState.equipmentByKey.has(selected)) elements.equipment.value = selected;
  syncTypeFromEquipment(selectedType);
}

function syncTypeFromEquipment(preferredType) {
  const equipment = getSelectedEquipment();
  elements.type.value = equipment && equipment.type ? normalizeType(equipment.type) : normalizeType(preferredType || elements.type.value);
}

function getSelectedEquipment() {
  return appState.equipmentByKey.get(elements.equipment.value) || null;
}

function renderOperation(operation) {
  const starts = operation.starts || [];
  configureTemperatureDateInput(operation.today || appState.today || getLocalTodayValue());
  renderOperationStarts(starts);
  renderTemperatureEquipment(starts);
  renderTemperatureHistoryFilter(starts);
  appState.temperatureHistoryRows = operation.recentTemperatures || [];
  renderTemperatureHistory(appState.temperatureHistoryRows);
}

function renderOperationStarts(rows) {
  elements.operationStartsList.replaceChildren();

  if (rows.length === 0) {
    elements.operationStartsList.appendChild(createEmpty('設備がまだありません'));
    elements.saveOperationStarts.disabled = true;
    return;
  }

  elements.saveOperationStarts.disabled = false;
  const table = document.createElement('table');
  table.className = 'operation-start-table';

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  [
    ['設備', 'col-name'],
    ['種別', 'col-type'],
    ['開始日', 'col-date'],
    ['経過', 'col-elapsed'],
  ].forEach(([label, className]) => {
    if (!canOperate && className === 'col-action') return;
    const th = document.createElement('th');
    th.className = className;
    th.textContent = label;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);

  const tbody = document.createElement('tbody');
  rows.forEach(row => {
    const tr = document.createElement('tr');
    tr.dataset.key = row.key || makeEquipmentKey(row.equipmentName, row.type);
    tr.dataset.name = row.equipmentName || '';
    tr.dataset.type = normalizeType(row.type);

    appendOperationStartCell(tr, row.equipmentName, 'name');
    appendOperationStartCell(tr, normalizeType(row.type), '');

    const dateCell = document.createElement('td');
    const input = document.createElement('input');
    input.type = 'date';
    input.max = appState.today || getLocalTodayValue();
    input.dataset.field = 'startDate';
    input.disabled = !canOperate;
    input.value = normalizeDateValue(row.startDate);
    dateCell.appendChild(input);
    tr.appendChild(dateCell);

    appendOperationStartCell(tr, formatElapsedDays(row.elapsedDays), 'elapsed-cell');
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  elements.operationStartsList.appendChild(table);
}

function appendOperationStartCell(rowElement, value, className) {
  const cell = document.createElement('td');
  cell.className = className;
  cell.textContent = value;
  rowElement.appendChild(cell);
}

function formatElapsedDays(value) {
  if (value === '' || value === null || value === undefined) {
    return '-';
  }
  const number = Number(value);
  return Number.isFinite(number) ? `${number}日` : '-';
}

function renderTemperatureEquipment(rows) {
  const selected = elements.temperatureEquipment.value;
  appState.temperatureEquipmentByKey = new Map(rows.map(item => [item.key || makeEquipmentKey(item.equipmentName, item.type), item]));
  elements.temperatureEquipment.replaceChildren();

  if (rows.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '設備を設定してください';
    elements.temperatureEquipment.appendChild(option);
    elements.temperatureEquipment.disabled = true;
    elements.saveTemperature.disabled = true;
    return;
  }

  rows.forEach(item => {
    const option = document.createElement('option');
    option.value = item.key || makeEquipmentKey(item.equipmentName, item.type);
    option.textContent = makeEquipmentLabel(item.equipmentName, item.type);
    elements.temperatureEquipment.appendChild(option);
  });

  elements.temperatureEquipment.disabled = false;
  elements.saveTemperature.disabled = false;
  if (selected && appState.temperatureEquipmentByKey.has(selected)) {
    elements.temperatureEquipment.value = selected;
  }
}

function getSelectedTemperatureEquipment() {
  return appState.temperatureEquipmentByKey.get(elements.temperatureEquipment.value) || null;
}

function renderTemperatureHistoryFilter(rows) {
  const selected = elements.temperatureHistoryFilter.value;
  elements.temperatureHistoryFilter.replaceChildren();

  const allOption = document.createElement('option');
  allOption.value = '';
  allOption.textContent = '全設備';
  elements.temperatureHistoryFilter.appendChild(allOption);

  rows.forEach(item => {
    const option = document.createElement('option');
    option.value = item.key || makeEquipmentKey(item.equipmentName, item.type);
    option.textContent = makeEquipmentLabel(item.equipmentName, item.type);
    elements.temperatureHistoryFilter.appendChild(option);
  });

  const hasSelected = Array.from(elements.temperatureHistoryFilter.options)
    .some(option => option.value === selected);
  elements.temperatureHistoryFilter.value = hasSelected ? selected : '';
}

function renderTemperatureHistory(rows) {
  elements.temperatureHistory.replaceChildren();
  const selectedEquipmentKey = elements.temperatureHistoryFilter.value;
  const displayRows = selectedEquipmentKey
    ? rows.filter(row => makeEquipmentKey(row.equipmentName, row.type) === selectedEquipmentKey)
    : rows;

  if (rows.length === 0) {
    elements.temperatureHistory.appendChild(createEmpty('温湿度記録がまだありません'));
    return;
  }
  if (displayRows.length === 0) {
    elements.temperatureHistory.appendChild(createEmpty('選択した設備の温湿度記録がありません'));
    return;
  }

  const table = document.createElement('table');
  table.className = 'temperature-table';

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  [
    ['日付', 'col-date'],
    ['設備', 'col-name'],
    ['朝 温/湿', 'col-temp'],
    ['昼 温/湿', 'col-temp'],
    ['晩 温/湿', 'col-temp'],
    ['編集', 'col-action'],
    ['削除', 'col-action'],
  ].forEach(([label, className]) => {
    if (!canOperate && className === 'col-action') return;
    const th = document.createElement('th');
    th.className = className;
    th.textContent = label;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);

  const tbody = document.createElement('tbody');
  displayRows.forEach(row => {
    const tr = document.createElement('tr');
    tr.title = row.updatedAt ? `更新 ${row.updatedAt}` : 'タップして編集';
    if (canOperate) tr.addEventListener('click', () => startEditTemperature(row));
    appendTemperatureCell(tr, row.date, '');
    appendTemperatureCell(tr, makeEquipmentLabel(row.equipmentName, row.type), 'name');
    appendTemperatureCell(tr, formatTemperatureHumidity(row.morning, row.morningHumidity), 'number-cell');
    appendTemperatureCell(tr, formatTemperatureHumidity(row.noon, row.noonHumidity), 'number-cell');
    appendTemperatureCell(tr, formatTemperatureHumidity(row.evening, row.eveningHumidity), 'number-cell');
    appendHistoryActionCell(tr, '編集', 'edit', event => {
      event.stopPropagation();
      startEditTemperature(row);
    });
    appendHistoryActionCell(tr, '削除', 'delete', event => {
      event.stopPropagation();
      deleteTemperature(row);
    });
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  elements.temperatureHistory.appendChild(table);
}

function appendTemperatureCell(rowElement, value, className) {
  const cell = document.createElement('td');
  cell.className = className;
  cell.textContent = value;
  rowElement.appendChild(cell);
}

function hasTemperatureOrHumidityInput(row) {
  return [
    row.morning,
    row.noon,
    row.evening,
    row.morningHumidity,
    row.noonHumidity,
    row.eveningHumidity,
  ].some(value => value !== '' && value !== null && value !== undefined);
}

function formatTemperature(value) {
  if (value === '' || value === null || value === undefined) {
    return '-';
  }
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : '-';
}

function formatHumidity(value) {
  if (value === '' || value === null || value === undefined) {
    return '-';
  }
  const number = Number(value);
  return Number.isFinite(number) ? `${number}%` : '-';
}

function formatTemperatureHumidity(temperature, humidity) {
  const temperatureText = formatTemperature(temperature);
  const humidityText = formatHumidity(humidity);
  if (temperatureText === '-' && humidityText === '-') {
    return '-';
  }
  return `${temperatureText}\n${humidityText}`;
}

function startEditTemperature(row) {
  if (!canOperate) return;
  elements.temperatureEditingRow.value = row.rowNumber || '';
  elements.temperatureDate.value = row.rawDate || appState.today || getLocalTodayValue();
  elements.temperatureEquipment.value = makeEquipmentKey(row.equipmentName, row.type);
  elements.morningTemp.value = row.morning === '' ? '' : row.morning;
  elements.noonTemp.value = row.noon === '' ? '' : row.noon;
  elements.eveningTemp.value = row.evening === '' ? '' : row.evening;
  elements.morningHumidity.value = row.morningHumidity === '' ? '' : row.morningHumidity;
  elements.noonHumidity.value = row.noonHumidity === '' ? '' : row.noonHumidity;
  elements.eveningHumidity.value = row.eveningHumidity === '' ? '' : row.eveningHumidity;
  elements.saveTemperature.textContent = '温湿度を更新';
  elements.cancelTemperatureEdit.style.display = 'inline-block';
  showTab('operation');
  showTemperatureMessage('', '温湿度記録を編集中です');
  elements.temperatureDate.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function clearTemperatureEditMode(clearMessage) {
  elements.temperatureEditingRow.value = '';
  elements.saveTemperature.textContent = '温湿度を登録';
  elements.cancelTemperatureEdit.style.display = 'none';
  elements.temperatureDate.value = appState.today || getLocalTodayValue();
  elements.morningTemp.value = '';
  elements.noonTemp.value = '';
  elements.eveningTemp.value = '';
  elements.morningHumidity.value = '';
  elements.noonHumidity.value = '';
  elements.eveningHumidity.value = '';
  if (clearMessage !== false) {
    showTemperatureMessage('', '');
  }
}

function deleteTemperature(row) {
  if (!canOperate) return;
  if (!row || !row.rowNumber) {
    showTemperatureMessage('error', '削除対象の温湿度記録が見つかりません');
    return;
  }

  const label = `${row.date || ''} ${makeEquipmentLabel(row.equipmentName, row.type)}`.trim();
  if (!window.confirm(`${label} の温湿度記録を削除します。よろしいですか？`)) {
    return;
  }

  setBusy(true, '削除中です');
  showTemperatureMessage('', '削除中です');
  dryingRequest('delete_temperature', {rowNumber: row.rowNumber}).then(data => {
      const editingRowNumber = elements.temperatureEditingRow.value;
      render(data);
      if (String(editingRowNumber) === String(row.rowNumber)) {
        clearTemperatureEditMode(false);
      }
      setBusy(false);
      showTemperatureMessage('ok', '温湿度記録を削除しました');
    }).catch(handleTemperatureFailure);
}

function renderEquipmentSettings(rows) {
  elements.settingsList.replaceChildren();

  const settingsRows = rows.length > 0 ? rows : [{
    originalName: '',
    name: '',
    type: INVENTORY_TYPES[0],
    capacity: '',
    description: '',
    memo: '',
    rowIndex: 0,
  }];

  appState.equipmentSettingKeys = settingsRows
    .filter(row => row.originalName || row.name)
    .map(row => {
      const name = row.originalName || row.name;
      const type = row.originalType || row.type;
      return {
        key: makeEquipmentKey(name, type),
        label: makeEquipmentLabel(name, type),
      };
    })
    .filter(item => item.key !== makeEquipmentKey('', INVENTORY_TYPES[0]));
  appState.confirmedEquipmentDeletes = new Set();
  settingsRows.forEach(row => {
    elements.settingsList.appendChild(createEquipmentRow(row));
  });
}

function createEquipmentRow(row) {
  const item = document.createElement('article');
  item.className = 'equipment-row';
  item.dataset.originalName = row.originalName || row.name || '';
  item.dataset.originalType = normalizeType(row.originalType || row.type);
  item.dataset.rowIndex = row.rowIndex || '';
  item.dataset.description = row.description || '';
  item.dataset.memo = row.memo || '';

  const nameField = document.createElement('div');
  nameField.className = 'field';
  const nameLabel = document.createElement('label');
  nameLabel.textContent = '設備名';
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.required = true;
  nameInput.dataset.field = 'name';
  nameInput.value = row.name || '';
  nameField.append(nameLabel, nameInput);

  const typeField = document.createElement('div');
  typeField.className = 'field';
  const typeLabel = document.createElement('label');
  typeLabel.textContent = '種別';
  const typeSelect = document.createElement('select');
  typeSelect.required = true;
  typeSelect.dataset.field = 'type';
  INVENTORY_TYPES.forEach(type => {
    const option = document.createElement('option');
    option.value = type;
    option.textContent = type;
    typeSelect.appendChild(option);
  });
  typeSelect.value = normalizeType(row.type);
  typeField.append(typeLabel, typeSelect);

  const capacityField = document.createElement('div');
  capacityField.className = 'field';
  const capacityLabel = document.createElement('label');
  capacityLabel.textContent = '収容能力';
  const capacityInput = document.createElement('input');
  capacityInput.type = 'number';
  capacityInput.min = '0';
  capacityInput.step = '1';
  capacityInput.inputMode = 'numeric';
  capacityInput.dataset.field = 'capacity';
  capacityInput.value = row.capacity === '' ? '' : row.capacity;
  capacityField.append(capacityLabel, capacityInput);

  const actions = document.createElement('div');
  actions.className = 'equipment-row-actions';

  const upButton = document.createElement('button');
  upButton.className = 'button secondary';
  upButton.type = 'button';
  upButton.textContent = '↑';
  upButton.setAttribute('aria-label', '上へ移動');
  upButton.addEventListener('click', () => moveEquipmentRow(item, -1));

  const downButton = document.createElement('button');
  downButton.className = 'button secondary';
  downButton.type = 'button';
  downButton.textContent = '↓';
  downButton.setAttribute('aria-label', '下へ移動');
  downButton.addEventListener('click', () => moveEquipmentRow(item, 1));

  const removeButton = document.createElement('button');
  removeButton.className = 'button secondary';
  removeButton.type = 'button';
  removeButton.textContent = '削除';
  removeButton.addEventListener('click', () => {
    const equipmentName = nameInput.value.trim();
    const equipmentType = normalizeType(typeSelect.value);
    const label = equipmentName ? makeEquipmentLabel(equipmentName, equipmentType) : 'この設備設定';
    if (!window.confirm(`${label} を削除します。よろしいですか？`)) {
      return;
    }
    const originalName = item.dataset.originalName || nameInput.value.trim();
    const originalType = item.dataset.originalType || typeSelect.value;
    if (originalName) {
      appState.confirmedEquipmentDeletes.add(makeEquipmentKey(originalName, originalType));
    }
    item.remove();
    if (elements.settingsList.children.length === 0) {
      elements.settingsList.appendChild(createEquipmentRow({
        originalName: '',
        name: '',
        type: INVENTORY_TYPES[0],
        capacity: '',
        description: '',
        memo: '',
        rowIndex: Date.now(),
      }));
    }
  });

  actions.append(upButton, downButton, removeButton);
  item.append(nameField, typeField, capacityField, actions);
  return item;
}

function moveEquipmentRow(item, direction) {
  if (direction < 0 && item.previousElementSibling) {
    elements.settingsList.insertBefore(item, item.previousElementSibling);
  }
  if (direction > 0 && item.nextElementSibling) {
    elements.settingsList.insertBefore(item.nextElementSibling, item);
  }
}

function renderSummary(rows) {
  elements.summary.replaceChildren();

  if (rows.length === 0) {
    elements.summary.appendChild(createEmpty('設備がまだありません'));
    return;
  }

  const table = document.createElement('table');
  table.className = 'summary-table';

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  [
    ['設備', 'col-name'],
    ['在庫', 'col-number'],
    ['空き', 'col-number'],
    ['MAX', 'col-number'],
  ].forEach(([label, className]) => {
    if (!canOperate && className === 'col-action') return;
    const th = document.createElement('th');
    th.className = className;
    th.textContent = label;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);

  const tbody = document.createElement('tbody');
  rows.forEach(row => {
    const tr = document.createElement('tr');
    appendSummaryCell(tr, row.label || makeEquipmentLabel(row.equipmentName, row.type), 'name');
    appendSummaryCell(tr, row.current, 'number-cell');
    appendSummaryCell(tr, row.available === '' ? '-' : row.available, 'number-cell');
    appendSummaryCell(tr, row.capacity === '' ? '-' : row.capacity, 'number-cell');
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  elements.summary.appendChild(table);
}

function appendSummaryCell(rowElement, value, className) {
  const cell = document.createElement('td');
  cell.className = className;
  cell.textContent = value;
  rowElement.appendChild(cell);
}

function renderHistory(rows) {
  elements.history.replaceChildren();

  if (rows.length === 0) {
    elements.history.appendChild(createEmpty('登録履歴がまだありません'));
    return;
  }

  const table = document.createElement('table');
  table.className = 'history-table';

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  [
    ['日付', 'col-date'],
    ['設備', 'col-name'],
    ['種別', 'col-type'],
    ['入', 'col-small'],
    ['出', 'col-small'],
    ['編集', 'col-action'],
    ['削除', 'col-action'],
  ].forEach(([label, className]) => {
    if (!canOperate && className === 'col-action') return;
    const th = document.createElement('th');
    th.className = className;
    th.textContent = label;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);

  const tbody = document.createElement('tbody');
  rows.forEach(row => {
    const tr = document.createElement('tr');
    tr.title = row.registeredAt ? `登録 ${row.registeredAt}` : 'タップして編集';
    if (canOperate) tr.addEventListener('click', () => startEditEntry(row));
    appendHistoryCell(tr, row.date, '');
    appendHistoryCell(tr, row.equipmentName, 'name');
    appendHistoryCell(tr, normalizeType(row.type), '');
    appendHistoryCell(tr, row.inbound, 'number-cell');
    appendHistoryCell(tr, row.outbound, 'number-cell');
    appendHistoryActionCell(tr, '編集', 'edit', event => {
      event.stopPropagation();
      startEditEntry(row);
    });
    appendHistoryActionCell(tr, '削除', 'delete', event => {
      event.stopPropagation();
      deleteEntry(row);
    });
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  elements.history.appendChild(table);
}

function appendHistoryCell(rowElement, value, className) {
  const cell = document.createElement('td');
  cell.className = className;
  cell.textContent = value;
  rowElement.appendChild(cell);
}

function appendHistoryActionCell(rowElement, label, actionName, handler) {
  if (!canOperate) return;
  const cell = document.createElement('td');
  cell.className = 'action-cell';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `history-action-button ${actionName}`;
  button.textContent = label;
  button.addEventListener('click', handler);
  cell.appendChild(button);
  rowElement.appendChild(cell);
}

function renderInventoryMonths(months) {
  const selects = [elements.inventoryStartMonth, elements.inventoryEndMonth];
  const options = new Map(months.map(month => [month.value, month.label]));
  for (const {value} of selects) {
    if (value && !options.has(value)) options.set(value, formatMonthLabel(value));
  }
  const ordered = [...options.keys()].sort().reverse();
  for (const select of selects) {
    const selected = select.value || months[0]?.value || '';
    select.replaceChildren(...ordered.map(value => new Option(options.get(value), value)));
    select.value = selected;
  }
}

function renderInventoryTable(tableData) {
  elements.inventoryTable.replaceChildren();

  if (!tableData) {
    elements.inventoryTable.appendChild(createEmpty('設備がまだありません'));
    return;
  }

  const typeTables = Array.isArray(tableData.typeTables) && tableData.typeTables.length > 0
    ? tableData.typeTables
    : [{
      title: '在庫',
      totalName: '合計',
      equipmentNames: tableData.equipmentNames || [],
      rows: tableData.rows || [],
    }];
  const hasEquipment = typeTables.some(typeTable => (typeTable.equipmentNames || []).length > 0);
  if (!hasEquipment) {
    elements.inventoryTable.appendChild(createEmpty('設備がまだありません'));
    return;
  }

  if (!typeTables.some(typeTable => (typeTable.rows || []).length > 0)) {
    elements.inventoryTable.appendChild(createEmpty('この期間は在庫数の変動がありません'));
    return;
  }

  typeTables.forEach(typeTable => {
    elements.inventoryTable.appendChild(createInventoryTypeTable(typeTable));
  });
}

function createInventoryTypeTable(typeTable) {
  const section = document.createElement('section');
  section.className = 'inventory-type-section';

  const title = document.createElement('h3');
  title.className = 'inventory-type-title';
  title.textContent = typeTable.title || typeTable.type || '在庫';
  section.appendChild(title);

  if (!typeTable.equipmentNames || typeTable.equipmentNames.length === 0) {
    section.appendChild(createEmpty('設備がまだありません'));
    return section;
  }

  if (!typeTable.rows || typeTable.rows.length === 0) {
    section.appendChild(createEmpty('この期間は在庫数の変動がありません'));
    return section;
  }

  const tableWrap = document.createElement('div');
  tableWrap.className = 'inventory-table-wrap';
  const table = document.createElement('table');
  table.className = 'inventory-table';

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  appendInventoryCell(headerRow, '日付', 'date-col', 'th');
  appendInventoryCell(headerRow, typeTable.totalName || '合計', 'total-col', 'th');
  typeTable.equipmentNames.forEach(name => {
    appendInventoryCell(headerRow, name, '', 'th');
  });
  thead.appendChild(headerRow);

  const tbody = document.createElement('tbody');
  typeTable.rows.forEach(row => {
    const tr = document.createElement('tr');
    appendInventoryCell(tr, row.dateLabel || row.date, 'date-col');
    appendInventoryCell(tr, row.total, 'total-col number-cell');
    (row.stocks || []).forEach(stock => {
      appendInventoryCell(tr, stock, 'number-cell');
    });
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  tableWrap.appendChild(table);
  section.appendChild(tableWrap);
  return section;
}

function appendInventoryCell(rowElement, value, className, tagName) {
  const cell = document.createElement(tagName || 'td');
  cell.className = className;
  cell.textContent = value;
  rowElement.appendChild(cell);
}

function formatMonthLabel(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{1,2})$/);
  if (!match) {
    return month || '';
  }
  return `${match[1]}年${Number(match[2])}月`;
}

function makeEquipmentKey(name, type) {
  return `${String(name || '').trim()}__${normalizeType(type)}`;
}

function makeEquipmentLabel(name, type) {
  return `${String(name || '').trim()} / ${normalizeType(type)}`;
}

function normalizeType(type) {
  const text = String(type || '').trim();
  return INVENTORY_TYPE_ALIASES[text] || (INVENTORY_TYPES.includes(text) ? text : INVENTORY_TYPES[0]);
}

function createMetric(label, value) {
  const metric = document.createElement('div');
  metric.className = 'metric';
  const caption = document.createElement('span');
  caption.textContent = label;
  const number = document.createElement('strong');
  number.textContent = value;
  metric.append(caption, number);
  return metric;
}

function createEmpty(text) {
  const empty = document.createElement('div');
  empty.className = 'empty';
  empty.textContent = text;
  return empty;
}

function setBusy(isBusy, text) {
  elements.submit.disabled = !canOperate || isBusy || elements.equipment.disabled;
  elements.cancelEdit.disabled = isBusy;
  elements.reload.disabled = isBusy;
  elements.inventoryStartMonth.disabled = isBusy;
  elements.inventoryEndMonth.disabled = isBusy;
  elements.type.disabled = isBusy || elements.equipment.disabled;
  elements.saveOperationStarts.disabled = !canOperate || isBusy || !elements.operationStartsList.querySelector('tr[data-key]');
  elements.temperatureDate.disabled = isBusy;
  elements.temperatureEquipment.disabled = isBusy || appState.temperatureEquipmentByKey.size === 0;
  elements.temperatureHistoryFilter.disabled = isBusy;
  elements.morningTemp.disabled = isBusy;
  elements.noonTemp.disabled = isBusy;
  elements.eveningTemp.disabled = isBusy;
  elements.morningHumidity.disabled = isBusy;
  elements.noonHumidity.disabled = isBusy;
  elements.eveningHumidity.disabled = isBusy;
  elements.saveTemperature.disabled = !canOperate || isBusy || appState.temperatureEquipmentByKey.size === 0;
  elements.cancelTemperatureEdit.disabled = isBusy;
  elements.saveEquipment.disabled = !canConfigure || isBusy;
  elements.addEquipment.disabled = !canConfigure || isBusy;
  document.querySelectorAll('.history-action-button').forEach(button => {
    button.disabled = isBusy;
  });
  if (text) {
    showMessage('', text);
  }
}

function showMessage(type, text) {
  elements.message.className = `message ${type}`;
  elements.message.textContent = text;
}

function showSettingsMessage(type, text) {
  elements.settingsMessage.className = `message ${type}`;
  elements.settingsMessage.textContent = text;
}

function showOperationMessage(type, text) {
  elements.operationStartsMessage.className = `message ${type}`;
  elements.operationStartsMessage.textContent = text;
}

function showTemperatureMessage(type, text) {
  elements.temperatureMessage.className = `message ${type}`;
  elements.temperatureMessage.textContent = text;
}

function showInventoryMessage(type, text) {
  elements.inventoryMessage.className = `message ${type}`;
  elements.inventoryMessage.textContent = text;
}

function handleFailure(error) {
  setBusy(false);
  showMessage('error', error && error.message ? error.message : 'エラーが発生しました');
}

function handleSettingsFailure(error) {
  setBusy(false);
  showSettingsMessage('error', error && error.message ? error.message : 'エラーが発生しました');
}

function handleOperationFailure(error) {
  setBusy(false);
  showOperationMessage('error', error && error.message ? error.message : 'エラーが発生しました');
}

function handleTemperatureFailure(error) {
  setBusy(false);
  showTemperatureMessage('error', error && error.message ? error.message : 'エラーが発生しました');
}

function handleInventoryFailure(error) {
  setBusy(false);
  showInventoryMessage('error', error && error.message ? error.message : 'エラーが発生しました');
}
