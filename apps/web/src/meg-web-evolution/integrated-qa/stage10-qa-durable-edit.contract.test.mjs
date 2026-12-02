import test from 'node:test';
import assert from 'node:assert/strict';
import {runQaDurableEditLocked,withQaDurableEdit,pendingQaEditForUser} from './stage10-qa-durable-edit.ts';
import {stage10QaEditNeedsReadback} from './stage10-qa-edit-ack-policy.ts';
const intent={userId:'qa-fake',eventId:'event-fake',operationId:'operation-fake',payloadFingerprint:'a'.repeat(64)};
const key='meg-stage10-qa-edit-durable-v1:qa-fake';
const needsReadback=error=>stage10QaEditNeedsReadback(error,true);
const session=()=>true;
function memory(){
 const entries=new Map();
 return {getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v),removeItem:k=>entries.delete(k)};
}
test('reserva verificada antes de submeter e ACK libera registro',async()=>{
 const storage=memory();
 let calls=0;
 const result=await runQaDurableEditLocked(storage,intent,session,async()=>{
  calls++;assert.deepEqual(JSON.parse(storage.getItem(key)),{protocol:'meg-stage10-qa-edit-durable-v1',...intent});
  return {id:'event-fake',revision:2};
 },needsReadback);
 assert.equal(calls,1);assert.equal(result.revision,2);assert.equal(storage.getItem(key),null);
});
test('409, 408, 5xx e transporte conservam identidade e impedem novo envio',async()=>{
 for(const error of [{status:409},{status:408},{status:500},{status:503},new Error('network'),new Error('ACK inválido')]){
  const storage=memory();let calls=0;
  const attempt=runQaDurableEditLocked(storage,intent,session,async()=>{calls++;throw error;},needsReadback);
  await assert.rejects(attempt);
  const preserved=storage.getItem(key);
  assert.equal(JSON.parse(preserved).operationId,intent.operationId);
  for(const next of [intent,{...intent,operationId:'new'},{...intent,eventId:'other',operationId:'other'}]){
   await assert.rejects(runQaDurableEditLocked(storage,next,session,async()=>{calls++;},needsReadback),/PREVIOUS_OPERATION_UNCONFIRMED/);
   assert.equal(storage.getItem(key),preserved);
  }
  assert.equal(calls,1);
 }
});
test('4xx determinístico libera reserva conforme política existente',async()=>{
 for(const status of [400,401,403,404,422,429]){
  const storage=memory();
  await assert.rejects(runQaDurableEditLocked(storage,intent,session,async()=>{throw {status};},needsReadback));
  assert.equal(storage.getItem(key),null);
 }
});
test('registro inválido nunca sobrescrito',async()=>{
 const storage=memory();storage.setItem(key,'{corrompido');let calls=0;
 await assert.rejects(runQaDurableEditLocked(storage,intent,session,async()=>{calls++;},needsReadback),/PREVIOUS_OPERATION_UNCONFIRMED/);
 assert.equal(storage.getItem(key),'{corrompido');assert.equal(calls,0);
});
test('falha de armazenamento impede PATCH',async()=>{
 for(const storage of [{...memory(),setItem(){throw new Error('quota');}},{...memory(),setItem(){}}]){
  let calls=0;
  await assert.rejects(runQaDurableEditLocked(storage,intent,session,async()=>{calls++;},needsReadback));
  assert.equal(calls,0);
 }
});
test('sessão alterada após envio impede liberação',async()=>{
 const storage=memory();let active=true;
 await assert.rejects(runQaDurableEditLocked(storage,intent,()=>active,async()=>{active=false;return {};},needsReadback),/CONFIRMATION_IDENTITY_MISMATCH/);
 assert.equal(JSON.parse(storage.getItem(key)).operationId,intent.operationId);
});
test('confirmação não remove reserva alterada externamente',async()=>{
 const storage=memory();
 await assert.rejects(runQaDurableEditLocked(storage,intent,session,async()=>{storage.setItem(key,'outro');return {};},needsReadback),/CONFIRMATION_IDENTITY_MISMATCH/);
 assert.equal(storage.getItem(key),'outro');
});
test('identidade isolada por usuário',async()=>{
 const storage=memory();storage.setItem(key,'pending');
 await runQaDurableEditLocked(storage,{...intent,userId:'qa-other'},session,async()=>true,needsReadback);
 assert.equal(storage.getItem(key),'pending');
});
test('wrapper com lock serializado: segunda aba não envia após resposta inconclusiva',async()=>{
 const storage=memory();
 let chain=Promise.resolve(),calls=0,release;
 globalThis.window={localStorage:storage,navigator:{locks:{request(_key,_opts,fn){
  const result=chain.then(fn);chain=result.catch(()=>{});return result;
 }}}};
 const first=withQaDurableEdit('qa-fake','event-fake','operation-fake',{description:'synthetic-not-persisted',amount:650},session,async()=>{
  calls++;assert.equal(pendingQaEditForUser('qa-fake'),true);
  assert.doesNotMatch(storage.getItem(key),/synthetic-not-persisted|650/);
  await new Promise(resolve=>{release=resolve;});throw new Error('lost ACK');
 },needsReadback);
 while(!release)await new Promise(resolve=>setImmediate(resolve));
 const second=withQaDurableEdit('qa-fake','event-fake','other',{description:'changed'},session,async()=>{calls++;},needsReadback);
 release();
 await assert.rejects(first,/lost ACK/);
 await assert.rejects(second,/PREVIOUS_OPERATION_UNCONFIRMED/);
 assert.equal(calls,1);assert.equal(pendingQaEditForUser('qa-fake'),true);
 delete globalThis.window;
});
test('lock indisponível bloqueia sem solicitar escrita',async()=>{
 globalThis.window={localStorage:memory(),navigator:{}};let calls=0;
 await assert.rejects(withQaDurableEdit('qa-fake','event-fake','operation-fake',{},session,async()=>{calls++;},needsReadback),/DURABLE_LOCK_UNAVAILABLE/);
 assert.equal(calls,0);delete globalThis.window;
});
