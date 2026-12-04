import assert from 'node:assert/strict';
import test from 'node:test';
import {quantity,remaining,esc,orderNumber,orderAmounts,packedQuantity,formatPackedQuantity,productTextKey,productCaseCount,productNameKey} from '../model.js';

test('product names ignore count suffixes while preserving the actual product quantity and qualifiers',()=>{
  assert.equal(productNameKey('にんにく2Lサイズ 1玉'),productNameKey('ニンニク２Ｌサイズ（１玉入）'));
  assert.equal(productNameKey('にんにく２玉入り'),productNameKey('にんにく2玉'));
  assert.equal(productNameKey('1カップ入り 黒にんにく'),productNameKey('1かっぷ 黒にんにく'));
  assert.notEqual(productNameKey('にんにく1玉入'),productNameKey('にんにく2玉入'));
  assert.notEqual(productNameKey('根付きにんにく1玉入'),productNameKey('にんにく1玉'));
});

test('product matching folds kana and reads clear case counts across packaging descriptions',()=>{
  assert.equal(productTextKey('黒ニンニク（５００Ｇ）'),productTextKey('黒にんにく500g'));
  for(const form of ['12個入り','500g×12袋','0.5ｋｇ x 12袋','12袋×500グラム','1ケース 12個入り',
    '12袋(300g)','100g 12袋','2L×12個','8p×12ネット','1000ml×12本']){
    assert.equal(productCaseCount(form),12);
  }
  for(const form of ['12～24個','500g','12p×10ネット、12p×5ネット','化粧箱','24500g']){
    assert.equal(productCaseCount(form),null);
  }
  assert.equal(productCaseCount('500g×24袋'),24);
});
test('quantities, escaping and balances keep business values exact',()=>{
  assert.equal(quantity('１，２３４．５６７'),1234.567);
  for(const v of ['','0','-1','0.0001','Infinity','NaN'])assert.throws(()=>quantity(v));
  assert.equal(remaining({quantity:'0.3',shipped_quantity:'0.1'}),0.2);
  assert.equal(esc('<script>"&'), '&lt;script&gt;&quot;&amp;');
  assert.equal(orderNumber(1),'J-000001');
});
test('pack totals are exact with full-width input, fractions and large quantities',()=>{
  assert.equal(packedQuantity('２',24),48000n);
  assert.equal(formatPackedQuantity(packedQuantity('１，０００．２５',24)),'24,006');
  assert.equal(formatPackedQuantity(packedQuantity('0.123',12)+packedQuantity('0.5',1)),'1.976');
  assert.equal(formatPackedQuantity(packedQuantity('99999999999.999',999999)),'99,999,899,999,999,000.001');
  for(const [value,pack] of [['2',null],['2',0],['2',1.5],['2','24'],['',24],['0',24],['1.2345',24]]){
    assert.equal(packedQuantity(value,pack),null);
  }
});
test('case quantities and loose pieces use their own units',()=>{
  assert.deepEqual(orderAmounts('２','３'),{quantity:2,loose_quantity:3});
  assert.deepEqual(orderAmounts('','６'),{quantity:0,loose_quantity:6});
  assert.equal(formatPackedQuantity(packedQuantity('２',18,'３')),'39');
  assert.equal(formatPackedQuantity(packedQuantity('0',null,'３')),'3');
  assert.equal(packedQuantity('2',null,'3'),null);
  for(const loose of ['-1','1.5','100000000000'])assert.throws(()=>orderAmounts('2',loose),/バラ/);
  assert.throws(()=>orderAmounts('',''),/数量/);
});
