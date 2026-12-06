/** QA only: one shared create reservation, exact hash, no payload at rest. */
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key';
import {benefitCreateReadbackIdentity,benefitReadbackConfirmed,type BenefitCreateInput,type BenefitReadbackIdentity} from './stage10-qa-benefit-readback-contract';
const PROTOCOL='meg-stage10-qa-benefit-create-durable-v1';
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type BenefitIntent=BenefitReadbackIdentity&{protocol:typeof PROTOCOL;userId:string;operationId:string;eventId?:string};
export type BenefitCreateResult=
 | {phase:'none'}
 | {phase:'confirmed';eventId:string}
 | {phase:'pending'|'blocked';reason:string}
 | {phase:'rejected';code:string};
type Ports={storage:StoragePort;sessionMatches:()=>boolean;lookup:(intent:BenefitIntent)=>Promise<unknown>};
type CreatePorts=Ports&{submit:(input:BenefitCreateInput&{operationId:string})=>Promise<unknown>};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function object(v:unknown):Record<string,unknown>|null{return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;}
function nonempty(v:unknown):v is string{return typeof v==='string'&&v.trim().length>0;}
function parse(raw:string,userId:string):BenefitIntent|null{
 try{
  const r=object(JSON.parse(raw));
  if(!r||r.protocol!==PROTOCOL||r.userId!==userId||!nonempty(r.workspaceId)||
    typeof r.operationId!=='string'||!uuid.test(r.operationId)||
    typeof r.month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month)||
    typeof r.requestHash!=='string'||! /^[a-f0-9]{64}$/.test(r.requestHash)||
    (r.eventId!==undefined&&!nonempty(r.eventId))||
    Object.keys(r).some(k=>!['protocol','userId','workspaceId','operationId','month','requestHash','eventId'].includes(k)))return null;
  return r as BenefitIntent;
 }catch{return null;}
}
export function isQaBenefitReservation(storage:StoragePort,userId:string):boolean{
 try{const raw=storage.getItem(qaCreateReservationKey(userId));return raw!==null&&parse(raw,userId)!==null;}
 catch{return false;}
}
const blocked=(reason:string):BenefitCreateResult=>({phase:'blocked',reason});
const pending=(reason:string):BenefitCreateResult=>({phase:'pending',reason});
function same(ports:Ports,key:string,raw:string){
 try{return ports.sessionMatches()&&ports.storage.getItem(key)===raw;}catch{return false;}
}
function clear(ports:Ports,key:string,raw:string){
 if(!same(ports,key,raw))return false;
 ports.storage.removeItem(key);
 return ports.storage.getItem(key)===null;
}
async function recover(ports:Ports,userId:string,raw:string):Promise<BenefitCreateResult>{
 const key=qaCreateReservationKey(userId),intent=parse(raw,userId);
 if(!intent||!same(ports,key,raw))return blocked('QA_BENEFIT_RESERVATION_MISMATCH');
 let answer:unknown;
 try{answer=await ports.lookup(intent);}catch{return pending('QA_BENEFIT_READBACK_UNAVAILABLE');}
 if(!same(ports,key,raw))return blocked('QA_BENEFIT_SESSION_OR_RESERVATION_CHANGED');
 if(object(answer)?.status==='pending')return pending('QA_BENEFIT_RECEIPT_PENDING');
 if(!benefitReadbackConfirmed(answer,intent.operationId,intent,intent.eventId))return blocked('QA_BENEFIT_READBACK_INCONSISTENT');
 try{if(!clear(ports,key,raw))return blocked('QA_BENEFIT_CLEAR_UNVERIFIED');}
 catch{return pending('QA_BENEFIT_CLEAR_UNVERIFIED');}
 return {phase:'confirmed',eventId:object(answer)!.eventId as string};
}
export async function recoverQaBenefitLocked(ports:Ports,userId:string):Promise<BenefitCreateResult>{
 if(!ports.sessionMatches())return blocked('QA_BENEFIT_SESSION_CHANGED');
 try{
  const raw=ports.storage.getItem(qaCreateReservationKey(userId));
  return raw===null?{phase:'none'}:recover(ports,userId,raw);
 }catch{return blocked('QA_BENEFIT_STORAGE_UNAVAILABLE');}
}
const rejectionCodes=new Set(['POSSIBLE_DUPLICATE','INSUFFICIENT_BENEFIT_BALANCE']);
function explicitRejection(error:unknown,intent:BenefitIntent):string|null{
 const e=object(error);
 return e?.status===409&&e.disposition==='rejected-before-commit'&&e.operationId===intent.operationId&&
  e.workspaceId===intent.workspaceId&&typeof e.code==='string'&&rejectionCodes.has(e.code)?e.code:null;
}
/** Caller holds shared create and edit locks. No existing reservation is replayed. */
export async function createQaBenefitLocked(ports:CreatePorts,userId:string,input:BenefitCreateInput,operationId:string):Promise<BenefitCreateResult>{
 const key=qaCreateReservationKey(userId);
 if(!ports.sessionMatches()||!nonempty(userId)||!uuid.test(operationId))return blocked('QA_BENEFIT_IDENTITY_INVALID');
 try{if(ports.storage.getItem(key)!==null)return blocked('QA_PREVIOUS_CREATE_NOT_RECONCILED');}
 catch{return blocked('QA_BENEFIT_STORAGE_UNAVAILABLE');}
 let identity:BenefitReadbackIdentity;
 try{identity=await benefitCreateReadbackIdentity(input);}catch{return blocked('QA_BENEFIT_IDENTITY_INVALID');}
 const intent:BenefitIntent={...identity,protocol:PROTOCOL,userId,operationId};
 let raw=JSON.stringify(intent);
 try{
  if(!ports.sessionMatches()||ports.storage.getItem(key)!==null)return blocked('QA_PREVIOUS_CREATE_NOT_RECONCILED');
  ports.storage.setItem(key,raw);
 }catch{return blocked('QA_BENEFIT_RESERVATION_UNAVAILABLE');}
 if(!same(ports,key,raw))return blocked('QA_BENEFIT_RESERVATION_UNVERIFIED');
 let ack:Record<string,unknown>|null;
 try{ack=object(await ports.submit({...input,operationId}));}
 catch(error){
  if(!same(ports,key,raw))return blocked('QA_BENEFIT_SESSION_OR_RESERVATION_CHANGED');
  const rejection=explicitRejection(error,intent);
  if(rejection){
   try{if(clear(ports,key,raw))return {phase:'rejected',code:rejection};}
   catch{/* keep the reservation if cleanup is uncertain */}
   return pending('QA_BENEFIT_CLEAR_UNVERIFIED');
  }
  return recover(ports,userId,raw);
 }
 if(!same(ports,key,raw))return blocked('QA_BENEFIT_SESSION_OR_RESERVATION_CHANGED');
 if(!ack||!nonempty(ack.id)||ack.workspaceId!==input.workspaceId||ack.status!=='paid'||ack.type!==input.type||
    ack.accountId!==input.accountId||ack.paymentMethodId!==input.paymentMethodId||
    (ack.categoryId??null)!==(input.categoryId??null)||ack.description!==input.description.trim()||
    (ack.notes??'')!==(input.notes?.trim()??'')||typeof ack.date!=='string'||ack.date.slice(0,10)!==input.date||
    !Array.isArray(ack.ledgerEntries)||ack.ledgerEntries.length!==1)
  return blocked('QA_BENEFIT_ACK_INCONSISTENT');
 const attached=JSON.stringify({...intent,eventId:ack.id});
 try{ports.storage.setItem(key,attached);}catch{return pending('QA_BENEFIT_ACK_ID_SAVE_UNAVAILABLE');}
 if(!same(ports,key,attached))return blocked('QA_BENEFIT_ACK_ID_SAVE_UNVERIFIED');
 raw=attached;
 return recover(ports,userId,raw);
}
