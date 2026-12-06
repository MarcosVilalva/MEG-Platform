import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {eligibleQaArchive,submitArchiveLocked,pendingArchive} from './stage10-qa-archive-contract.ts';
import {buildEditReadbackIdentity,editReadbackPath} from './stage10-qa-edit-readback-contract.ts';
import {recoverQaDurableEditLocked} from './stage10-qa-durable-edit.ts';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation.ts';
const e={id:'e',legacyTransactionId:'e',sourcePayload:{id:'e',__megStage10QaSource:'web-monetary-create-v1'},type:'expense',status:'paid',amount:'10.01',signedAmount:'-10.01',updatedAt:'2026-12-06T00:00:00.000Z',account:{type:'checking'},paymentMethod:{name:'PIX'}};
const request={workspaceId:'w',expectedUpdatedAt:e.updatedAt,expectedRevision:3,operationId:'12345678-1234-4234-8234-123456789012'};
const identity=await buildEditReadbackIdentity(e.id,request,{kind:'archive',legacyTransactionId:e.id,workspaceId:'w'});
const found={status:'found',workspaceId:'w',eventId:e.id,operationId:request.operationId,requestHash:identity.requestHash,revision:4,archivedAt:'2026-12-06T00:00:00.001Z'};
const key=qaEditReservationKey('u');
test('archive eligibility rejects protected domains and refund sign',()=>{
 assert.equal(eligibleQaArchive(e),true);assert.equal(eligibleQaArchive({...e,status:'planned'}),true);
 for(const x of [{status:'archived'},{legacyTransactionId:'legacy'},{signedAmount:'10.01'},{account:{type:'benefit'}},{paymentMethod:{name:'VEROCARD'}},{sourcePayload:{}}])assert.equal(eligibleQaArchive({...e,...x}),false);
});
test('archive exact receipt recovery does not send another POST',async()=>{
 const m=new Map();let sends=0;
 const p={storage:{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)},sessionMatches:()=>true,submit:async()=>{sends++;throw Error('lost');},lookup:async()=>({status:'pending'})};
 await assert.rejects(()=>submitArchiveLocked(p,'u','e',request));assert.ok(pendingArchive(p.storage,'u'));
 await assert.rejects(()=>submitArchiveLocked(p,'u','e',request));assert.equal(sends,1);
 assert.equal(await recoverQaDurableEditLocked(p.storage,'u',()=>true,async()=>({...found,workspaceId:'wrong'})),'blocked');assert.ok(m.has(key));
 assert.equal(await recoverQaDurableEditLocked(p.storage,'u',()=>true,async()=>found),'confirmed');assert.equal(sends,1);assert.equal(m.size,0);
 assert.match(editReadbackPath('e',request.operationId,identity),/stage10-qa-archive-operation/);
});
test('archive footer requires explicit confirmation and uses original event',()=>{
 const form=readFileSync(new URL('../stage10/ExpenseForm.tsx',import.meta.url),'utf8'),prism=readFileSync(new URL('PrismOperationalLaunches.tsx',import.meta.url),'utf8');
 assert.match(form,/isEdit&&onRequestArchive/);assert.match(form,/window\.confirm\('Excluir o lançamento original/);
 assert.match(prism,/submitStage10QaArchive\(userId,archiveWorkspace,event.id,event.updatedAt\)/);
 assert.match(prism,/!historicalWorkbenchReady&&stage10ArchiveEnabled\(\)&&eligibleQaArchive/);
 assert.match(prism,/onRequestArchive=\{canOfferArchive\?archiveCurrent:undefined\}/);
});
