import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBenefitEdit,benefitEditIdentity,validateBenefitEditSnapshot} from './stage10-qa-benefit-edit-contract.ts';
import {submitQaBenefitEditLocked,recoverQaBenefitEditLocked} from './stage10-qa-benefit-durable-edit.ts';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation.ts';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key.ts';
const target={workspaceId:'w',eventId:'e',expectedUpdatedAt:'2026-12-06T10:00:00.000Z',accountId:'benefit',paymentMethodId:'v'};
const fields={description:'Synthetic food',date:'2026-12-06',amountDecimal:'12.34',categoryId:'c',notes:'Private note'};
const operationId='12345678-1234-4234-8234-123456789012',user='u',key=qaEditReservationKey(user);
const identity=await benefitEditIdentity(target.eventId,normalizeBenefitEdit(target,fields));
function fixture(){
 const map=new Map();let sends=0,active=true;
 const p={storage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},
  sessionMatches:()=>active,submit:async()=>{sends++;throw Error('lost');},lookup:async()=>({status:'pending'})};
 return {map,p,sends:()=>sends,session:v=>{active=v;}};
}
const found={status:'found',operationId,workspaceId:'w',eventId:'e',requestHash:identity.requestHash,date:fields.date,updatedAt:'2026-12-06T10:00:00.001Z'};
test('strict snapshot and scope',()=>{
 const snapshot={...target,...fields,type:'expense',status:'paid'};
 assert.deepEqual(validateBenefitEditSnapshot(snapshot,'w','e',target),snapshot);
 for(const f of [{amountDecimal:'-1.00'},{date:'2026-02-30'},{amountDecimal:'1.001'},{accountId:'bank'},{status:'planned'}])
 assert.throws(()=>normalizeBenefitEdit(target,{...fields,...f}));
 assert.throws(()=>validateBenefitEditSnapshot({...snapshot,status:'planned'},'w','e',target));
});
test('lost ACK preserves metadata; exact GET clears without second PATCH',async()=>{
 const f=fixture();
 assert.equal((await submitQaBenefitEditLocked(f.p,user,target,fields,operationId)).phase,'pending');
 const raw=f.map.get(key);assert.ok(raw&&!raw.includes(fields.notes)&&!raw.includes(fields.amountDecimal));
 assert.equal((await submitQaBenefitEditLocked(f.p,user,target,fields,operationId)).phase,'blocked');
 f.p.lookup=async()=>found;assert.equal((await recoverQaBenefitEditLocked(f.p,user)).phase,'confirmed');assert.equal(f.sends(),1);assert.equal(f.map.size,0);
});
test('mismatched receipt and session cannot clear reservation',async()=>{
 const f=fixture();await submitQaBenefitEditLocked(f.p,user,target,fields,operationId);
 for(const bad of [{eventId:'wrong'},{requestHash:'0'.repeat(64)},{updatedAt:target.expectedUpdatedAt},{operationId:'wrong'}]){
  f.p.lookup=async()=>({...found,...bad});assert.equal((await recoverQaBenefitEditLocked(f.p,user)).phase,'blocked');assert.ok(f.map.has(key));
 }
 f.p.lookup=async()=>{f.session(false);return found;};assert.equal((await recoverQaBenefitEditLocked(f.p,user)).phase,'blocked');assert.ok(f.map.has(key));
});
test('shared reservation and storage failure block before mutation',async()=>{
 for(const k of [key,qaCreateReservationKey(user)]){
  const f=fixture();f.map.set(k,'corrupt or other domain');assert.equal((await submitQaBenefitEditLocked(f.p,user,target,fields,operationId)).phase,'blocked');assert.equal(f.sends(),0);
 }
 const f=fixture();f.p.storage.setItem=()=>{throw Error('quota');};assert.equal((await submitQaBenefitEditLocked(f.p,user,target,fields,operationId)).phase,'blocked');assert.equal(f.sends(),0);
});
test('only exact precommit rejection releases reservation',async()=>{
 for(const exact of [true,false]){
  const f=fixture();f.p.submit=async()=>{throw {status:409,disposition:'rejected-before-commit',operationId,workspaceId:'w',eventId:'e',requestHash:exact?identity.requestHash:'wrong',code:'FINANCIAL_EVENT_STALE_VERSION'};};
  assert.equal((await submitQaBenefitEditLocked(f.p,user,target,fields,operationId)).phase,exact?'rejected':'pending');assert.equal(f.map.has(key),!exact);
 }
});
