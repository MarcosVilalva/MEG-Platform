import test from 'node:test';
import assert from 'node:assert/strict';
import {submitArchiveLocked,pendingArchive} from './stage10-qa-archive-contract.ts';
import {submitIncomeEditLocked,pendingIncomeEdit} from './stage10-qa-income-edit-contract.ts';
import {submitQaBenefitEditLocked,recoverQaBenefitEditLocked,isQaBenefitEditReservation} from './stage10-qa-benefit-durable-edit.ts';
import {submitQaCardEditLocked,recoverQaCardEditLocked,isQaCardEditReservation} from './stage10-qa-credit-durable-edit.ts';
import {recoverQaDurableEditLocked} from './stage10-qa-durable-edit.ts';
import {buildEditReadbackIdentity} from './stage10-qa-edit-readback-contract.ts';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation.ts';
const user='u',key=qaEditReservationKey(user),workspaceId='w',expectedUpdatedAt='2026-12-06T10:00:00.000Z';
const operationId='12345678-1234-4234-8234-123456789012';
const archive={workspaceId,expectedUpdatedAt,expectedRevision:3,operationId};
const income={...archive,description:'Synthetic income',notes:'',date:'2026-12-06',status:'paid',amount:12.34,accountId:'bank',categoryId:'income',paymentMethodId:'pix'};
const benefit={workspaceId,eventId:'food',expectedUpdatedAt,accountId:'benefit',paymentMethodId:'verocard'};
const fields={description:'Synthetic food',date:'2026-12-06',amountDecimal:'12.34',categoryId:'food-category',notes:''};
const card={workspaceId,purchaseId:'purchase',targetId:'installment',kind:'installment',expectedSnapshot:'a'.repeat(64)};
function fixture(){
 const map=new Map(),counts={submit:0,lookup:0};
 const ports={storage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},sessionMatches:()=>true,
  submit:async()=>{counts.submit++;throw Error('lost ACK');},lookup:async()=>{counts.lookup++;return {status:'pending'};}};
 return {map,counts,ports};
}
test('pending archive blocks real entry points for income, card and benefit; foreign recovery cannot release it',async()=>{
 const {map,counts,ports:p}=fixture();
 await assert.rejects(()=>submitArchiveLocked(p,user,'expense',archive));
 const raw=map.get(key);assert.ok(raw);assert.equal(pendingArchive(p.storage,user),true);
 assert.equal(pendingIncomeEdit(p.storage,user),false);
 assert.equal(isQaBenefitEditReservation(p.storage,user),false);
 assert.equal(isQaCardEditReservation(p.storage,user),false);
 await assert.rejects(()=>submitIncomeEditLocked(p,user,'income',income));
 assert.equal((await submitQaBenefitEditLocked(p,user,benefit,fields,operationId)).phase,'blocked');
 assert.equal((await submitQaCardEditLocked(p,user,card,{amountDecimal:'40.01'},operationId)).phase,'blocked');
 const prior={...counts};
 assert.equal((await recoverQaBenefitEditLocked(p,user)).phase,'blocked');
 assert.equal((await recoverQaCardEditLocked(p,user)).phase,'blocked');
 assert.deepEqual(counts,prior);assert.equal(counts.submit,1);assert.equal(map.get(key),raw);
 const identity=await buildEditReadbackIdentity('expense',archive,{kind:'archive',legacyTransactionId:'expense',workspaceId});
 const found={status:'found',workspaceId,eventId:'expense',operationId,requestHash:identity.requestHash,revision:4,archivedAt:'2026-12-06T10:00:00.001Z'};
 assert.equal(await recoverQaDurableEditLocked(p.storage,user,()=>true,async()=>found),'confirmed');
 assert.equal(map.size,0);assert.equal(counts.submit,1);
 await assert.rejects(()=>submitIncomeEditLocked(p,user,'income',income));
 assert.equal(pendingIncomeEdit(p.storage,user),true);assert.equal(counts.submit,2);
});
test('pending benefit blocks archive and income; generic recovery cannot even query it',async()=>{
 const {map,counts,ports:p}=fixture();
 assert.equal((await submitQaBenefitEditLocked(p,user,benefit,fields,operationId)).phase,'pending');
 const raw=map.get(key);assert.ok(isQaBenefitEditReservation(p.storage,user));
 await assert.rejects(()=>submitArchiveLocked(p,user,'expense',archive));
 await assert.rejects(()=>submitIncomeEditLocked(p,user,'income',income));
 assert.equal((await submitQaCardEditLocked(p,user,card,{amountDecimal:'40.01'},operationId)).phase,'blocked');
 assert.equal(await recoverQaDurableEditLocked(p.storage,user,()=>true,async()=>{assert.fail('foreign readback');}),'blocked');
 assert.equal(counts.submit,1);assert.equal(map.get(key),raw);
 const i=JSON.parse(raw);
 const answer={status:'found',operationId,workspaceId,eventId:'food',requestHash:i.requestHash,date:fields.date,updatedAt:'2026-12-06T10:00:00.001Z'};
 assert.equal((await recoverQaBenefitEditLocked({...p,lookup:async()=>answer},user)).phase,'confirmed');
 assert.equal(map.size,0);assert.equal(counts.submit,1);
});
