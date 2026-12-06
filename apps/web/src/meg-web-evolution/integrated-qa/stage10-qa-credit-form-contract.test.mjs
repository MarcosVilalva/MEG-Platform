import test from 'node:test';
import assert from 'node:assert/strict';
import {toQaCreditPurchase,submitCreditWithConfirmation} from './stage10-qa-credit-form-contract.ts';
const draft={description:' Synthetic purchase ',notes:' Note ',categoryId:'cat',creditCardId:'card',modality:'credit',
 accountId:'',paymentMethodId:'',requestedStatus:'planned',date:'2026-12-05',amountInput:'100.00',
 installmentsInput:'3',firstInstallmentDate:''};
const catalogs={categories:[{id:'cat',name:'Mercado',active:true}],creditCards:[{id:'card',name:'Card',active:true}],
 accounts:[],paymentMethods:[]};
const input=toQaCreditPurchase(draft,catalogs,'workspace');
test('credit conversion only carries canonical card fields',()=>{
 assert.deepEqual(input,{workspaceId:'workspace',cardId:'card',categoryId:'cat',description:'Synthetic purchase',
 notes:'Note',purchaseDate:'2026-12-05',amountDecimal:'100.00',installments:3});
});
test('reject incompatible financial scopes, invalid amount/date, unknown catalog',()=>{
 for(const patch of [{modality:'cash'},{requestedStatus:'paid'},{accountId:'bank'},{paymentMethodId:'PIX'},
 {firstInstallmentDate:'2027-01-01'},{amountInput:'-1.00'},{amountInput:'0.00'},{amountInput:'1.001'},
 {amountInput:'999999999999999.99'},{date:'2026-02-30'},{installmentsInput:'49'},{installmentsInput:'0'},
 {creditCardId:'unknown'},{categoryId:'unknown'},{description:'x'},{notes:'x'.repeat(1001)}]){
  assert.throws(()=>toQaCreditPurchase({...draft,...patch},catalogs,'workspace'),/CREDIT_FORM/);
 }
});
test('duplicate and limit need distinct confirmations, same financial fields',async()=>{
 const calls=[],prompts=[];
 const result=await submitCreditWithConfirmation(input,async p=>{
  calls.push(p);return calls.length===1?{phase:'rejected',code:'POSSIBLE_DUPLICATE'}:
   calls.length===2?{phase:'rejected',code:'CARD_LIMIT_CONFIRMATION_REQUIRED'}:{phase:'confirmed',purchaseId:'p'};
 },(code)=>{prompts.push(code);return true;},()=>true);
 assert.equal(result.phase,'confirmed');
 assert.deepEqual(prompts,['POSSIBLE_DUPLICATE','CARD_LIMIT_CONFIRMATION_REQUIRED']);
 assert.deepEqual(calls,[input,{...input,allowDuplicate:true},{...input,allowDuplicate:true,allowOverLimit:true}]);
});
test('cancel or ambiguous response never retries',async()=>{
 for(const result of [{phase:'pending',reason:'lost'},{phase:'blocked',reason:'unknown'},
 {phase:'rejected',code:'CARD_LIMIT_EXCEEDED'},{phase:'rejected',code:'POSSIBLE_DUPLICATE'}]){
  let calls=0;
  assert.deepEqual(await submitCreditWithConfirmation(input,async()=>{calls++;return result;},()=>false,()=>true),result);
  assert.equal(calls,1);
 }
});
test('context change after confirmation blocks new POST',async()=>{
 let active=true,calls=0;
 const result=await submitCreditWithConfirmation(input,async()=>{calls++;return {phase:'rejected',code:'POSSIBLE_DUPLICATE'};},
 ()=>{active=false;return true;},()=>active);
 assert.equal(result.phase,'rejected');assert.equal(calls,1);
});
test('pre-supplied exceptions ignored and repeated rejection cannot loop',async()=>{
 const calls=[];let prompts=0;
 await submitCreditWithConfirmation({...input,allowDuplicate:true,allowOverLimit:true},async p=>{
  calls.push(p);return {phase:'rejected',code:'POSSIBLE_DUPLICATE'};
 },()=>{prompts++;return true;},()=>true);
 assert.deepEqual(calls,[input,{...input,allowDuplicate:true}]);assert.equal(prompts,1);
});
