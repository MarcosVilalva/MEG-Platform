import {qaEditReservationKey,hasOtherQaReservation,type MutationStorage} from './stage10-qa-mutation-reservation';
import {benefitEditIdentity,normalizeBenefitEdit,benefitEditConfirmed,obj,id,version,hashString,uuid,type BenefitEditTarget,type BenefitEditFields,type BenefitEditIdentity,type BenefitEditPayload} from './stage10-qa-benefit-edit-contract';
const PROTOCOL='meg-stage10-qa-benefit-edit-durable-v1';
export type BenefitEditIntent=BenefitEditIdentity&{protocol:typeof PROTOCOL;userId:string;operationId:string;ackVersion?:string};
export type BenefitEditResult={phase:'none'}|{phase:'confirmed';eventId:string;updatedAt:string}|{phase:'pending'|'blocked';reason:string}|{phase:'rejected';code:string};
type Ports={storage:MutationStorage;sessionMatches:()=>boolean;lookup:(intent:BenefitEditIntent)=>Promise<unknown>};
type SubmitPorts=Ports&{submit:(eventId:string,payload:BenefitEditPayload&{operationId:string})=>Promise<unknown>};
const blocked=(reason:string):BenefitEditResult=>({phase:'blocked',reason});
const pending=(reason:string):BenefitEditResult=>({phase:'pending',reason});
function parse(raw:string,userId:string):BenefitEditIntent|null{
 try{
  const r=obj(JSON.parse(raw));
  if(r.protocol!==PROTOCOL||r.userId!==userId||!id(r.workspaceId)||!id(r.eventId)||!uuid(r.operationId)||
   !version(r.expectedUpdatedAt)||!hashString(r.requestHash)||typeof r.month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month)||
   (r.ackVersion!==undefined&&(!version(r.ackVersion)||r.ackVersion<=r.expectedUpdatedAt))||
   Object.keys(r).some(k=>!['protocol','userId','operationId','workspaceId','eventId','expectedUpdatedAt','month','requestHash','ackVersion'].includes(k)))return null;
  return r as BenefitEditIntent;
 }catch{return null;}
}
function same(p:Ports,key:string,raw:string){try{return p.sessionMatches()&&p.storage.getItem(key)===raw;}catch{return false;}}
function clear(p:Ports,key:string,raw:string){
 try{if(!same(p,key,raw))return false;p.storage.removeItem(key);return p.storage.getItem(key)===null;}catch{return false;}
}
export function isQaBenefitEditReservation(storage:MutationStorage,userId:string){
 try{const raw=storage.getItem(qaEditReservationKey(userId));return raw!==null&&parse(raw,userId)!==null;}catch{return false;}
}
async function reconcile(p:Ports,userId:string,raw:string):Promise<BenefitEditResult>{
 const key=qaEditReservationKey(userId),i=parse(raw,userId);
 if(!i||!same(p,key,raw))return blocked('BENEFIT_EDIT_RESERVATION_MISMATCH');
 let answer:unknown;
 try{answer=await p.lookup(i);}catch{return pending('BENEFIT_EDIT_READBACK_UNAVAILABLE');}
 if(!same(p,key,raw))return blocked('BENEFIT_EDIT_CONTEXT_CHANGED');
 if(obj(answer).status==='pending')return pending('BENEFIT_EDIT_RECEIPT_PENDING');
 if(!benefitEditConfirmed(answer,i.operationId,i,i.ackVersion))return blocked('BENEFIT_EDIT_RECEIPT_MISMATCH');
 if(!clear(p,key,raw))return blocked('BENEFIT_EDIT_CLEAR_UNVERIFIED');
 return {phase:'confirmed',eventId:i.eventId,updatedAt:answer.updatedAt};
}
export async function recoverQaBenefitEditLocked(p:Ports,userId:string):Promise<BenefitEditResult>{
 try{if(!p.sessionMatches())return blocked('BENEFIT_EDIT_CONTEXT_CHANGED');
  const raw=p.storage.getItem(qaEditReservationKey(userId));return raw===null?{phase:'none'}:reconcile(p,userId,raw);
 }catch{return blocked('BENEFIT_EDIT_STORAGE_UNAVAILABLE');}
}
const rejectionCodes=new Set(['FINANCIAL_EVENT_STALE_VERSION','INSUFFICIENT_BENEFIT_BALANCE','QA_BENEFIT_EDIT_SCOPE_INVALID','QA_BENEFIT_REVERSAL_LINK_PROTECTED','INVALID_CATEGORY','BENEFIT_CATEGORY_TYPE_MISMATCH']);
/** Caller holds the shared create and edit locks. Never resubmit a reserved edit. */
export async function submitQaBenefitEditLocked(p:SubmitPorts,userId:string,target:BenefitEditTarget,changes:BenefitEditFields,operationId:string):Promise<BenefitEditResult>{
 const key=qaEditReservationKey(userId);
 let payload:BenefitEditPayload,identity:BenefitEditIdentity;
 try{
  if(!p.sessionMatches()||!id(userId)||!uuid(operationId)||p.storage.getItem(key)!==null||hasOtherQaReservation(p.storage,userId,'edit'))return blocked('BENEFIT_EDIT_PREVIOUS_RESERVATION_OR_CONTEXT');
  payload=normalizeBenefitEdit(target,changes);identity=await benefitEditIdentity(target.eventId,payload);
 }catch{return blocked('BENEFIT_EDIT_INPUT_OR_STORAGE_INVALID');}
 const i:BenefitEditIntent={...identity,protocol:PROTOCOL,userId,operationId};
 let raw=JSON.stringify(i);
 try{
  if(!p.sessionMatches()||p.storage.getItem(key)!==null||hasOtherQaReservation(p.storage,userId,'edit'))return blocked('BENEFIT_EDIT_CONTEXT_CHANGED');
  p.storage.setItem(key,raw);
 }catch{return blocked('BENEFIT_EDIT_RESERVATION_UNAVAILABLE');}
 if(!same(p,key,raw))return blocked('BENEFIT_EDIT_RESERVATION_UNVERIFIED');
 let ack:Record<string,unknown>;
 try{ack=obj(await p.submit(i.eventId,{...payload,operationId}));}
 catch(error){
  if(!same(p,key,raw))return blocked('BENEFIT_EDIT_CONTEXT_CHANGED');
  const e=obj(error);
  if(e.status===409&&e.disposition==='rejected-before-commit'&&e.operationId===i.operationId&&e.workspaceId===i.workspaceId&&
    e.eventId===i.eventId&&e.requestHash===i.requestHash&&typeof e.code==='string'&&rejectionCodes.has(e.code))
   return clear(p,key,raw)?{phase:'rejected',code:e.code}:blocked('BENEFIT_EDIT_CLEAR_UNVERIFIED');
  return reconcile(p,userId,raw);
 }
 if(!same(p,key,raw))return blocked('BENEFIT_EDIT_CONTEXT_CHANGED');
 if(ack.id===i.eventId&&ack.workspaceId===i.workspaceId&&ack.type==='expense'&&ack.status==='paid'&&
    ack.accountId===payload.accountId&&ack.paymentMethodId===payload.paymentMethodId&&ack.categoryId===payload.categoryId&&
    ack.description===payload.description&&(ack.notes??'')===payload.notes&&typeof ack.date==='string'&&ack.date.slice(0,10)===payload.date&&
    Number(ack.amount)===Number(payload.amountDecimal)&&Number(ack.signedAmount)===-Number(payload.amountDecimal)&&
    version(ack.updatedAt)&&ack.updatedAt>i.expectedUpdatedAt&&Array.isArray(ack.ledgerEntries)&&ack.ledgerEntries.length===1){
  const next=JSON.stringify({...i,ackVersion:ack.updatedAt});
  try{p.storage.setItem(key,next);}catch{return pending('BENEFIT_EDIT_ACK_VERSION_SAVE_UNAVAILABLE');}
  if(!same(p,key,next))return blocked('BENEFIT_EDIT_ACK_VERSION_SAVE_UNVERIFIED');
  raw=next;
 }
 // Even a malformed ACK cannot authorize another PATCH; exact GET is authoritative.
 return reconcile(p,userId,raw);
}
