import type {FinancialEvent} from '../../app/finance-client';
import {buildEditReadbackIdentity,editReadbackConfirmed,type EditReadbackIdentity} from './stage10-qa-edit-readback-contract';
import {runQaDurableEditLocked,type QaEditIntent} from './stage10-qa-durable-edit';
import {qaEditReservationKey,hasOtherQaReservation,type MutationStorage} from './stage10-qa-mutation-reservation';
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
/** Eligibility hint only: authoritative archive checks remain in the server transaction. */
export function eligibleQaArchive(e:FinancialEvent|undefined):boolean{
 if(!e||!e.updatedAt||e.legacyTransactionId!==e.id||e.sourcePayload?.id!==e.id||
  (!(e.account&&['checking','savings','cash'].includes(e.account.type.trim().toLowerCase()))&&!(e.type==='expense'&&e.status==='planned'&&e.accountId===null&&e.sourcePayload?.financialAccountId===null))||
  !e.paymentMethod||String(e.paymentMethod.name).trim().toUpperCase()==='VEROCARD'||
  Number(e.amount)<=0||Math.abs(Number(e.signedAmount))!==Number(e.amount))return false;
 return e.type==='expense'&&e.sourcePayload?.__megStage10QaSource==='web-monetary-create-v1'&&Number(e.signedAmount)<0&&['paid','planned'].includes(e.status)||
  e.type==='income'&&e.sourcePayload?.__megStage10QaSource==='web-monetary-income-create-v1'&&Number(e.signedAmount)>0&&e.status==='paid';
}
export type QaArchiveRequest={workspaceId:string;operationId:string;expectedUpdatedAt:string;expectedRevision:number};
export function pendingArchive(storage:MutationStorage,userId:string){
 try{const r=obj(JSON.parse(storage.getItem(qaEditReservationKey(userId))??'null'));return r.userId===userId&&obj(r.readback).kind==='archive';}catch{return false;}
}
const safe=new Set(['FINANCIAL_EVENT_STALE_VERSION','FINANCIAL_EVENT_LINKED_DOMAIN','INSUFFICIENT_ACCOUNT_BALANCE','QA_ARCHIVE_REVISION_CONFLICT','QA_ARCHIVE_DOMAIN_UNSUPPORTED']);
type Ports={storage:MutationStorage;sessionMatches:()=>boolean;submit:(request:QaArchiveRequest)=>Promise<unknown>;lookup:(identity:EditReadbackIdentity)=>Promise<unknown>};
export async function submitArchiveLocked(p:Ports,userId:string,eventId:string,request:QaArchiveRequest){
 if(!p.sessionMatches()||hasOtherQaReservation(p.storage,userId,'edit'))throw Error('QA_ARCHIVE_CONTEXT_OR_RESERVATION_INVALID');
 const readback=await buildEditReadbackIdentity(eventId,request,{kind:'archive',legacyTransactionId:eventId,workspaceId:request.workspaceId});
 if(!p.sessionMatches()||hasOtherQaReservation(p.storage,userId,'edit'))throw Error('QA_ARCHIVE_CONTEXT_CHANGED');
 const intent:QaEditIntent={userId,eventId,operationId:request.operationId,payloadFingerprint:readback.requestHash,readback};
 let rejection=false;
 return runQaDurableEditLocked(p.storage,intent,p.sessionMatches,async()=>{
  try{await p.submit(request);}catch(error){
   const e=obj(error);
   rejection=e.status===409&&e.disposition==='rejected-before-commit'&&e.workspaceId===request.workspaceId&&e.eventId===eventId&&e.operationId===request.operationId&&e.requestHash===readback.requestHash&&typeof e.code==='string'&&safe.has(e.code);
   if(rejection)throw error;
  }
  if(!p.sessionMatches())throw Error('QA_ARCHIVE_SESSION_CHANGED');
  const answer=await p.lookup(readback);
  if(!editReadbackConfirmed(answer,eventId,request.operationId,readback))throw Error('QA_ARCHIVE_RECEIPT_PENDING');
  return answer;
 },()=>!rejection);
}
