import { productCaseCount, productTextKey, statuses } from './model.js?v=20261209-status-labels';

const statusOrder=Object.keys(statuses).filter(status=>status!=='cancelled');
const collator=new Intl.Collator('ja',{numeric:true});
const weightPattern=/(\d+(?:\.\d+)?)(kg|g)(?![a-z])/g;
const bulbPattern=/(\d+)玉/g;
const weightRange=/\d(?:[~〜–−-]|から)\d+(?:\.\d+)?(?:kg|g)(?![a-z])/;
const bulbRange=/\d(?:[~〜–−-]|から)\d+玉/;
const productText=value=>productTextKey(value).replace(/\d{1,3}(?:,\d{3})+(?!\d)/g,text=>text.replaceAll(',',''));
const nestedCasePattern=/^(\d+)(?:p|ぱっく|袋|個|玉)[×x*](\d+)(?:ねっと|袋|箱|けーす)(?:入り?)?$/;
const weightedCasePattern=/^(\d+(?:\.\d+)?)(kg|g)[×x*](\d+)(?:ねっと|袋|箱|個|p|ぱっく)(?:入り?)?$/;
const multipackPattern=/^(\d+)(?:ぱっく|袋|個)(?:せっと)/;
const positive=value=>Number.isFinite(Number(value))&&Number(value)>0?Number(value):null;
const grams=(amount,unit)=>Number(amount)*(unit==='kg'?1000:1);
const weightLabel=value=>value>=1000?String(value/1000)+'kg':String(value)+'g';

function onlyValue(matches){
  const unique=[...new Set(matches)];
  return unique.length===1?positive(unique[0]):null;
}
function explicitWeight(text,packSize){
  if(weightRange.test(text))return null;
  const values=[];
  for(const match of text.matchAll(weightPattern)){
    const tail=text.slice(match.index+match[0].length);
    const multipack=multipackPattern.exec(tail.replace(/^[×x*]/,''));
    const looseLayout=/^[×x*](\d+)(?:袋|ねっと|個|p|ぱっく)/.exec(tail);
    if(looseLayout&&!multipack&&packSize!==Number(looseLayout[1]))return null;
    values.push(grams(match[1],match[2])*(multipack?Number(multipack[1]):1));
  }
  return onlyValue(values);
}
function explicitBulbs(text){
  if(bulbRange.test(text))return null;
  return onlyValue([...text.matchAll(bulbPattern)].map(match=>Number(match[1])));
}

function conversion(line){
  const name=productText(line.name);
  const spec=productText(line.specification);
  const packaging=productText(line.case_format).replace(/^1けーす[:：]?/,'');
  const packSize=positive(line.pack_size)??productCaseCount(packaging);
  const nested=nestedCasePattern.exec(packaging);
  let innerFactor=1;
  if(nested){
    const inner=Number(nested[1]),outer=Number(nested[2]);
    innerFactor=packSize===outer?inner:packSize===inner*outer?1:null;
  }

  const perPackageWeight=explicitWeight(spec,packSize)??explicitWeight(name,packSize);
  const weightedCase=weightedCasePattern.exec(packaging);
  const weightFromCase=weightedCase&&packSize===Number(weightedCase[3])?grams(weightedCase[1],weightedCase[2]):null;
  const inferredWeight=weightFromCase??(innerFactor!==null&&perPackageWeight!==null?perPackageWeight*innerFactor:null);
  const originalBulbs=explicitBulbs(spec)??explicitBulbs(name);
  const inferredBulbs=innerFactor!==null&&originalBulbs!==null?originalBulbs*innerFactor:null;

  const size=/^(?:[2-9]?l|s{1,2}|m)$/.test(spec)?spec:/(?:[2-9]?l|s{1,2}|m)(?=さいず|かっぷ)/.exec(spec)?.[0]
    ??/(?:[2-9]?l|s{1,2}|m)(?=さいず|かっぷ)/.exec(name)?.[0];
  const grade=/(?:ab|[abc])(?:級)?品/.exec(spec+' '+name)?.[0].toUpperCase();
  const cleanSpec=String(line.specification??'').trim();
  const weight=positive(line.grams_per_unit)??inferredWeight;
  const bulbs=positive(line.bulbs_per_unit)??inferredBulbs;
  const label=(line.category==='dry'&&size?[grade,size.toUpperCase()].filter(Boolean).join(' '):null)
    ??(perPackageWeight!==null?weightLabel(perPackageWeight):null)
    ??(weight!==null?weightLabel(weight):null)
    ??(cleanSpec||'規格未設定');

  const cases=Number(line.cases),loose=Number(line.loose);
  const units=cases===0?loose:packSize===null?null:cases*packSize+loose;
  const totalGrams=units===null||weight===null?null:units*weight;
  const totalBulbs=units===null||bulbs===null?null:units*bulbs;
  const configuredUnit=String(line.measure_unit??'').trim();
  const measureId=line.measure_unit_id??configuredUnit;
  const isWeight=['g','kg'].includes(measureId)||['g','kg'].includes(configuredUnit.normalize('NFKC').toLowerCase());
  const measureUnit=isWeight?'kg':configuredUnit;
  const measure=isWeight?(totalGrams===null?null:totalGrams/1000):measureId==='玉'?totalBulbs:units;
  return {label,units,grams:totalGrams,bulbs:totalBulbs,measureUnit,measure};
}

const emptyCell=()=>({lines:0,grams:0,units:0,bulbs:0,missingWeight:0,missingUnits:0,missingBulbs:0});
function addCell(cell,amount){
  cell.lines++;
  if(amount.grams===null)cell.missingWeight++;else cell.grams+=amount.grams;
  if(amount.units===null)cell.missingUnits++;else cell.units+=amount.units;
  if(amount.bulbs===null)cell.missingBulbs++;else cell.bulbs+=amount.bulbs;
  if(amount.measureUnit){
    cell.measures??={};
    if(!Object.hasOwn(cell.measures,amount.measureUnit)){
      cell.measures={...cell.measures,[amount.measureUnit]:{value:0,missing:0,lines:0}};
    }
    const total=cell.measures[amount.measureUnit];
    total.lines++;
    if(amount.measure===null)total.missing++;else total.value+=amount.measure;
  }else cell.missingMeasureUnit=(cell.missingMeasureUnit??0)+1;
}
function addRow(row,status,amount){
  if(!row.statuses[status])row.statuses[status]=emptyCell();
  addCell(row.statuses[status],amount);
  addCell(row.total,amount);
}
const newRow=label=>({label,statuses:{},total:emptyCell()});

export function summarizeDailyShipping(lines){
  const categories=new Map();
  const seenStatuses=new Set();
  for(const line of lines){
    if(!line.category||!statusOrder.includes(line.status))continue;
    if(!categories.has(line.category))categories.set(line.category,{total:newRow('合計'),rows:new Map()});
    const amount=conversion(line);
    const category=categories.get(line.category);
    if(!category.rows.has(amount.label))category.rows.set(amount.label,newRow(amount.label));
    addRow(category.rows.get(amount.label),line.status,amount);
    addRow(category.total,line.status,amount);
    seenStatuses.add(line.status);
  }
  for(const category of categories.values()){
    category.rows=[...category.rows.values()].sort((a,b)=>collator.compare(a.label,b.label));
  }
  return {categories:Object.fromEntries(categories),statuses:statusOrder.filter(status=>seenStatuses.has(status))};
}
