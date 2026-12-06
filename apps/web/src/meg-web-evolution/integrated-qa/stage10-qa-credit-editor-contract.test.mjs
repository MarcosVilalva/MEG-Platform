import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCardEditSnapshot,cardEditDraft,buildCardEditRequest,submitCardEditWithConfirmation} from './stage10-qa-credit-editor-contract.ts';
const select={purchaseId:'p',installmentId:'e2'};
const entry=(id,number)=>({id,number,amountDecimal:'50.00',partialPaidDecimal:'0.00',statementMonth:'2027-01',dueDate:'2027-02-05',status:'open',paidAt:null,createdAt:'2026-12-05T12:00:00Z',editable:true});
const sample={protocol:'card-edit-snapshot-v1',workspaceId:'ws',snapshot:'a'.repeat(64),purchase:{id:'p',cardId:'c',cardName:'Card A',cardActive:true,categoryId:'cat',categoryActive:true,categoryType:'expense',description:'Purchase',notes:'Note',purchaseDate:'2026-12-05',totalDecimal:'100.00',installments:2,updatedAt:'2026-12-05T12:00:00Z',closingDay:25,dueDay:5,editable:true,entries:[entry('e1',1),entry('e2',2)]}};
const catalogs={categories:[{id:'cat',active:true},{id:'new-cat',active:true}],creditCards:[{id:'c',active:true},{id:'new-card',active:true}],accounts:[],paymentMethods:[]};
const snapshot=()=>validateCardEditSnapshot(structuredClone(sample),'ws',select);
test('snapshot exact purchase and selected installment, refuses unknown target or workspace',()=>{
 assert.equal(snapshot().purchase.entries[1].id,'e2');
 for(const change of [{workspaceId:'other'},{snapshot:'bad'},{purchase:{...sample.purchase,id:'other'}},{purchase:{...sample.purchase,entries:[entry('e1',1),entry('e1',2)]}},{purchase:{...sample.purchase,installments:3}}]){
  assert.throws(()=>validateCardEditSnapshot({...sample,...change},'ws',select),/CARD_EDIT_SNAPSHOT/);
 }
 assert.throws(()=>validateCardEditSnapshot(sample,'ws',{...select,installmentId:'unknown'}),/CARD_EDIT_SNAPSHOT/);
});
test('purchase mode writes changed metadata only, never amount or installments',()=>{
 const s=snapshot(),d=cardEditDraft(s,select);
 assert.equal(buildCardEditRequest(s,select,'purchase',d,catalogs),null);
 const r=buildCardEditRequest(s,select,'purchase',{...d,description:'Changed',cardId:'new-card',purchaseDate:'2026-12-26'},catalogs);
 assert.deepEqual(r.changes,{description:'Changed',cardId:'new-card',purchaseDate:'2026-12-26'});
 assert.deepEqual(r.target,{workspaceId:'ws',purchaseId:'p',targetId:'p',kind:'purchase',expectedSnapshot:s.snapshot});
 assert.throws(()=>buildCardEditRequest(s,select,'purchase',{...d,amountInput:'60,00'},catalogs),/WRONG_SCOPE/);
 assert.throws(()=>buildCardEditRequest(s,select,'purchase',{...d,categoryId:'foreign'},catalogs),/CATALOG/);
});
test('single installment uses exact decimal and invoice month; no total calculated',()=>{
 const s=snapshot(),d=cardEditDraft(s,select);
 const r=buildCardEditRequest(s,select,'installment',{...d,amountInput:'42,01',statementMonth:'2027-03'},catalogs);
 assert.deepEqual(r.changes,{amountDecimal:'42.01',statementMonth:'2027-03'});
 assert.equal(r.target.targetId,'e2');
 assert.throws(()=>buildCardEditRequest(s,select,'installment',{...d,description:'Changed'},catalogs),/WRONG_SCOPE/);
 for(const amountInput of ['0,00','-1,00','1,001','1.000,00'])assert.throws(()=>buildCardEditRequest(s,select,'installment',{...d,amountInput},catalogs),/INVALID_FIELDS/);
});
test('paid or partially paid entries and locked purchase cannot be submitted, open sibling can',()=>{
 const s=structuredClone(sample);
 s.purchase.entries[0]={...s.purchase.entries[0],partialPaidDecimal:'10.00',editable:false};
 s.purchase.editable=false;
 const safe=validateCardEditSnapshot(s,'ws',select),d=cardEditDraft(safe,select);
 assert.throws(()=>buildCardEditRequest(safe,select,'purchase',{...d,notes:'Edit'},catalogs),/SCOPE_LOCKED/);
 assert.equal(buildCardEditRequest(safe,select,'installment',{...d,amountInput:'55,00'},catalogs).target.targetId,'e2');
 assert.throws(()=>buildCardEditRequest(safe,{purchaseId:'p',installmentId:'e1'},'installment',cardEditDraft(safe,{purchaseId:'p',installmentId:'e1'}),catalogs),/SCOPE_LOCKED/);
 s.purchase.entries[0].editable=true;
 assert.throws(()=>validateCardEditSnapshot(s,'ws',select),/INVALID_ENTRY/);
});
test('limit retry requires explicit consent, immutable payload, valid context',async()=>{
 const s=snapshot(),d=cardEditDraft(s,select),r=buildCardEditRequest(s,select,'installment',{...d,amountInput:'55,00'},catalogs);
 const calls=[];
 const result=await submitCardEditWithConfirmation(r,async(t,c)=>{calls.push({t,c});return calls.length===1?{phase:'rejected',code:'CARD_LIMIT_CONFIRMATION_REQUIRED'}:{phase:'confirmed'};},()=>true,()=>true);
 assert.equal(result.phase,'confirmed');assert.equal(calls.length,2);
 assert.deepEqual(calls[1].c,{...r.changes,allowOverLimit:true});
 assert.deepEqual(calls[0].t,calls[1].t);
});
test('no retry on ambiguous result, hard block, denied consent or changed context',async()=>{
 const s=snapshot(),d=cardEditDraft(s,select),r=buildCardEditRequest(s,select,'installment',{...d,amountInput:'55,00'},catalogs);
 for(const result of [{phase:'pending',reason:'lost'},{phase:'blocked',reason:'bad'},{phase:'rejected',code:'CARD_LIMIT_EXCEEDED'},{phase:'rejected',code:'CARD_LIMIT_CONFIRMATION_REQUIRED'}]){
  let sends=0;
  assert.deepEqual(await submitCardEditWithConfirmation(r,async()=>{sends++;return result;},()=>false,()=>true),result);
  assert.equal(sends,1);
 }
 let current=true,sends=0;
 await submitCardEditWithConfirmation(r,async()=>{sends++;return {phase:'rejected',code:'CARD_LIMIT_CONFIRMATION_REQUIRED'};},()=>{current=false;return true;},()=>current);
 assert.equal(sends,1);
});

test('historical credits and mixed-sign purchases are read-only, not ordinary expense edits',()=>{
 for(const amounts of [['-50.00','-50.00','-100.00'],['50.00','-10.00','40.00'],['50.00','0.00','50.00']]){
  const raw=structuredClone(sample);
  raw.purchase.totalDecimal=amounts[2];
  raw.purchase.entries.forEach((e,i)=>{e.amountDecimal=amounts[i];e.editable=false;});
  raw.purchase.editable=false;
  const s=validateCardEditSnapshot(raw,'ws',select),d=cardEditDraft(s,select);
  for(const scope of ['purchase','installment'])assert.throws(()=>buildCardEditRequest(s,select,scope,{...d,amountInput:'20,00'},catalogs),/SCOPE_LOCKED/);
  const malformed=structuredClone(raw);malformed.purchase.entries[0].editable=true;
  assert.throws(()=>validateCardEditSnapshot(malformed,'ws',select),/INVALID_ENTRY/);
 }
});
