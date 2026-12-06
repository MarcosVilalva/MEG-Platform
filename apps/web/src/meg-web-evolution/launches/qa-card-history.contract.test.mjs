import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCardHistory} from './qa-card-history-contract.ts';
const workspace='synthetic-workspace';
const bounds={start:'2027-01-01',end:'2027-01-31'};
const item={
 id:'installment:part-1',source:'card-installment',purchaseId:'purchase-1',installmentId:'part-1',
 cardId:'card-1',cardName:'Synthetic card',cardActive:true,categoryId:'category-1',categoryName:'Synthetic category',
 description:'Synthetic purchase',notes:'Synthetic notes',purchaseDate:'2026-11-26',dueDate:'2027-01-05',
 statementMonth:'2026-12',competence:'2027-01',installmentNo:1,installmentQty:3,
 amountDecimal:'33.34',signedAmountDecimal:'-33.34',remainingDecimal:'33.34',
 sourceStatus:'open',displayStatus:'pending',monetaryMovement:false,
};
const response={kind:'complete',protocol:'card-installment-history-v1',consistency:'repeatable-read',
 workspaceId:workspace,period:bounds,basis:'due-date',monetarySummaryScope:'financial-events-only',total:1,items:[item]};
test('due-date period and statement month remain distinct; typed row is not a monetary event',()=>{
 assert.deepEqual(validateCardHistory(response,workspace,bounds),[item]);
 assert.deepEqual(validateCardHistory({...response,total:0,items:[]},workspace,bounds),[]);
 assert.deepEqual(validateCardHistory({...response,period:{start:null,end:null}},workspace,null),[item]);
});
test('reject incomplete, mismatched or blocked snapshots without exposing partial rows',()=>{
 for(const patch of [{kind:'blocked'},{kind:'limit-exceeded'},{total:2},{consistency:'unknown'},
 {workspaceId:'other'},{period:{start:'2026-11-01',end:'2026-11-30'}},{basis:'purchase-date'},
 {monetarySummaryScope:'mixed'},{total:2,items:[item,item]}]){
  assert.throws(()=>validateCardHistory({...response,...patch},workspace,bounds),/CARD_HISTORY/);
 }
});
test('reject invalid or out-of-scope rows',()=>{
 for(const patch of [{source:'financial-event'},{monetaryMovement:true},{id:'event-id'},
 {dueDate:'2027-02-05'},{dueDate:'2027-02-30'},{purchaseDate:'2026-02-30'},
 {competence:'2026-12'},{statementMonth:'2026-13'},{amountDecimal:'1.001'},{signedAmountDecimal:'NaN'},
 {installmentNo:4},{cardId:''},{displayStatus:'unknown'}]){
  assert.throws(()=>validateCardHistory({...response,items:[{...item,...patch}]},workspace,bounds),/CARD_HISTORY/);
 }
});
test('partial and paid rows keep the original installment value; inactive cards remain readable',()=>{
 const partial={...item,remainingDecimal:'23.34',displayStatus:'partial'};
 const paid={...item,remainingDecimal:'0.00',sourceStatus:'paid',displayStatus:'paid',cardActive:false};
 for(const row of [partial,paid])assert.deepEqual(validateCardHistory({...response,items:[row]},workspace,bounds),[row]);
});
