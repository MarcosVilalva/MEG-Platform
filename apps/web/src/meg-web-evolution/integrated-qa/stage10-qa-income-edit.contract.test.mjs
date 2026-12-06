import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {incomeEditDraft,incomeEditFields,submitIncomeEditLocked,pendingIncomeEdit} from './stage10-qa-income-edit-contract.ts';
import {buildEditReadbackIdentity,editReadbackPath} from './stage10-qa-edit-readback-contract.ts';
import {recoverQaDurableEditLocked} from './stage10-qa-durable-edit.ts';
import {qaEditReservationKey} from './stage10-qa-mutation-reservation.ts';
const e={id:'event',legacyTransactionId:'event',sourcePayload:{__megStage10QaSource:'web-monetary-income-create-v1'},type:'income',status:'paid',date:'2026-12-03T00:00:00.000Z',updatedAt:'2026-12-04T00:00:00.000Z',description:'Synthetic income',notes:'',amount:'175.01',signedAmount:'175.01',accountId:'a',categoryId:'c',paymentMethodId:'p'};
const c={accounts:[{id:'a',kind:'monetary',active:true}],categories:[{id:'c',active:true}],paymentMethods:[{id:'p',kind:'ordinary',active:true}]};
const d=incomeEditDraft(e,c);
const request={...incomeEditFields(e,{...d,amountInput:'180.01'},c),workspaceId:'w',operationId:'12345678-1234-4234-8234-123456789012',expectedUpdatedAt:e.updatedAt,expectedRevision:3};
const readback=await buildEditReadbackIdentity(e.id,request,{kind:'income',legacyTransactionId:e.id,workspaceId:'w'});
const key=qaEditReservationKey('u');
test('income editor rejects migrated/negative/non-income and locks financial scope',()=>{
 assert.equal(d.amountInput,'175.01');assert.equal(d.modality,'cash');assert.equal(d.requestedStatus,'paid');
 for(const v of [{type:'expense'},{status:'planned'},{legacyTransactionId:'legacy'},{sourcePayload:{}},{signedAmount:'-175.01'}])assert.equal(incomeEditDraft({...e,...v},c),null);
 assert.throws(()=>incomeEditFields(e,d,c),/NO_CHANGES/);
 for(const v of [{date:'2026-12-04'},{accountId:'x'},{requestedStatus:'planned'},{modality:'credit'},{amountInput:'-1.00'},{amountInput:'1.001'},{categoryId:'invalid'}])assert.throws(()=>incomeEditFields(e,{...d,...v},c));
});
test('income readback identity binds workspace and distinct protocol',async()=>{
 assert.equal(new URLSearchParams(editReadbackPath(e.id,request.operationId,readback).split('?')[1]).get('workspaceId'),'w');
 assert.throws(()=>incomeEditFields(e,{...d,amountInput:'0.00'},c));
 await assert.rejects(()=>buildEditReadbackIdentity(e.id,request,{kind:'income',legacyTransactionId:e.id,workspaceId:'wrong'}));
});
function fixture(){
 const m=new Map();let calls=0;let session=true;
 const p={storage:{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)},sessionMatches:()=>session,submit:async()=>{calls++;throw Error('lost');},lookup:async()=>({status:'pending'})};
 return {m,p,calls:()=>calls,session:v=>{session=v}};
}
const found={status:'found',kind:'income',operationId:request.operationId,eventId:e.id,legacyTransactionId:e.id,requestHash:readback.requestHash,revision:4,updatedAt:'2026-12-04T00:00:00.001Z'};
test('lost ACK retains exact reservation and recovery never submits again',async()=>{
 const f=fixture();await assert.rejects(()=>submitIncomeEditLocked(f.p,'u',e.id,request));assert.equal(pendingIncomeEdit(f.p.storage,'u'),true);
 assert.ok(!f.m.get(key).includes('180.01'));await assert.rejects(()=>submitIncomeEditLocked(f.p,'u',e.id,request));assert.equal(f.calls(),1);
 assert.equal(await recoverQaDurableEditLocked(f.p.storage,'u',()=>true,async()=>({...found,requestHash:'0'.repeat(64)})),'blocked');
 assert.equal(await recoverQaDurableEditLocked(f.p.storage,'u',()=>true,async()=>found),'confirmed');assert.equal(f.m.size,0);assert.equal(f.calls(),1);
});
test('only exact rejection before commit releases income reservation',async()=>{
 for(const exact of [true,false]){
  const f=fixture();f.p.submit=async()=>{throw {status:409,disposition:'rejected-before-commit',workspaceId:'w',eventId:e.id,operationId:request.operationId,requestHash:exact?readback.requestHash:'wrong',code:'STAGE10_QA_INSUFFICIENT_ACCOUNT_BALANCE'};};
  await assert.rejects(()=>submitIncomeEditLocked(f.p,'u',e.id,request));assert.equal(f.m.has(key),!exact);
 }
});
test('income grid action uses gated IDs and separate receipt recovery',()=>{
 const prism=readFileSync(new URL('PrismOperationalLaunches.tsx',import.meta.url),'utf8');
 const grid=readFileSync(new URL('../launches/LaunchesStage09.tsx',import.meta.url),'utf8');
 assert.match(grid,/row\.type==='income'&&Boolean\(onQaEdit\)&&qaIncomeEditIds\?\.has\(row.id\)===true/);
 assert.match(prism,/incomeEditReady&&stage10IncomeEditEnabled\(\)/);
 assert.match(prism,/mode="edit" launchType="income" qaMonetaryRestricted/);
 assert.match(prism,/recoverStage10QaIncomeEdit\(userId,incomeEditWorkspace/);
 assert.match(prism,/pendingQaIncomeEditForUser\(userId\)/);
});
