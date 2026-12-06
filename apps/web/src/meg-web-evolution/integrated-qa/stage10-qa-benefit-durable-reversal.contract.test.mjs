import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeReversal,reversalIdentity,reversalReceiptPath} from './stage10-qa-benefit-reversal-contract.ts';
import {submitQaBenefitReversalLocked,recoverQaBenefitReversalLocked,isQaBenefitReversalReservation} from './stage10-qa-benefit-durable-reversal.ts';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation.ts';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key.ts';
import {recoverQaDurableEditLocked} from './stage10-qa-durable-edit.ts';
const user='actor',op='12345678-1234-4234-8234-123456789012',target={workspaceId:'ws',sourceEventId:'original',expectedUpdatedAt:'2026-12-02T10:00:00.000Z'},fields={date:'2026-12-06',amountDecimal:'30.01',reason:' Refund '};
const key=qaEditReservationKey(user);
const identity=await reversalIdentity(user,target.sourceEventId,normalizeReversal(target,fields));
const proof={status:'found',actorId:user,operationId:op,...identity,eventId:'return',ledgerId:'ledger',updatedAt:'2026-12-06T12:00:01.000Z',date:'2026-12-06T12:00:00.000Z'};
function fixture(){const m=new Map();return {m,storage:{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)},sessionMatches:()=>true};}
test('reversal reservation precedes POST, lost ACK survives reload, only exact GET releases it',async()=>{
 const p=fixture();let writes=0,lookups=0;
 const result=await submitQaBenefitReversalLocked({...p,submit:async(id,b)=>{writes++;assert.equal(id,target.sourceEventId);assert.equal(b.reason,'Refund');assert.ok(p.m.has(key));assert.ok(!p.m.get(key).includes('Refund'));throw Error('lost ACK');},lookup:async()=>{lookups++;throw Error('offline');}},user,target,fields,op);
 assert.equal(result.phase,'pending');assert.ok(isQaBenefitReversalReservation(p.storage,user));
 assert.equal((await submitQaBenefitReversalLocked({...p,submit:async()=>{writes++;},lookup:async()=>proof},user,target,fields,op)).phase,'blocked');
 assert.equal(await recoverQaDurableEditLocked(p.storage,user,p.sessionMatches,async()=>{throw Error('wrong protocol');}),'blocked');
 const restored=await recoverQaBenefitReversalLocked({...p,lookup:async(i)=>{lookups++;assert.equal(i.requestHash,identity.requestHash);assert.ok(reversalReceiptPath(i.operationId,i).includes('sourceEventId=original'));return proof;}},user);
 assert.deepEqual(restored,{phase:'confirmed',eventId:'return'});assert.equal(writes,1);assert.equal(lookups,2);assert.ok(!p.m.has(key));
});
test('mismatched receipts, session change and unknown rejection retain reservation',async()=>{
 for(const mismatch of [{actorId:'other'},{operationId:'other'},{sourceEventId:'other'},{requestHash:'bad'},{expectedUpdatedAt:'2026-12-01T00:00:00.000Z'},{eventId:'original'},{ledgerId:null}]){
  const p=fixture();const r=await submitQaBenefitReversalLocked({...p,submit:async()=>proof,lookup:async()=>({...proof,...mismatch})},user,target,fields,op);
  assert.equal(r.phase,'blocked');assert.ok(p.m.has(key));
 }
 const p=fixture();let session=true;
 const r=await submitQaBenefitReversalLocked({...p,sessionMatches:()=>session,submit:async()=>{session=false;return proof;},lookup:async()=>proof},user,target,fields,op);
 assert.equal(r.phase,'blocked');assert.ok(p.m.has(key));
});
test('exact precommit rejection clears identity, collision or incomplete proof never clears',async()=>{
 const rejection={status:409,disposition:'rejected-before-commit',operationId:op,actorId:user,...identity,code:'QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE'};
 for(const [patch,phase] of [[{},'rejected'],[{requestHash:'bad'},'pending'],[{code:'OPERATION_ID_REUSED'},'pending'],[{actorId:'other'},'pending']]){
  const p=fixture();const r=await submitQaBenefitReversalLocked({...p,submit:async()=>{throw {...rejection,...patch};},lookup:async()=>({status:'pending'})},user,target,fields,op);
  assert.equal(r.phase,phase);assert.equal(p.m.has(key),phase!=='rejected');
 }
});
test('existing create/edit reservations and invalid fields cannot dispatch POST',async()=>{
 for(const k of [qaCreateReservationKey(user),key]){
  const p=fixture();p.m.set(k,'reserved');assert.equal((await submitQaBenefitReversalLocked({...p,submit:async()=>{throw Error('unexpected');},lookup:async()=>proof},user,target,fields,op)).phase,'blocked');assert.equal(p.m.get(k),'reserved');
 }
 for(const patch of [{amountDecimal:'0.00'},{amountDecimal:'1.001'},{date:'2026-02-30'},{reason:' '},{amountDecimal:'-1.00'}])assert.throws(()=>normalizeReversal(target,{...fields,...patch}));
});
