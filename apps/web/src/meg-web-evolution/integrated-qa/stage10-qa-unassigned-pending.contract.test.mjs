import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {toQaMonetaryExpense,pendingAccountGuidance} from './stage10-qa-monetary-create.ts';
import {eligibleQaArchive} from './stage10-qa-archive-contract.ts';
const catalogs={categories:[{id:'c',name:'Mercado',active:true},{id:'f',name:'Aluguel',group:'FIXO',active:true}],accounts:[{id:'a',name:'Banco',active:true,kind:'monetary'}],paymentMethods:[{id:'m',name:'PIX',kind:'ordinary',active:true}]};
const draft={description:'Teste sint\u00e9tico',categoryId:'c',accountId:'',paymentMethodId:'m',date:'2026-12-15',amountInput:'10.01',requestedStatus:'planned',modality:'cash',creditCardId:'',installmentsInput:'1',firstInstallmentDate:'',notes:''};
test('new planned expense may omit account, but paid, FIXO, negative or invalid account cannot',()=>{
 assert.equal(Object.hasOwn(toQaMonetaryExpense(draft,catalogs),'accountId'),false);
 assert.equal(toQaMonetaryExpense({...draft,accountId:'a'},catalogs).accountId,'a');
 for(const changes of [{requestedStatus:'paid'},{categoryId:'f'},{accountId:'foreign'},{amountInput:'-10.01'}])assert.throws(()=>toQaMonetaryExpense({...draft,...changes},catalogs));
 assert.equal(pendingAccountGuidance({name:'Aluguel',group:' fixo '}),true);
 assert.equal(pendingAccountGuidance({name:'Mercado'}),false);
});
test('unassigned pending archive requires the exact QA source and null account',()=>{
 const e={id:'e',legacyTransactionId:'e',sourcePayload:{id:'e',__megStage10QaSource:'web-monetary-create-v1',financialAccountId:null},type:'expense',status:'planned',amount:'10.01',signedAmount:'-10.01',updatedAt:'2026-12-06T00:00:00.000Z',accountId:null,account:null,paymentMethod:{name:'PIX'}};
 assert.equal(eligibleQaArchive(e),true);
 for(const changes of [{status:'paid'},{accountId:'unknown'},{sourcePayload:{}},{legacyTransactionId:'legacy'},{paymentMethod:{name:'VEROCARD'}},{signedAmount:'10.01'}])assert.equal(eligibleQaArchive({...e,...changes}),false);
});
test('form explains FIXO before reservation and exposes existing notes',()=>{
 const form=readFileSync(new URL('../stage10/ExpenseForm.tsx',import.meta.url),'utf8');
 assert.match(form,/validPayment&&!pendingFixedConflict/);
 assert.match(form,/pendingAccountGuidance\(categories.find/);
 assert.match(form,/Boolean\(initialDraft\?\.notes\)/);
 assert.match(form,/aria-controls=\{formId\+'notes'\}/);
});
