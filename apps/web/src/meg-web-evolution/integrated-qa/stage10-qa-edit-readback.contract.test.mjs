import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildEditReadbackIdentity,editReadbackPath,editReadbackConfirmed} from './stage10-qa-edit-readback-contract.ts';
import {recoverQaDurableEditLocked,runQaDurableEditLocked} from './stage10-qa-durable-edit.ts';
import {verifyStage10EditReadback} from '../../../../api/src/modules/finance/stage10-qa-edit-readback-contract.ts';
const actorId='actor-qa',workspaceId='workspace-qa',ownerId='owner-qa',eventId='event-qa';
const operationId='a1111111-b222-4333-8444-c55555555555';
const oldDate='2026-11-28T10:00:00.000Z',updatedAt='2026-11-28T10:01:00.000Z';
const expectedRevision=9;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const req={operationId,description:'Teste sintético',notes:'notas',amount:12.34,date:'2026-11-28',status:'paid',
 accountId:'acct-qa',categoryId:'cat-qa',paymentMethodId:'method-qa',expectedRevision,expectedUpdatedAt:oldDate};
async function fixture(kind){
 const legacyTransactionId=kind==='monetary'?eventId:'legacy-qa';
 const request=kind==='monetary'?req:{operationId,description:' Teste sintético ',notes:' notas ',
  amount:12.34,expectedRevision,expectedUpdatedAt:oldDate};
 const identity=await buildEditReadbackIdentity(eventId,request,{kind,legacyTransactionId});
 const query={eventId,legacyTransactionId,requestHash:identity.requestHash,expectedRevision,expectedUpdatedAt:oldDate};
 const response={id:eventId,legacyTransactionId,revision:10,updatedAt};
 const event={id:eventId,legacyTransactionId,workspaceId,userId:ownerId,updatedAt:new Date(updatedAt),archivedAt:null,type:'expense'};
 const context={...(kind==='monetary'?{contract:'meg-stage10-qa-expense-edit-v1'}:{protocol:'stage10-historical-text-edit-v1'}),
  operationId,workspaceId,expectedRevision,resultingRevision:10};
 const metadata=JSON.stringify({schemaVersion:1,before:{...event,updatedAt:oldDate},after:{...event,updatedAt},context});
 const audit={userId:actorId,entity:'FinancialEvent',entityId:eventId,action:'FINANCIAL_EVENT_UPDATED',metadata};
 const receipt={workspaceId,operationId,requestHash:identity.requestHash,mutationType:kind==='monetary'?
  'STAGE10_QA_MONETARY_EDIT':'STAGE10_HISTORICAL_TEXT_EDIT_TEST',revision:10,response,expiresAt:new Date('2027-01-01T00:00:00Z')};
 const proof={kind,query,actorId,workspaceId,ownerId,operationId,receipt,event,audits:[audit],now:new Date('2026-12-03T00:00:00Z')};
 return {identity,proof,request};
}
test('hash monetário corresponde ao contrato canônico ordenado, sem operationId',async()=>{
 const {identity}=await fixture('monetary');
 assert.equal(identity.requestHash,hash({accountId:'acct-qa',amount:12.34,categoryId:'cat-qa',date:'2026-11-28',
 description:'Teste sintético',eventId,expectedRevision,expectedUpdatedAt:oldDate,notes:'notas',
 paymentMethodId:'method-qa',protocol:'meg-stage10-qa-expense-edit-v1',status:'paid'}));
});
test('hash histórico normaliza somente os campos definidos pelo writer',async()=>{
 const {identity}=await fixture('historical');
 assert.equal(identity.requestHash,hash({amount:12.34,description:'Teste sintético',eventId,expectedRevision,
 expectedUpdatedAt:oldDate,notes:'notas',protocol:'stage10-historical-text-edit-v1'}));
});
test('ambas as edições comprovadas liberam apenas a identidade exata',async()=>{
 for(const kind of ['monetary','historical']){
  const {identity,proof}=await fixture(kind);
  const answer=verifyStage10EditReadback(proof);
  assert.equal(answer.status,'found');
  assert.ok(editReadbackConfirmed(answer,eventId,operationId,identity));
  const path=editReadbackPath(eventId,operationId,identity);
  assert.ok(path.includes(kind==='monetary'?'stage10-qa-edit-operation':'stage10-historical-edit-operation'));
  assert.ok(!path.includes('Teste'));
 }
});
test('ausência e expiração nunca autorizam liberação',async()=>{
 const {proof}=await fixture('monetary');
 for(const receipt of [null,{...proof.receipt,expiresAt:proof.now}]){
  assert.equal(verifyStage10EditReadback({...proof,receipt}).status,'pending');
 }
});
test('prova de criação, hash, ator, workspace, revisão, evento e auditoria divergentes bloqueiam',async()=>{
 for(const kind of ['monetary','historical']){
  const {proof}=await fixture(kind);
  const a=proof.audits[0];
  for(const bad of [
    {...proof,receipt:{...proof.receipt,mutationType:'FINANCIAL_EVENT_CREATE'}},
    {...proof,receipt:{...proof.receipt,requestHash:'b'.repeat(64)}},
    {...proof,receipt:{...proof.receipt,revision:11}},
    {...proof,receipt:{...proof.receipt,workspaceId:'other'}},
    {...proof,actorId:'other'},
    {...proof,workspaceId:'other'},
    {...proof,query:{...proof.query,expectedRevision:8}},
    {...proof,query:{...proof.query,expectedUpdatedAt:updatedAt}},
    {...proof,event:null},
    {...proof,event:{...proof.event,id:'other'}},
    {...proof,event:{...proof.event,legacyTransactionId:'other'}},
    {...proof,event:{...proof.event,archivedAt:new Date()}},
    {...proof,event:{...proof.event,updatedAt:new Date('2026-12-01T00:00:00Z')}},
    {...proof,audits:[]},
    {...proof,audits:[a,a]},
    {...proof,audits:[{...a,metadata:'invalid'}]},
    {...proof,audits:[{...a,metadata:JSON.stringify({...JSON.parse(a.metadata),context:{operationId:'other'}})}]},
  ])assert.equal(verifyStage10EditReadback(bad).status,'blocked');
 }
});
const key='meg-stage10-qa-edit-durable-v1:'+actorId;
function memory(){const map=new Map();return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};}
async function reserve(kind){
 const {identity,proof}=await fixture(kind);
 const storage=memory();
 const intent={userId:actorId,eventId,operationId,payloadFingerprint:'a'.repeat(64),readback:identity};
 await assert.rejects(runQaDurableEditLocked(storage,intent,()=>true,async()=>{throw new Error('ACK lost');},()=>true));
 return {storage,identity,proof,original:storage.getItem(key)};
}
test('perda de ACK nos dois contratos: confirma por recibo e remove a reserva sem PATCH',async()=>{
 for(const kind of ['monetary','historical']){
  const {storage,proof}=await reserve(kind);
  let reads=0;
  const result=await recoverQaDurableEditLocked(storage,actorId,()=>true,async intent=>{
   reads++;assert.equal(intent.operationId,operationId);
   return verifyStage10EditReadback(proof);
  });
  assert.equal(reads,1);assert.equal(result,'confirmed');assert.equal(storage.getItem(key),null);
 }
});
test('resposta ausente, incorreta ou falha de transporte mantém reserva byte a byte',async()=>{
 const {storage,proof,original}=await reserve('monetary');
 for(const answer of [{status:'pending'}, {...verifyStage10EditReadback(proof),operationId:'other'},
  {...verifyStage10EditReadback(proof),revision:11}, {...verifyStage10EditReadback(proof),requestHash:'a'.repeat(64)},null]){
  const result=await recoverQaDurableEditLocked(storage,actorId,()=>true,async()=>answer);
  assert.ok(['pending','blocked'].includes(result));assert.equal(storage.getItem(key),original);
 }
 await assert.rejects(recoverQaDurableEditLocked(storage,actorId,()=>true,async()=>{throw new Error('transport');}));
 assert.equal(storage.getItem(key),original);
});
test('reserva antiga e registro corrompido não consultam nem liberam',async()=>{
 const storage=memory();
 for(const original of ['{corrompido',JSON.stringify({protocol:'meg-stage10-qa-edit-durable-v1',userId:actorId,eventId,
 operationId,payloadFingerprint:'a'.repeat(64)})]){
  storage.setItem(key,original);
  assert.equal(await recoverQaDurableEditLocked(storage,actorId,()=>true,async()=>{throw new Error('unexpected GET');}),'blocked');
  assert.equal(storage.getItem(key),original);
 }
});
test('troca de sessão e registro concorrente impedem exclusão',async()=>{
 const {storage,proof,original}=await reserve('historical');
 let session=true;
 assert.equal(await recoverQaDurableEditLocked(storage,actorId,()=>session,async()=>{session=false;return verifyStage10EditReadback(proof);}), 'blocked');
 assert.equal(storage.getItem(key),original);
 assert.equal(await recoverQaDurableEditLocked(storage,actorId,()=>true,async()=>{storage.setItem(key,'other');return verifyStage10EditReadback(proof);}), 'blocked');
 assert.equal(storage.getItem(key),'other');
});
