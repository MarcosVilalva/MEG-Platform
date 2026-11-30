import test from 'node:test';
import assert from 'node:assert/strict';
import {
 brlFromCanonicalDecimal,brlFromPasted,brlFormatted,brlSignedDecimal,
 brlDigit,EMPTY_BRL_INPUT,
} from './brl-money-mask.ts';

const cases=[
 ['650','650.00','650,00'],
 ['650.00','650.00','650,00'],
 ['650.50','650.50','650,50'],
 ['650.5','650.50','650,50'],
 ['1','1.00','1,00'],
 ['1.2','1.20','1,20'],
 ['0.01','0.01','0,01'],
 ['0.10','0.10','0,10'],
 ['0.1','0.10','0,10'],
 ['1000','1000.00','1.000,00'],
 ['1000.10','1000.10','1.000,10'],
 ['99999999999.99','99999999999.99','99.999.999.999,99'],
];
for(const [fromApi,canon,display] of cases){
 test('G699 amount API->edit '+fromApi,()=>{
  const state=brlFromCanonicalDecimal(fromApi);
  assert.ok(state);
  assert.equal(brlSignedDecimal(state),canon);
  assert.equal(brlFormatted(state),display);
  // The form hydrates the initial monetary state by reading decimal text
  // via brlFromPasted. This must be a fixed-point round trip.
  assert.equal(brlSignedDecimal(brlFromPasted(canon)),canon);
 });
}
for(const bad of ['0','0.00','0.0','0.000','1.234','-650.00','650,00','1e2','Infinity','NaN','', ' 650.00','100000000000.00']){
 test('G699 invalid canonical amount rejected '+JSON.stringify(bad),()=>assert.equal(brlFromCanonicalDecimal(bad),null));
}
test('G699 digits entered by user still mean cents',()=>{
 let state=EMPTY_BRL_INPUT;
 for(const d of '65000')state=brlDigit(state,d);
 assert.equal(brlFormatted(state),'650,00');
 assert.equal(brlSignedDecimal(state),'650.00');
});
test('G699 input mask still formats pasted user text as cents',()=>{
 assert.equal(brlFormatted(brlFromPasted('650')),'6,50');
 assert.equal(brlFormatted(brlFromPasted('650,00')),'650,00');
});
