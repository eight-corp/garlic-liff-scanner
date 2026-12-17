'use strict';

const dryingTypes = ['スチール', 'パレット', 'コンテナ'];
const dryingApp = 'garlic_drying';
const dryingMenu = '../menu.html?openExternalBrowser=1';
const dryingAuth = window.BusinessAuth;
dryingAuth.init(window.BusinessConfig.url, window.BusinessConfig.key);

let dryingSession;
let dryingRecords;
let canOperate = false;
let canConfigure = false;

const inventoryNumber = value => value ?? '';
const dateLabel = value => value ? value.replaceAll('-', '/') : '';

async function openDryingApp() {
  dryingSession = await dryingAuth.session();
  if (!dryingSession) {
    location.replace(dryingMenu);
    return false;
  }
  if (!dryingAuth.allows(dryingSession, dryingApp)) {
    throw new Error('乾燥設備の利用権限がありません。');
  }
  canOperate = dryingAuth.allows(dryingSession, dryingApp, 'operator');
  canConfigure = dryingAuth.allows(dryingSession, dryingApp, 'admin');
  document.body.classList.toggle('read-only', !canOperate);
  document.getElementById('settingsTabButton').hidden = !canConfigure;
  document.getElementById('dryingApp').hidden = false;
  document.getElementById('loginStatus').hidden = true;
  document.getElementById('signedIn').textContent = dryingSession.workerName;
  return true;
}

async function dryingRequest(action, data) {
  const worker = {p_worker_id: dryingSession.workerId};
  dryingRecords = action === 'load'
    ? await dryingAuth.rpc('garlic_drying_data', worker)
    : await dryingAuth.rpc('garlic_drying_save', {
        ...worker, p_revision: dryingRecords.revision, p_action: action, p_data: data
      });
  return dryingView(dryingRecords);
}

function dryingMonths({today, movements}) {
  const end = today.slice(0, 7);
  const start = movements.reduce((first, row) => {
    const month = row.recorded_on.slice(0, 7);
    return month < first ? month : first;
  }, end);
  const months = [];
  const cursor = new Date(end + '-01T00:00:00Z');
  while (cursor.toISOString().slice(0, 7) >= start) {
    const value = cursor.toISOString().slice(0, 7);
    months.push({value, label: Number(value.slice(0,4)) + '年' + Number(value.slice(5)) + '月'});
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return months;
}

function dryingInventory(records, selectedMonth) {
  const first = selectedMonth + '-01';
  const last = new Date(Date.UTC(Number(selectedMonth.slice(0, 4)), Number(selectedMonth.slice(5)), 0)).getUTCDate();
  const days = first <= records.today
    ? Math.min(last, records.today.slice(0, 7) === selectedMonth ? Number(records.today.slice(8)) : last)
    : 0;
  const typeTables = dryingTypes.map(type => {
    const equipment = records.equipment.filter(row => row.active && row.kind === type);
    const balances = new Map(equipment.map(row => [row.id, 0]));
    const changes = new Map();
    for (const row of records.movements) {
      if (row.recorded_on.slice(0, 7) > selectedMonth || !balances.has(row.equipment_id)) continue;
      const delta = row.inbound - row.outbound;
      if (row.recorded_on < first) balances.set(row.equipment_id, balances.get(row.equipment_id) + delta);
      else {
        const daily = changes.get(row.recorded_on) || [];
        daily.push([row.equipment_id, delta]);
        changes.set(row.recorded_on, daily);
      }
    }
    const rows = [];
    for (let day = 1; day <= days; day++) {
      const date = selectedMonth + '-' + String(day).padStart(2, '0');
      for (const [id, delta] of changes.get(date) || []) balances.set(id, balances.get(id) + delta);
      const stocks = equipment.map(row => balances.get(row.id));
      rows.push({date, dateLabel: dateLabel(date), stocks, total: stocks.reduce((sum, stock) => sum + stock, 0)});
    }
    return {title:type, totalName:'合計', equipmentNames:equipment.map(row => row.name), rows};
  });
  return {selectedMonth, typeTables};
}

function dryingView(records) {
  const {today, equipment, movements, temperature} = records;
  const byId = new Map(equipment.map(row => [row.id, row]));
  const active = equipment.filter(row => row.active);
  const balances = new Map();
  for (const row of movements) {
    balances.set(row.equipment_id, (balances.get(row.equipment_id) ?? 0) + row.inbound - row.outbound);
  }
  const equipmentSettings = active.map(row => ({
    rowIndex:row.id, name:row.name, type:row.kind, capacity:inventoryNumber(row.capacity),
    description:row.description, memo:row.memo
  }));
  const summary = active.map(row => {
    const current = balances.get(row.id) ?? 0;
    return {equipmentName:row.name, type:row.kind, current, capacity:inventoryNumber(row.capacity),
      available:row.capacity === null ? '' : row.capacity - current};
  });
  const starts = active.map(row => ({
    equipmentName:row.name, type:row.kind, startDate:row.start_date || '',
    elapsedDays:row.start_date ? Math.round((Date.parse(today) - Date.parse(row.start_date)) / 86400000) : ''
  }));
  const recentEntries = movements.map(row => {
    const place = byId.get(row.equipment_id);
    return {rowNumber:row.id, rawDate:row.recorded_on, date:dateLabel(row.recorded_on), equipmentName:place.name,
      type:place.kind, inbound:row.inbound, outbound:row.outbound, registeredAt:row.recorded_at};
  });
  const recentTemperatures = temperature.map(row => {
    const place = byId.get(row.equipment_id);
    return {rowNumber:row.id, rawDate:row.recorded_on, date:dateLabel(row.recorded_on), equipmentName:place.name,
      type:place.kind, morning:inventoryNumber(row.morning), noon:inventoryNumber(row.noon),
      evening:inventoryNumber(row.evening), morningHumidity:inventoryNumber(row.morning_humidity),
      noonHumidity:inventoryNumber(row.noon_humidity), eveningHumidity:inventoryNumber(row.evening_humidity),
      updatedAt:row.updated_at};
  });
  const inventoryMonths = dryingMonths(records);
  return {today, equipment:equipmentSettings, equipmentSettings, summary, recentEntries,
    operation:{today, starts, recentTemperatures}, inventoryMonths,
    inventoryTable:dryingInventory(records, appState.inventoryMonth || inventoryMonths[0].value)};
}
