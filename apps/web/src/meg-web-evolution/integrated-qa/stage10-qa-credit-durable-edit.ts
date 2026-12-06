import {qaEditReservationKey,hasOtherQaReservation,type MutationStorage} from './stage10-qa-mutation-reservation';
const PROTOCOL='meg-stage10-qa-card-edit-durable-v1';
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
function obj(v:unknown):Record<string,unknown>{return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};}
function canonical(v:unknown):unknown{
 if(Array.isArray(v))return v.map(canonical);
 if(!v||typeof v!=='object')return v;
 const o=v as Record<string,unknown>;
 return Object.fromEntries(Object.keys(o).sort().map(k=>[k,canonical(o[k])]));
}
export type QaCardEditTarget={workspaceId:string;purchaseId:string;targetId:string;kind:'purchase'|'installment';expectedSnapshot:string};
export type QaCardEditChanges={description?:string;notes?:string;categoryId?:string;cardId?:string;purchaseDate?:string;amountDecimal?:string;statementMonth?:string;allowOverLimit?:boolean};
export type QaCardEditIntent=QaCardEditTarget&{protocol:typeof PROTOCOL;userId:string;operationId:string;requestHash:string;afterSnapshot?:string};
export type QaCardEditResult={phase:'none'}|{phase:'confirmed';purchaseId:string;targetId:string;afterSnapshot:string}|{phase:'pending'|'blocked';reason:string}|{phase:'rejected';code:string};
type Ports={storage:MutationStorage;sessionMatches:()=>boolean;lookup:(intent:QaCardEditIntent)=>Promise<unknown>};
type SubmitPorts=Ports&{submit:(target:QaCardEditTarget,payload:Record<string,unknown>)=>Promise<unknown>};
const rejectedCodes=new Set(['QA_CARD_EDIT_STALE_SNAPSHOT','QA_CARD_EDIT_INSTALLMENT_LOCKED','QA_CARD_EDIT_REVERSAL_PROTECTED','CARD_PURCHASE_PAYMENT_EXISTS',
 'QA_CARD_EDIT_TARGET_MISMATCH','CARD_LIMIT_EXCEEDED','CARD_LIMIT_CONFIRMATION_REQUIRED','INVALID_CATEGORY','INVALID_CARD']);
function validTarget(t:QaCardEditTarget){
 return text(t.workspaceId)&&text(t.purchaseId)&&text(t.targetId)&&hex(t.expectedSnapshot)&&
 (t.kind==='installment'||t.kind==='purchase'&&t.targetId===t.purchaseId);
}
function validIntent(v:unknown,userId:string):v is QaCardEditIntent{
 const r=obj(v);
 return r.protocol===PROTOCOL&&r.userId===userId&&uuid(r.operationId)&&hex(r.requestHash)&&
  (r.afterSnapshot===undefined||hex(r.afterSnapshot))&&validTarget(r as QaCardEditTarget)&&
  Object.keys(r).every(k=>['protocol','userId','operationId','requestHash','afterSnapshot','workspaceId','purchaseId','targetId','kind','expectedSnapshot'].includes(k));
}
function normalize(target:QaCardEditTarget,changes:QaCardEditChanges):Record<string,unknown>{
 if(!validTarget(target))throw new Error('QA_CARD_EDIT_TARGET_INVALID');
 const fields=target.kind==='purchase'?['description','notes','categoryId','cardId','purchaseDate']:['amountDecimal','statementMonth'];
 if(Object.keys(changes).some(k=>!fields.includes(k)&&k!=='allowOverLimit'))throw new Error('QA_CARD_EDIT_SCOPE_INVALID');
 if(changes.allowOverLimit!==undefined&&typeof changes.allowOverLimit!=='boolean')throw new Error('QA_CARD_EDIT_SCOPE_INVALID');
 const payload:Record<string,unknown>={};
 for(const field of fields){
  const v=changes[field as keyof QaCardEditChanges];
  if(v===undefined)continue;
  if(typeof v!=='string')throw new Error('QA_CARD_EDIT_FIELD_INVALID');
  if(field==='description'||field==='notes'){
   const value=v.trim();
   if(field==='description'&&(value.length<2||value.length>160)||field==='notes'&&value.length>1000)throw new Error('QA_CARD_EDIT_TEXT_INVALID');
   payload[field]=value;
  }else if(field==='amountDecimal'){
   const cents=Number(v.replace('.',''));
   if(!/^(0|[1-9]\d*)\.\d{2}$/.test(v)||!Number.isSafeInteger(cents)||cents<=0||Math.round(Number(v)*100)!==cents)throw new Error('QA_CARD_EDIT_AMOUNT_INVALID');
   payload[field]=v;
  }else if(field==='purchaseDate'){
   const d=new Date(v+'T12:00:00Z');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v)throw new Error('QA_CARD_EDIT_DATE_INVALID');
   payload[field]=v;
  }else if(field==='statementMonth'){
   if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(v))throw new Error('QA_CARD_EDIT_MONTH_INVALID');
   payload[field]=v;
  }else{
   if(!text(v))throw new Error('QA_CARD_EDIT_CATALOG_INVALID');payload[field]=v;
  }
 }
 if(Object.keys(payload).length===0)throw new Error('QA_CARD_EDIT_NO_CHANGES');
 return {...payload,...(changes.allowOverLimit===undefined?{}:{allowOverLimit:changes.allowOverLimit})};
}
async function hash(v:unknown){
 const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(v))));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function qaCardEditRequestHash(userId:string,target:QaCardEditTarget,changes:QaCardEditChanges){
 const {allowOverLimit,...fields}=normalize(target,changes);
 const qa={actorId:userId,...target};
 const shape=target.kind==='purchase'?{id:target.targetId,purchase:fields,allowOverLimit,qa}:
  {id:target.targetId,installment:{...(fields.amountDecimal===undefined?{}:{amount:Number(fields.amountDecimal)}),
    ...(fields.statementMonth===undefined?{}:{statementMonth:fields.statementMonth})},allowOverLimit,qa};
 return hash(shape);
}
function matchesReceipt(r:Record<string,unknown>,i:QaCardEditIntent){
 return r.status==='found'&&r.operationId===i.operationId&&r.workspaceId===i.workspaceId&&
 r.purchaseId===i.purchaseId&&r.targetId===i.targetId&&r.kind===i.kind&&r.expectedSnapshot===i.expectedSnapshot&&
 r.requestHash===i.requestHash&&hex(r.afterSnapshot)&&(i.afterSnapshot===undefined||r.afterSnapshot===i.afterSnapshot);
}
function clear(p:Ports,key:string,raw:string){
 if(!p.sessionMatches()||p.storage.getItem(key)!==raw)return false;
 p.storage.removeItem(key);
 return p.storage.getItem(key)===null;
}
async function reconcile(p:Ports,i:QaCardEditIntent,raw:string):Promise<QaCardEditResult>{
 const key=qaEditReservationKey(i.userId);
 if(!p.sessionMatches()||p.storage.getItem(key)!==raw)return {phase:'blocked',reason:'QA_CARD_EDIT_SESSION_OR_RESERVATION_CHANGED'};
 let result:Record<string,unknown>;
 try{result=obj(await p.lookup(i));}catch{return {phase:'pending',reason:'QA_CARD_EDIT_READBACK_UNAVAILABLE'};}
 if(!p.sessionMatches()||p.storage.getItem(key)!==raw)return {phase:'blocked',reason:'QA_CARD_EDIT_SESSION_OR_RESERVATION_CHANGED'};
 if(!matchesReceipt(result,i))return result.status==='pending'?{phase:'pending',reason:'QA_CARD_EDIT_RECEIPT_PENDING'}:{phase:'blocked',reason:'QA_CARD_EDIT_RECEIPT_MISMATCH'};
 if(!clear(p,key,raw))return {phase:'blocked',reason:'QA_CARD_EDIT_CLEAR_UNVERIFIED'};
 return {phase:'confirmed',purchaseId:i.purchaseId,targetId:i.targetId,afterSnapshot:result.afterSnapshot as string};
}
/** Caller owns the same edit lock as monetary/historical editing and the create lock. */
export async function submitQaCardEditLocked(p:SubmitPorts,userId:string,target:QaCardEditTarget,changes:QaCardEditChanges,operationId:string):Promise<QaCardEditResult>{
 const key=qaEditReservationKey(userId);
 if(!p.sessionMatches()||!uuid(operationId)||!text(userId))return {phase:'blocked',reason:'QA_CARD_EDIT_CONTEXT_INVALID'};
 if(p.storage.getItem(key)!==null||hasOtherQaReservation(p.storage,userId,'edit'))return {phase:'blocked',reason:'QA_CARD_EDIT_PREVIOUS_RESERVATION'};
 const payload=normalize(target,changes);
 const requestHash=await qaCardEditRequestHash(userId,target,changes);
 const i:QaCardEditIntent={protocol:PROTOCOL,userId,...target,operationId,requestHash};
 let raw=JSON.stringify(i);
 if(!p.sessionMatches()||p.storage.getItem(key)!==null||hasOtherQaReservation(p.storage,userId,'edit'))return {phase:'blocked',reason:'QA_CARD_EDIT_CONTEXT_CHANGED'};
 p.storage.setItem(key,raw);
 if(p.storage.getItem(key)!==raw||!p.sessionMatches())return {phase:'blocked',reason:'QA_CARD_EDIT_RESERVATION_UNVERIFIED'};
 try{
  const ack=obj(await p.submit(target,{...payload,workspaceId:target.workspaceId,purchaseId:target.purchaseId,
   expectedSnapshot:target.expectedSnapshot,operationId}));
  const m=obj(ack.qaEdit);
  if(!p.sessionMatches()||p.storage.getItem(key)!==raw)return {phase:'blocked',reason:'QA_CARD_EDIT_CONTEXT_CHANGED'};
  if(m.actorId===userId&&m.workspaceId===i.workspaceId&&m.purchaseId===i.purchaseId&&m.targetId===i.targetId&&
    m.kind===i.kind&&m.expectedSnapshot===i.expectedSnapshot&&hex(m.afterSnapshot)&&ack.id===i.targetId){
   i.afterSnapshot=m.afterSnapshot;
   raw=JSON.stringify(i);
   p.storage.setItem(key,raw);
   if(p.storage.getItem(key)!==raw)return {phase:'blocked',reason:'QA_CARD_EDIT_ACK_RESERVATION_UNVERIFIED'};
  }
 }catch(error){
  const e=obj(error);
  if(e.disposition==='rejected-before-commit'&&e.operationId===operationId&&e.workspaceId===target.workspaceId&&e.requestHash===requestHash&&
    (e.status===409||e.status===400)&&typeof e.code==='string'&&rejectedCodes.has(e.code)){
   if(clear(p,key,raw))return {phase:'rejected',code:e.code};
   return {phase:'blocked',reason:'QA_CARD_EDIT_REJECTION_CONTEXT_CHANGED'};
  }
 }
 return reconcile(p,i,raw);
}
export function isQaCardEditReservation(storage:MutationStorage,userId:string){
 const raw=storage.getItem(qaEditReservationKey(userId));
 if(raw===null)return false;
 try{return validIntent(JSON.parse(raw),userId);}catch{return false;}
}
export async function recoverQaCardEditLocked(p:Ports,userId:string):Promise<QaCardEditResult>{
 const key=qaEditReservationKey(userId),raw=p.storage.getItem(key);
 if(raw===null)return {phase:'none'};
 let v:unknown;try{v=JSON.parse(raw);}catch{return {phase:'blocked',reason:'QA_CARD_EDIT_RESERVATION_INVALID'};}
 if(!validIntent(v,userId))return {phase:'blocked',reason:'QA_CARD_EDIT_RESERVATION_INVALID'};
 return reconcile(p,v,raw);
}
