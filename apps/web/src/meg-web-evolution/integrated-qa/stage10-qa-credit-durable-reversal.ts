import {qaEditReservationKey,hasOtherQaReservation,type MutationStorage} from './stage10-qa-mutation-reservation';
import {obj,id,version,uuid,hashString} from './stage10-qa-benefit-edit-contract';
import {normalizeReversal,reversalIdentity,exactReversalReceipt,exactReversalRejection,type ReversalTarget,type ReversalFields,type ReversalPayload,type ReversalIdentity} from './stage10-qa-credit-reversal-contract';
const PROTOCOL='meg-stage10-qa-credit-reversal-durable-v1';
export type ReversalIntent=ReversalIdentity&{protocol:typeof PROTOCOL;userId:string;operationId:string};
export type ReversalResult={phase:'none'}|{phase:'confirmed';purchaseId:string}|{phase:'pending'|'blocked';reason:string}|{phase:'rejected';code:string};
type Ports={storage:MutationStorage;sessionMatches:()=>boolean;lookup:(i:ReversalIntent)=>Promise<unknown>};
type SubmitPorts=Ports&{submit:(sourcePurchaseId:string,body:ReversalPayload&{operationId:string})=>Promise<unknown>};
const blocked=(reason:string):ReversalResult=>({phase:'blocked',reason});
const pending=(reason:string):ReversalResult=>({phase:'pending',reason});
function parse(raw:string,userId:string):ReversalIntent|null{
 try{
  const r=obj(JSON.parse(raw));
  if(r.protocol!==PROTOCOL||r.userId!==userId||!uuid(r.operationId)||!id(r.workspaceId)||!id(r.sourcePurchaseId)||!hashString(r.expectedSnapshot)||!hashString(r.requestHash)||
   Object.keys(r).length!==7||Object.keys(r).some(k=>!['protocol','userId','operationId','workspaceId','sourcePurchaseId','expectedSnapshot','requestHash'].includes(k)))return null;
  return r as ReversalIntent;
 }catch{return null;}
}
function same(p:Ports,key:string,raw:string){try{return p.sessionMatches()&&p.storage.getItem(key)===raw;}catch{return false;}}
function clear(p:Ports,key:string,raw:string){
 try{if(!same(p,key,raw))return false;p.storage.removeItem(key);return p.storage.getItem(key)===null;}catch{return false;}
}
export function isQaCreditReversalReservation(storage:MutationStorage,userId:string){
 try{const raw=storage.getItem(qaEditReservationKey(userId));return raw!==null&&parse(raw,userId)!==null;}catch{return false;}
}
async function reconcile(p:Ports,userId:string,raw:string):Promise<ReversalResult>{
 const key=qaEditReservationKey(userId),i=parse(raw,userId);
 if(!i||!same(p,key,raw))return blocked('REVERSAL_RESERVATION_MISMATCH');
 let answer:unknown;
 try{answer=await p.lookup(i);}catch{return pending('REVERSAL_RECEIPT_UNAVAILABLE');}
 if(!same(p,key,raw))return blocked('REVERSAL_CONTEXT_CHANGED');
 if(obj(answer).status==='pending')return pending('REVERSAL_RECEIPT_PENDING');
 if(!exactReversalReceipt(answer,userId,i.operationId,i))return blocked('REVERSAL_RECEIPT_MISMATCH');
 return clear(p,key,raw)?{phase:'confirmed',purchaseId:answer.reversalPurchaseId}:blocked('REVERSAL_CLEAR_UNVERIFIED');
}
export async function recoverQaCreditReversalLocked(p:Ports,userId:string):Promise<ReversalResult>{
 try{if(!p.sessionMatches())return blocked('REVERSAL_CONTEXT_CHANGED');
 const raw=p.storage.getItem(qaEditReservationKey(userId));return raw===null?{phase:'none'}:reconcile(p,userId,raw);
 }catch{return blocked('REVERSAL_STORAGE_UNAVAILABLE');}
}
/** Caller holds shared create and edit locks. Store identity only; never retry POST. */
export async function submitQaCreditReversalLocked(p:SubmitPorts,userId:string,target:ReversalTarget,fields:ReversalFields,operationId:string):Promise<ReversalResult>{
 const key=qaEditReservationKey(userId);
 let body:ReversalPayload,i:ReversalIntent;
 try{
  if(!p.sessionMatches()||!uuid(operationId)||p.storage.getItem(key)!==null||hasOtherQaReservation(p.storage,userId,'edit'))return blocked('REVERSAL_PREVIOUS_RESERVATION_OR_CONTEXT');
  body=normalizeReversal(target,fields);i={...await reversalIdentity(userId,target.sourcePurchaseId,body),protocol:PROTOCOL,userId,operationId};
 }catch{return blocked('REVERSAL_INPUT_OR_STORAGE_INVALID');}
 const raw=JSON.stringify(i);
 try{
  if(!p.sessionMatches()||p.storage.getItem(key)!==null||hasOtherQaReservation(p.storage,userId,'edit'))return blocked('REVERSAL_CONTEXT_CHANGED');
  p.storage.setItem(key,raw);
 }catch{return blocked('REVERSAL_RESERVATION_UNAVAILABLE');}
 if(!same(p,key,raw))return blocked('REVERSAL_RESERVATION_UNVERIFIED');
 try{await p.submit(i.sourcePurchaseId,{...body,operationId});}
 catch(error){
  if(!same(p,key,raw))return blocked('REVERSAL_CONTEXT_CHANGED');
  const code=exactReversalRejection(error,userId,operationId,i);
  if(code)return clear(p,key,raw)?{phase:'rejected',code}:blocked('REVERSAL_CLEAR_UNVERIFIED');
 }
 return reconcile(p,userId,raw);
}
