/** QA only. Store identifiers and a fingerprint, never a financial payload. */
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key';
const PROTOCOL='meg-stage10-qa-credit-create-durable-v1';
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export type CreditCreateInput={
 workspaceId:string;cardId:string;categoryId:string;description:string;notes?:string;
 purchaseDate:string;amountDecimal:string;installments:number;
 allowDuplicate?:boolean;allowOverLimit?:boolean;
};
type CreditIntent={
 protocol:typeof PROTOCOL;userId:string;workspaceId:string;operationId:string;
 month:string;payloadFingerprint:string;purchaseId?:string;
};
export type CreditCreateResult=
 | {phase:'none'}
 | {phase:'confirmed';purchaseId:string}
 | {phase:'pending'|'blocked';reason:string}
 | {phase:'rejected';code:string};
type Ports={
 storage:StoragePort;sessionMatches:()=>boolean;
 lookup:(intent:CreditIntent)=>Promise<unknown>;
};
type CreatePorts=Ports&{
 submit:(input:CreditCreateInput&{operationId:string})=>Promise<unknown>;
};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const monthPattern=/^\d{4}-(0[1-9]|1[0-2])$/;
function object(value:unknown):Record<string,unknown>|null{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}
function nonempty(value:unknown):value is string{
 return typeof value==='string'&&value.trim().length>0;
}
/** Compare the server decimal representation without binary rounding. */
function canonicalDecimal(value:unknown):string|null{
 if(typeof value!=='string'&&typeof value!=='number')return null;
 const match=String(value).match(/^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/);
 return match?match[1]+'.'+(match[2]??'').padEnd(2,'0'):null;
}
function validDay(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const day=new Date(value+'T12:00:00Z');
 return Number.isFinite(day.getTime())&&day.toISOString().slice(0,10)===value;
}
function parseIntent(raw:string,userId:string):CreditIntent|null{
 try{
  const r=object(JSON.parse(raw));
  if(!r||r.protocol!==PROTOCOL||r.userId!==userId||!nonempty(r.workspaceId)||
    typeof r.operationId!=='string'||!uuid.test(r.operationId)||
    typeof r.month!=='string'||!monthPattern.test(r.month)||
    typeof r.payloadFingerprint!=='string'||! /^[a-f0-9]{64}$/.test(r.payloadFingerprint)||
    (r.purchaseId!==undefined&&!nonempty(r.purchaseId))||
    Object.keys(r).some(k=>!['protocol','userId','workspaceId','operationId','month','payloadFingerprint','purchaseId'].includes(k)))return null;
  return r as CreditIntent;
 }catch{return null;}
}
export function isQaCreditReservation(storage:StoragePort,userId:string):boolean{
 try{
  const raw=storage.getItem(qaCreateReservationKey(userId));
  return raw!==null&&parseIntent(raw,userId)!==null;
 }catch{return false;}
}
function pending(reason:string):CreditCreateResult{return {phase:'pending',reason};}
function blocked(reason:string):CreditCreateResult{return {phase:'blocked',reason};}
function sameReservation(ports:Ports,key:string,raw:string){
 return ports.sessionMatches()&&ports.storage.getItem(key)===raw;
}
function clear(ports:Ports,key:string,raw:string){
 if(!sameReservation(ports,key,raw))return false;
 ports.storage.removeItem(key);
 return ports.storage.getItem(key)===null;
}
async function recoverExact(ports:Ports,userId:string,raw:string):Promise<CreditCreateResult>{
 const key=qaCreateReservationKey(userId),intent=parseIntent(raw,userId);
 if(!intent||!sameReservation(ports,key,raw))return blocked('QA_CREDIT_RESERVATION_MISMATCH');
 let answer:Record<string,unknown>|null;
 try{answer=object(await ports.lookup(intent));}
 catch{return pending('QA_CREDIT_READBACK_UNAVAILABLE');}
 if(!sameReservation(ports,key,raw))return blocked('QA_CREDIT_SESSION_OR_RESERVATION_CHANGED');
 if(answer?.status==='pending')return pending('QA_CREDIT_RECEIPT_PENDING');
 if(answer?.status!=='found'||answer.operationId!==intent.operationId||
    answer.workspaceId!==intent.workspaceId||!nonempty(answer.purchaseId)||
    !validDay(answer.date)||answer.date.slice(0,7)!==intent.month||
    (intent.purchaseId!==undefined&&intent.purchaseId!==answer.purchaseId))
  return blocked('QA_CREDIT_READBACK_INCONSISTENT');
 try{
  if(!clear(ports,key,raw))return blocked('QA_CREDIT_CLEAR_UNVERIFIED');
 }catch{return pending('QA_CREDIT_CLEAR_UNVERIFIED');}
 return {phase:'confirmed',purchaseId:answer.purchaseId};
}
export async function recoverQaCreditLocked(ports:Ports,userId:string):Promise<CreditCreateResult>{
 if(!ports.sessionMatches())return blocked('QA_CREDIT_SESSION_CHANGED');
 const raw=ports.storage.getItem(qaCreateReservationKey(userId));
 return raw===null?{phase:'none'}:recoverExact(ports,userId,raw);
}
const rejectionCodes=new Set(['CARD_LIMIT_EXCEEDED','CARD_LIMIT_CONFIRMATION_REQUIRED','POSSIBLE_DUPLICATE']);
function explicitRejection(error:unknown,intent:CreditIntent):string|null{
 const e=object(error);
 return e?.status===409&&e.disposition==='rejected-before-commit'&&
  e.operationId===intent.operationId&&e.workspaceId===intent.workspaceId&&
  typeof e.code==='string'&&rejectionCodes.has(e.code)?e.code:null;
}
/** Caller holds the SAME Web Lock as monetary create. Existing reservations never POST. */
export async function createQaCreditLocked(
 ports:CreatePorts,userId:string,input:CreditCreateInput,operationId:string,
):Promise<CreditCreateResult>{
 const key=qaCreateReservationKey(userId);
 if(!ports.sessionMatches())return blocked('QA_CREDIT_SESSION_CHANGED');
 if(ports.storage.getItem(key)!==null)return blocked('QA_PREVIOUS_CREATE_NOT_RECONCILED');
 if(!uuid.test(operationId)||!nonempty(userId)||!nonempty(input.workspaceId)||!validDay(input.purchaseDate)||
    !globalThis.crypto?.subtle)return blocked('QA_CREDIT_IDENTITY_INVALID');
 const fingerprint=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(input)));
 const intent:CreditIntent={protocol:PROTOCOL,userId,operationId,workspaceId:input.workspaceId,
  month:input.purchaseDate.slice(0,7),
  payloadFingerprint:Array.from(new Uint8Array(fingerprint),x=>x.toString(16).padStart(2,'0')).join('')};
 let raw=JSON.stringify(intent);
 // Recheck after hashing and before reserving.
 if(!ports.sessionMatches()||ports.storage.getItem(key)!==null)return blocked('QA_PREVIOUS_CREATE_NOT_RECONCILED');
 try{ports.storage.setItem(key,raw);}
 catch{return blocked('QA_CREDIT_RESERVATION_UNAVAILABLE');}
 if(!sameReservation(ports,key,raw))return blocked('QA_CREDIT_RESERVATION_UNVERIFIED');
 let ack:Record<string,unknown>|null;
 try{
  ack=object(await ports.submit({...input,operationId}));
 }catch(error){
  if(!sameReservation(ports,key,raw))return blocked('QA_CREDIT_SESSION_OR_RESERVATION_CHANGED');
  const rejected=explicitRejection(error,intent);
  if(rejected){
   try{
    if(clear(ports,key,raw))return {phase:'rejected',code:rejected};
   }catch{/* keep the reservation when cleanup is uncertain */}
   return pending('QA_CREDIT_CLEAR_UNVERIFIED');
  }
  // Lost ACK: read the exact receipt, never repeat the POST.
  return recoverExact(ports,userId,raw);
 }
 if(!sameReservation(ports,key,raw))return blocked('QA_CREDIT_SESSION_OR_RESERVATION_CHANGED');
 if(!ack||!nonempty(ack.id)||typeof ack.purchaseDate!=='string'||
    ack.purchaseDate.slice(0,10)!==input.purchaseDate||ack.cardId!==input.cardId||
    ack.categoryId!==input.categoryId||ack.description!==input.description||
    (ack.notes??'')!==(input.notes??'')||canonicalDecimal(ack.totalAmount)!==input.amountDecimal||ack.installments!==input.installments||
    !Array.isArray(ack.entries)||ack.entries.length!==input.installments)
  return blocked('QA_CREDIT_ACK_INCONSISTENT');
 const attached=JSON.stringify({...intent,purchaseId:ack.id});
 try{ports.storage.setItem(key,attached);}
 catch{return pending('QA_CREDIT_ACK_ID_SAVE_UNAVAILABLE');}
 if(!sameReservation(ports,key,attached))return blocked('QA_CREDIT_ACK_ID_SAVE_UNVERIFIED');
 raw=attached;
 return recoverExact(ports,userId,raw);
}
