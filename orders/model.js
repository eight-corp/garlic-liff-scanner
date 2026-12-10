export const departments={dry:'乾燥にんにく',black:'黒にんにく',processed:'にんにく加工品',unclassified:'未分類'};
export const statuses={draft:'注文入力',pending:'事務確認待ち',returned:'差戻し',confirmed:'作業前',working:'作業中',partly_ready:'一部出荷準備完了',ready:'出荷準備完了',partial:'一部出荷',shipped:'出荷済み',cancelled:'取消'};
export const workStatuses={unstarted:'作業前',working:'作業中',ready:'出荷準備完了'};
export const eventNames={created:'注文作成',saved:'注文変更',amended:'注文変更',submitted:'事務確認依頼',approved:'注文確定',returned:'差戻し',cancelled:'注文取消',progress:'進捗更新',schedule:'出荷日・着日変更',shipped:'出荷登録',shipment_voided:'出荷取消',shipment_corrected:'出荷数量訂正'};
export const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const number=value=>Number(value??0).toLocaleString('ja-JP',{maximumFractionDigits:3});
export const remaining=item=>Math.round((Number(item.quantity)-Number(item.shipped_quantity??0))*1000)/1000;
export const remainingLoose=item=>Number(item.loose_quantity??0)-Number(item.shipped_loose_quantity??0);
export const orderNumber=value=>'J-'+String(value).padStart(6,'0');
export function matchesOrderChoice(query,fields){
  const normalize=value=>String(value??'').normalize('NFKC').toLowerCase();
  const text=fields.map(normalize).join(' ');
  return normalize(query).trim().split(/\s+/).every(term=>text.includes(term));
}
export const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
export const date=value=>value?String(value).slice(0,10).replaceAll('-','/'):'—';
export const time=(value,timeZone)=>value?new Date(value).toLocaleString('ja-JP',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
export function quantity(value){const text=String(value).normalize('NFKC').replaceAll(',','').trim();if(!/^\d+(\.\d{1,3})?$/.test(text)||Number(text)<=0||Number(text)>99999999999.999)throw new Error('数量は0より大きい数値（小数3桁まで）で入力してください。');return Number(text);}
export function orderAmounts(caseValue,looseValue,{allowZero=false}={}){
  const cases=String(caseValue??'').normalize('NFKC').replaceAll(',','').trim();
  const loose=String(looseValue??'').normalize('NFKC').replaceAll(',','').trim();
  const caseCount=/^(?:0+(?:\.0{1,3})?)?$/.test(cases)?0:quantity(cases);
  if(!/^\d*$/.test(loose)||Number(loose)>99999999999)throw new Error('バラは0以上の整数で入力してください。');
  const looseCount=Number(loose);
  if(!allowZero&&caseCount===0&&looseCount===0)throw new Error('ケース数またはバラの数量を入力してください。');
  return {quantity:caseCount,loose_quantity:looseCount};
}
export function packedQuantity(value,packSize,looseValue=0){
  try{
    const {quantity:cases,loose_quantity:loose}=orderAmounts(value,looseValue);
    if(cases===0)return BigInt(loose)*1000n;
    if(!Number.isSafeInteger(packSize)||packSize<1)return null;
    return BigInt(Math.round(cases*1000))*BigInt(packSize)+BigInt(loose)*1000n;
  }catch{return null;}
}
export function formatPackedQuantity(thousandths){
  const whole=(thousandths/1000n).toLocaleString('ja-JP');
  const fraction=String(thousandths%1000n).padStart(3,'0').replace(/0+$/,'');
  return fraction?whole+'.'+fraction:whole;
}
export function productTextKey(value){
  return String(value??'').normalize('NFKC').toLowerCase().replace(/[\s()[\]{}【】「」『』〈〉《》〔〕]/g,'')
    .replace(/[ァ-ヶヽヾ]/g,kana=>String.fromCharCode(kana.charCodeAt(0)-0x60));
}

const packageUnit='(?:個|袋|本|ぱっく|ねっと|枚|箱|p|玉|片|かっぷ|せっと)';
const countedProduct=new RegExp(`([0-9]+${packageUnit})(?:入り(?!口)|入(?!り|口))`,'g');

export function productNameKey(value){
  return productTextKey(value).replace(countedProduct,'$1');
}

const measure='[0-9]+(?:\\.[0-9]+)?(?:kg|mg|ml|cc|g|l|きろぐらむ|みりぐらむ|ぐらむ|みりりっとる|りっとる)';
const measurement=new RegExp(`^${measure}$`);
const packageCount=new RegExp(`^[0-9]{1,6}${packageUnit}$`);
const countSuffix='(?:入り?|けーす)?';
const countValue=`([0-9]{1,6})${packageUnit}?${countSuffix}`;
const caseCount=new RegExp(`^${countValue}$`);
const measuredCaseCount=new RegExp(`^(?:${measure}${countValue}|([0-9]{1,6})${packageUnit}${countSuffix}${measure})$`);

export function productCaseCount(format){
  const parts=productTextKey(format).replace(/^1けーす[:：]?/,'').split(/[×x*]/);
  let [countPart,other]=parts;
  if(parts.length===2){
    if(measurement.test(other))[countPart,other]=[other,countPart];
    if(!measurement.test(countPart)&&!packageCount.test(countPart))return null;
    countPart=other;
  }else if(parts.length===1){
    const measured=measuredCaseCount.exec(countPart);
    if(measured)return Number(measured[1]??measured[2])||null;
  }else return null;
  return Number(caseCount.exec(countPart)?.[1])||null;
}
