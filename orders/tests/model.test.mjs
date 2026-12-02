import assert from 'node:assert/strict';
import test from 'node:test';
import {quantity,remaining,esc,orderNumber,packedQuantity,formatPackedQuantity,productTextKey,productCaseKey} from '../model.js';

test('product matching folds kana and omits repeated measures from simple case counts',()=>{
  assert.equal(productTextKey('黒ニンニク（５００Ｇ）'),productTextKey('黒にんにく500g'));
  const name='黒ニンニク500g';
  const simple=productCaseKey(name,'12個入り');
  assert.deepEqual(simple,{key:'count:12',count:12});
  for(const form of ['500g×12袋','0.5ｋｇ x 12袋','12袋×500グラム','1ケース 12個入り']){
    assert.deepEqual(productCaseKey(name,form),simple);
  }
  for(const form of ['300g×12袋','500g×24袋','12P×12ネット','12～24個','500g']){
    assert.notEqual(productCaseKey(name,form).key,simple.key);
  }
  assert.equal(productCaseKey('ニンニク2Lサイズ','2L×12個').count,null);
  assert.equal(productCaseKey('ソース1ℓ','1000ml×12本').count,12);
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
