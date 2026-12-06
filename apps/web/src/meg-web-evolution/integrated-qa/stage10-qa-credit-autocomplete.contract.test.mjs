import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCreditSuggestions,mergeExpenseSuggestions,creditSuggestionPatch} from './stage10-qa-credit-autocomplete-contract.ts';
const item={purchaseId:'p1',description:'Farmácia São José',categoryId:'cat',categoryName:'Saúde',cardId:'card',cardName:'Cartão A'};
const response={kind:'complete',protocol:'card-purchase-autocomplete-v1',consistency:'repeatable-read',workspaceId:'ws',query:'farmacia',total:1,items:[item]};
const suggestions=()=>validateCreditSuggestions(response,'ws','farmacia');
test('accent-insensitive match; exact allowed identity fields, no date amount or notes',()=>{
 const [s]=suggestions();
 assert.equal(s.source,'card-purchase');assert.equal(s.sourceEventId,'purchase:p1');assert.equal(s.creditCardId,'card');
 assert.equal(s.paymentMethodId,null);assert.equal(s.accountId,null);
 assert.ok(!('amount' in s)&&!('date' in s)&&!('notes' in s));
});
test('blocked, incomplete, mismatched or excessive results fail closed',()=>{
 for(const patch of [{kind:'blocked'},{kind:'limit-exceeded'},{workspaceId:'other'},{query:'other'},{total:2},{consistency:'unknown'},{items:Array(6).fill(item),total:6}]){
  assert.throws(()=>validateCreditSuggestions({...response,...patch},'ws','farmacia'),/CREDIT_AUTOCOMPLETE/);
 }
});
test('duplicate signatures and IDs, invalid fields, unrelated query and monetary fields rejected',()=>{
 for(const rows of [[item,item],[item,{...item,purchaseId:'p2'}],[{...item,cardId:''}],[{...item,description:'Other'}],[{...item,totalAmount:'10.00'}]]){
  assert.throws(()=>validateCreditSuggestions({...response,items:rows,total:rows.length},'ws','farmacia'),/CREDIT_AUTOCOMPLETE/);
 }
});
test('same description for different cards remains distinguishable',()=>{
 const rows=[item,{...item,purchaseId:'p2',cardId:'other',cardName:'Cartão B'}];
 assert.equal(validateCreditSuggestions({...response,items:rows,total:2},'ws','farmacia').length,2);
});
test('selection preserves entered date, amount and notes, clears incompatible banking fields, resets installments',()=>{
 const draft={date:'2026-12-05',amountInput:'19.99',notes:'current note',accountId:'bank',paymentMethodId:'pix',installmentsInput:'4',firstInstallmentDate:'2027-01-01'};
 const catalogs={creditCards:[{id:'card',active:true}],categories:[{id:'cat',active:true}],accounts:[],paymentMethods:[]};
 const patch=creditSuggestionPatch(suggestions()[0],catalogs);
 assert.ok(patch);assert.deepEqual({...draft,...patch},{...draft,description:item.description,categoryId:'cat',creditCardId:'card',modality:'credit',requestedStatus:'planned',accountId:'',paymentMethodId:'',installmentsInput:'1',firstInstallmentDate:''});
 assert.equal(creditSuggestionPatch(suggestions()[0],{...catalogs,creditCards:[]}),null);
 assert.equal(creditSuggestionPatch(suggestions()[0],{...catalogs,categories:[{id:'cat',active:false}]}),null);
});
test('interleave domains without modifying monetary suggestions; preference follows modality',()=>{
 const events=[{sourceEventId:'e1'},{sourceEventId:'e2'},{sourceEventId:'e3'}];
 const credit=suggestions();
 assert.deepEqual(mergeExpenseSuggestions(events,credit,false).map(x=>x.sourceEventId),['e1','purchase:p1','e2','e3']);
 assert.deepEqual(mergeExpenseSuggestions(events,credit,true).map(x=>x.sourceEventId),['purchase:p1','e1','e2','e3']);
 assert.deepEqual(mergeExpenseSuggestions(events,[],false),events);
});
