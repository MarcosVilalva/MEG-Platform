import test from 'node:test';
import assert from 'node:assert/strict';
import {submitQaCardEditLocked,recoverQaCardEditLocked,qaCardEditRequestHash,isQaCardEditReservation} from './stage10-qa-credit-durable-edit.ts';
import {qaEditReservationKey,withQaCreationLocks} from './stage10-qa-mutation-reservation.ts';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key.ts';
const user='qa-synthetic',key=qaEditReservationKey(user),operationId='01010101-0101-4101-8101-010101010101';
const target={workspaceId:'workspace',purchaseId:'purchase',targetId:'installment',kind:'installment',expectedSnapshot:'a'.repeat(64)};
const changes={amountDecimal:'40.01',statementMonth:'2027-02'};
function memory(){const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};}
const answer=i=>({status:'found',operationId:i.operationId,workspaceId:i.workspaceId,purchaseId:i.purchaseId,targetId:i.targetId,
 kind:i.kind,expectedSnapshot:i.expectedSnapshot,requestHash:i.requestHash,afterSnapshot:'b'.repeat(64)});
const ack=()=>({id:target.targetId,qaEdit:{...target,actorId:user,afterSnapshot:'b'.repeat(64)}});
test('reservation exists before PATCH, no financial payload stored, GET required even on ACK',async()=>{
 const storage=memory();let patches=0,reads=0;
 const result=await submitQaCardEditLocked({storage,sessionMatches:()=>true,submit:async(t,p)=>{
  patches++;assert.equal(t.targetId,target.targetId);assert.equal(p.amountDecimal,'40.01');
  const raw=storage.getItem(key);assert.ok(raw&&!raw.includes('40.01')&&!raw.includes('2027-02'));
  assert.ok(isQaCardEditReservation(storage,user));return ack();
 },lookup:async i=>{reads++;assert.equal(i.afterSnapshot,'b'.repeat(64));return answer(i);}},user,target,changes,operationId);
 assert.equal(result.phase,'confirmed');assert.equal(patches,1);assert.equal(reads,1);assert.equal(storage.getItem(key),null);
});
test('lost ACK and failed GET: preserve reservation, new edits blocked, reload GET only',async()=>{
 const storage=memory();let patches=0;
 const ports={storage,sessionMatches:()=>true,submit:async()=>{patches++;throw Error('lost ACK');},lookup:async()=>{throw Error('offline');}};
 assert.equal((await submitQaCardEditLocked(ports,user,target,changes,operationId)).phase,'pending');
 const raw=storage.getItem(key);
 assert.equal((await submitQaCardEditLocked(ports,user,target,{amountDecimal:'41.01'},operationId)).phase,'blocked');
 assert.equal(storage.getItem(key),raw);
 assert.equal((await recoverQaCardEditLocked({...ports,lookup:async i=>answer(i)},user)).phase,'confirmed');
 assert.equal(patches,1);assert.equal(storage.getItem(key),null);
});
test('conflicting receipt, missing receipt, ACK mismatch, session change retain reservation',async()=>{
 for(const alter of [r=>({...r,requestHash:'c'.repeat(64)}),r=>({...r,targetId:'other'}),r=>({...r,afterSnapshot:'d'.repeat(64)}),()=>({status:'pending'})]){
  const storage=memory();
  const result=await submitQaCardEditLocked({storage,sessionMatches:()=>true,submit:async()=>ack(),lookup:async i=>alter(answer(i))},user,target,changes,operationId);
  assert.ok(['pending','blocked'].includes(result.phase));assert.ok(storage.getItem(key));
 }
 const storage=memory();let active=true;
 assert.equal((await submitQaCardEditLocked({storage,sessionMatches:()=>active,submit:async()=>{active=false;return ack();},lookup:async i=>answer(i)},user,target,changes,operationId)).phase,'blocked');
 assert.ok(storage.getItem(key));
});
test('only matching precommit rejection releases key; unknown or reused identity remains pending',async()=>{
 const requestHash=await qaCardEditRequestHash(user,target,changes);
 const rejection={status:409,code:'QA_CARD_EDIT_STALE_SNAPSHOT',disposition:'rejected-before-commit',operationId,workspaceId:target.workspaceId,requestHash};
 for(const [error,expected] of [[rejection,'rejected'],[{...rejection,requestHash:'c'.repeat(64)},'pending'],[{...rejection,code:'OPERATION_ID_REUSED'},'pending']]){
  const storage=memory();
  assert.equal((await submitQaCardEditLocked({storage,sessionMatches:()=>true,submit:async()=>{throw error;},lookup:async()=>({status:'pending'})},user,target,changes,operationId)).phase,expected);
  assert.equal(storage.getItem(key)===null,expected==='rejected');
 }
});
test('other edit protocol, corrupt reservation, pending creation and storage failure stop PATCH',async()=>{
 for(const [k,v] of [[key,'corrupt'],[key,JSON.stringify({protocol:'meg-stage10-qa-edit-durable-v1'})],[qaCreateReservationKey(user),'pending']]){
  const storage=memory();storage.setItem(k,v);let patches=0;
  assert.equal((await submitQaCardEditLocked({storage,sessionMatches:()=>true,submit:async()=>{patches++;},lookup:async()=>({})},user,target,changes,operationId)).phase,'blocked');
  assert.equal(patches,0);assert.equal(storage.getItem(k),v);
 }
 const storage={...memory(),setItem(){}};
 assert.equal((await submitQaCardEditLocked({storage,sessionMatches:()=>true,submit:async()=>{throw Error('must not send');},lookup:async()=>({})},user,target,changes,operationId)).phase,'blocked');
});
test('hash binds actor, scope and normalized payload; incompatible changes rejected before reservation',async()=>{
 const original=await qaCardEditRequestHash(user,target,changes);
 assert.notEqual(original,await qaCardEditRequestHash('other',target,changes));
 assert.notEqual(original,await qaCardEditRequestHash(user,target,{...changes,amountDecimal:'41.01'}));
 for(const bad of [{amountDecimal:'0.001'},{description:'not installment'},{statementMonth:'2027-13'},{allowOverLimit:true}]){
  await assert.rejects(qaCardEditRequestHash(user,target,bad),/QA_CARD_EDIT/);
 }
});
test('shared creation lock order and exact existing edit storage key',async()=>{
 const calls=[];
 const locks={request:async(key,opts,fn)=>{calls.push(key);return fn();}};
 assert.equal(await withQaCreationLocks(locks,user,async()=>42),42);
 assert.deepEqual(calls,[qaCreateReservationKey(user),key]);
 assert.equal(key,'meg-stage10-qa-edit-durable-v1:'+user);
});
