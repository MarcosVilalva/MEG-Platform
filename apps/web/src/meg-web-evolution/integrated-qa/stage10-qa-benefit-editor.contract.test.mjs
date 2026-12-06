import test from 'node:test';
import assert from 'node:assert/strict';
import {eligibleBenefitEdit,benefitEditorDraft,benefitEditorRequest} from './stage10-qa-benefit-editor-contract.ts';
const binding={workspaceId:'w',accountId:'a',paymentMethodId:'m'};
const catalogs={accounts:[{id:'a',name:'Benefício',kind:'benefit',active:true}],paymentMethods:[{id:'m',name:'VEROCARD',kind:'benefit',active:true}],categories:[{id:'c',active:true,name:'Mercado'},{id:'c2',active:true,name:'Restaurante'}]};
const event={id:'e',type:'expense',status:'paid',legacyTransactionId:null,amount:'75.01',signedAmount:'-75.01',accountId:'a',paymentMethodId:'m',categoryId:'c'};
const snapshot={...binding,eventId:'e',expectedUpdatedAt:'2026-12-06T12:00:00.000Z',type:'expense',status:'paid',description:'Mercado',notes:'',categoryId:'c',date:'2026-12-05',amountDecimal:'75.01'};
test('only canonical paid benefit consumption with exact binding is eligible',()=>{
 assert.equal(eligibleBenefitEdit(event,binding,catalogs),true);
 for(const patch of [{type:'income'},{status:'planned'},{legacyTransactionId:'legacy'},{legacyTransactionId:undefined},{accountId:'bank'},{paymentMethodId:'pix'},{categoryId:'missing'}])
  assert.equal(eligibleBenefitEdit({...event,...patch},binding,catalogs),false);
 assert.equal(eligibleBenefitEdit(event,null,catalogs),false);
});
test('positive, inconsistent, missing or tagged reversal is never an editable benefit consumption',()=>{
 for(const patch of [{signedAmount:'75.01'},{signedAmount:'-75.00'},{signedAmount:undefined},{amount:'0'},{amount:'Infinity'},{sourcePayload:{kind:'meg-stage10-qa-benefit-reversal-v1',sourceEventId:'original'}}])
  assert.equal(eligibleBenefitEdit({...event,...patch},binding,catalogs),false);
});
test('snapshot maps to locked draft; preserves version and canonical identity',()=>{
 const d=benefitEditorDraft(snapshot);
 assert.equal(d.modality,'benefit');assert.equal(d.requestedStatus,'paid');assert.equal(d.amountInput,'75.01');
 const r=benefitEditorRequest(snapshot,{...d,amountInput:'60.01',date:'2026-12-04',categoryId:'c2',notes:'changed'},catalogs,binding);
 assert.deepEqual(r,{target:{...binding,eventId:'e',expectedUpdatedAt:snapshot.expectedUpdatedAt},changes:{description:'Mercado',date:'2026-12-04',amountDecimal:'60.01',categoryId:'c2',notes:'changed'}});
});
test('no-op or cross-domain mutation cannot become PATCH',()=>{
 const d=benefitEditorDraft(snapshot);
 assert.throws(()=>benefitEditorRequest(snapshot,d,catalogs,binding),/NO_CHANGES/);
 for(const patch of [{modality:'cash'},{requestedStatus:'planned'},{accountId:'bank'},{paymentMethodId:'pix'},{installmentsInput:'2'},{creditCardId:'card'},{firstInstallmentDate:'2026-12-06'},{amountInput:'-1.00'},{categoryId:'inactive'}])
  assert.throws(()=>benefitEditorRequest(snapshot,{...d,description:'Changed',...patch},catalogs,binding));
 assert.throws(()=>benefitEditorRequest(snapshot,{...d,description:'Changed'},catalogs,{...binding,workspaceId:'other'}));
});
