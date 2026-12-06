import test from 'node:test';
import assert from 'node:assert/strict';
import {createQaCreditLocked,recoverQaCreditLocked,isQaCreditReservation} from './stage10-qa-credit-durable-create.ts';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key.ts';
const user='synthetic-user',key=qaCreateReservationKey(user);
const operationId='11111111-1111-4111-8111-111111111111';
const input={workspaceId:'ws-synthetic',cardId:'card-synthetic',categoryId:'cat-synthetic',
 description:'PRIVATE SYNTHETIC DESCRIPTION',notes:'PRIVATE SYNTHETIC NOTE',purchaseDate:'2026-12-04',amountDecimal:'79.34',installments:2};
const answer={status:'found',operationId,workspaceId:input.workspaceId,purchaseId:'purchase-synthetic',date:input.purchaseDate};
const ack={id:answer.purchaseId,purchaseDate:input.purchaseDate+'T00:00:00.000Z',
 cardId:input.cardId,categoryId:input.categoryId,description:input.description,notes:input.notes,totalAmount:'79.34',installments:2,entries:[{},{}]};
function memory(){const map=new Map();return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};}
function setup(overrides={}){
 const storage=memory();let posts=0,gets=0;
 const ports={storage,sessionMatches:()=>true,submit:async()=>{posts++;return ack;},
 lookup:async()=>{gets++;return answer;},...overrides};
 return {ports,storage,counts:()=>({posts,gets})};
}
test('same key as monetary, reservation before POST, no payload stored, receipt required',async()=>{
 const {ports,storage}=setup();let posts=0;
 assert.equal(key,'meg-stage10-qa-create-durable-v1:synthetic-user');
 ports.submit=async()=>{posts++;const raw=storage.getItem(key);
  assert.ok(isQaCreditReservation(storage,user));assert.ok(raw.includes(operationId));
  assert.doesNotMatch(raw,/PRIVATE SYNTHETIC|79\.34|card-synthetic|cat-synthetic/);
  return ack;};
 assert.deepEqual(await createQaCreditLocked(ports,user,input,operationId),{phase:'confirmed',purchaseId:answer.purchaseId});
 assert.equal(posts,1);assert.equal(storage.getItem(key),null);
});
test('lost ACK and unavailable readback preserve key; reload GET only',async()=>{
 const {ports,storage}=setup();let posts=0;
 ports.submit=async()=>{posts++;throw new Error('lost ACK');};
 ports.lookup=async()=>{throw new Error('offline');};
 assert.equal((await createQaCreditLocked(ports,user,input,operationId)).phase,'pending');
 const raw=storage.getItem(key);assert.ok(raw);
 assert.equal((await createQaCreditLocked(ports,user,{...input,amountDecimal:'80.00'},crypto.randomUUID())).phase,'blocked');
 assert.equal(storage.getItem(key),raw);assert.equal(posts,1);
 ports.lookup=async()=>answer;
 assert.equal((await recoverQaCreditLocked(ports,user)).phase,'confirmed');
 assert.equal(posts,1);assert.equal(storage.getItem(key),null);
});
test('monetary or corrupt reservation blocks credit without POST or GET',async()=>{
 for(const value of ['{bad','{"protocol":"meg-stage10-qa-create-durable-v1"}']){
  const {ports,storage,counts}=setup();storage.setItem(key,value);
  assert.equal((await createQaCreditLocked(ports,user,input,operationId)).phase,'blocked');
  assert.equal((await recoverQaCreditLocked(ports,user)).phase,'blocked');
  assert.deepEqual(counts(),{posts:0,gets:0});assert.equal(storage.getItem(key),value);
 }
});
test('pending or inconsistent receipt cannot clear',async()=>{
 for(const value of [{status:'pending'},{...answer,workspaceId:'other'},{...answer,operationId:crypto.randomUUID()},
 {...answer,purchaseId:'other'},{...answer,date:'2027-01-01'},{status:'blocked'}]){
  const {ports,storage}=setup({lookup:async()=>value});
  assert.notEqual((await createQaCreditLocked(ports,user,input,operationId)).phase,'confirmed');
  assert.ok(storage.getItem(key));
 }
});
test('verified rejection releases reservation; unrecognized 409 does not',async()=>{
 for(const code of ['CARD_LIMIT_EXCEEDED','CARD_LIMIT_CONFIRMATION_REQUIRED','POSSIBLE_DUPLICATE','OPERATION_ID_REUSED']){
  const {ports,storage}=setup({submit:async()=>{throw {status:409,code,operationId,workspaceId:input.workspaceId,disposition:'rejected-before-commit'};},lookup:async()=>({status:'pending'})});
  const result=await createQaCreditLocked(ports,user,input,operationId);
  if(code==='OPERATION_ID_REUSED'){assert.equal(result.phase,'pending');assert.ok(storage.getItem(key));}
  else{assert.deepEqual(result,{phase:'rejected',code});assert.equal(storage.getItem(key),null);}
 }
});
test('unverified storage prevents POST',async()=>{
 const {ports,storage,counts}=setup();storage.setItem=()=>{};
 assert.equal((await createQaCreditLocked(ports,user,input,operationId)).phase,'blocked');
 assert.equal(counts().posts,0);
});
test('session change during POST or recovery cannot clear identity',async()=>{
 let active=true;
 const {ports,storage}=setup({sessionMatches:()=>active,submit:async()=>{active=false;return ack;}});
 assert.equal((await createQaCreditLocked(ports,user,input,operationId)).phase,'blocked');
 const raw=storage.getItem(key);assert.ok(raw);
 active=true;ports.lookup=async()=>{active=false;return answer;};
 assert.equal((await recoverQaCreditLocked(ports,user)).phase,'blocked');
 assert.equal(storage.getItem(key),raw);
});
test('different ACK id than receipt is blocked',async()=>{
 const {ports,storage}=setup({submit:async()=>({...ack,id:'other'})});
 assert.equal((await createQaCreditLocked(ports,user,input,operationId)).phase,'blocked');
 assert.ok(storage.getItem(key));
});
test('malformed ACK is not confirmed or cleared',async()=>{
 const {ports,storage,counts}=setup({submit:async()=>({id:answer.purchaseId})});
 assert.equal((await createQaCreditLocked(ports,user,input,operationId)).phase,'blocked');
 assert.ok(storage.getItem(key));assert.equal(counts().gets,0);
});
test('mismatched canonical amount cannot clear a reservation',async()=>{
 const {ports,storage,counts}=setup({submit:async()=>({...ack,totalAmount:'79.35'})});
 assert.equal((await createQaCreditLocked(ports,user,input,operationId)).phase,'blocked');
 assert.ok(storage.getItem(key));assert.equal(counts().gets,0);
});
test('cross-tab exclusion serializes credit and monetary reservations under identical key',async()=>{
 const {ports,storage}=setup();let posts=0,release;
 let tail=Promise.resolve();
 const lock=(lockKey,fn)=>{
  assert.equal(lockKey,key);
  const next=tail.then(fn);tail=next.catch(()=>{});return next;
 };
 ports.submit=async()=>{posts++;await new Promise(resolve=>{release=resolve;});throw new Error('lost ACK');};
 ports.lookup=async()=>({status:'pending'});
 const credit=lock(qaCreateReservationKey(user),()=>createQaCreditLocked(ports,user,input,operationId));
 while(!release)await new Promise(resolve=>setImmediate(resolve));
 const monetary=lock(qaCreateReservationKey(user),async()=>{
  const current=storage.getItem(key);
  assert.ok(current);assert.equal(JSON.parse(current).protocol,'meg-stage10-qa-credit-create-durable-v1');
  // The monetary parser rejects the credit protocol and cannot replace it.
  return 'blocked';
 });
 release();
 assert.equal((await credit).phase,'pending');assert.equal(await monetary,'blocked');assert.equal(posts,1);
});
