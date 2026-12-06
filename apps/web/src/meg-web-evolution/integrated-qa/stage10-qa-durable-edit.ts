/**
 * Etapa 10 QA: reserva de edição antes do PATCH, compartilhada entre abas.
 * Sem payload persistido, sem repetição automática e sem regra financeira.
 * A ausência de ACK permanece bloqueada até consulta canônica específica.
 * Recarregar a tela, por si só, não libera a identidade.
 */
import {buildEditReadbackIdentity,editReadbackConfirmed,validEditReadback,type EditReadbackIdentity,type EditReadbackOptions} from './stage10-qa-edit-readback-contract';
import {qaEditReservationKey,hasOtherQaReservation,QA_EDIT_RESERVATION_PROTOCOL} from './stage10-qa-mutation-reservation';
const PROTOCOL=QA_EDIT_RESERVATION_PROTOCOL;
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export type QaEditIntent={
 userId:string;eventId:string;operationId:string;payloadFingerprint:string;readback?:EditReadbackIdentity;
};
function key(userId:string){return qaEditReservationKey(userId);}
function valid(intent:QaEditIntent){
 return Boolean(intent.userId&&intent.eventId&&intent.operationId&&
  /^[a-f0-9]{64}$/.test(intent.payloadFingerprint)&&
  (intent.readback===undefined||validEditReadback(intent.readback)));
}
export function pendingQaEditForUser(userId:string):boolean{
 try{return window.localStorage.getItem(key(userId))!==null;}
 catch{return true;}
}
export async function runQaDurableEditLocked<T>(
 storage:StoragePort,intent:QaEditIntent,sessionMatches:()=>boolean,
 submit:()=>Promise<T>,needsReadback:(error:unknown)=>boolean,
):Promise<T>{
 if(!valid(intent)||!sessionMatches())throw new Error('QA_EDIT_IDENTITY_OR_SESSION_INVALID');
 const storageKey=key(intent.userId);
 // Inclusive dados inválidos ou corrompidos são bloqueantes; nunca sobrescrever.
 if(storage.getItem(storageKey)!==null)throw new Error('QA_EDIT_PREVIOUS_OPERATION_UNCONFIRMED');
 const record=JSON.stringify({protocol:PROTOCOL,...intent});
 storage.setItem(storageKey,record);
 if(storage.getItem(storageKey)!==record)throw new Error('QA_EDIT_RESERVATION_UNVERIFIED');
 function clearConfirmed(){
  if(!sessionMatches()||storage.getItem(storageKey)!==record)
   throw new Error('QA_EDIT_CONFIRMATION_IDENTITY_MISMATCH');
  storage.removeItem(storageKey);
  if(storage.getItem(storageKey)!==null)throw new Error('QA_EDIT_CLEAR_UNVERIFIED');
 }
 if(!sessionMatches())throw new Error('QA_EDIT_SESSION_CHANGED');
 let result:T;
 try{
  result=await submit();
 }catch(error){
  // Somente rejeição determinística documentada permite liberar a reserva.
  // HTTP 409, timeout, transporte, 5xx e ACK incongruente mantêm a chave.
  if(!needsReadback(error))clearConfirmed();
  throw error;
 }
 // O chamador deve verificar todos os campos do ACK antes de retornar.
 clearConfirmed();
 return result;
}
export async function withQaDurableEdit<T>(
 userId:string,eventId:string,operationId:string,request:unknown,
 sessionMatches:()=>boolean,submit:()=>Promise<T>,
 needsReadback:(error:unknown)=>boolean,recovery?:EditReadbackOptions,
):Promise<T>{
 if(typeof window==='undefined'||!window.navigator.locks||!globalThis.crypto?.subtle)
  throw new Error('QA_EDIT_DURABLE_LOCK_UNAVAILABLE');
 return window.navigator.locks.request(key(userId),{mode:'exclusive'},async()=>{
  if(!sessionMatches())throw new Error('QA_EDIT_SESSION_CHANGED');
  if(hasOtherQaReservation(window.localStorage,userId,'edit'))throw new Error('QA_EDIT_PREVIOUS_CREATE_UNCONFIRMED');
  const bytes=new TextEncoder().encode(JSON.stringify(request));
  const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
  const payloadFingerprint=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  const readback=recovery?await buildEditReadbackIdentity(eventId,request,recovery):undefined;
  return runQaDurableEditLocked(window.localStorage,
   {userId,eventId,operationId,payloadFingerprint,...(readback?{readback}:{})},sessionMatches,submit,needsReadback);
 });
}

export type QaEditRecoveryResult='none'|'pending'|'blocked'|'confirmed';
/** Must run under the same Web Lock as PATCH. Existing v1 records stay blocked. */
export async function recoverQaDurableEditLocked(
 storage:StoragePort,userId:string,sessionMatches:()=>boolean,
 readback:(intent:QaEditIntent)=>Promise<unknown>,
):Promise<QaEditRecoveryResult>{
 if(!sessionMatches())return 'blocked';
 const storageKey=key(userId),original=storage.getItem(storageKey);
 if(original===null)return 'none';
 let intent:QaEditIntent&{protocol?:string};
 try{intent=JSON.parse(original);}catch{return 'blocked';}
 if(!intent||intent.protocol!==PROTOCOL||intent.userId!==userId||!valid(intent)||
  !validEditReadback(intent.readback))return 'blocked';
 const answer=await readback(intent);
 if(!sessionMatches()||storage.getItem(storageKey)!==original)return 'blocked';
 if(!editReadbackConfirmed(answer,intent.eventId,intent.operationId,intent.readback)){
  return answer&&typeof answer==='object'&&'status' in answer&&answer.status==='pending'?'pending':'blocked';
 }
 storage.removeItem(storageKey);
 if(storage.getItem(storageKey)!==null)throw new Error('QA_EDIT_CLEAR_UNVERIFIED');
 return 'confirmed';
}
export async function recoverQaDurableEdit(
 userId:string,sessionMatches:()=>boolean,readback:(intent:QaEditIntent)=>Promise<unknown>,
):Promise<QaEditRecoveryResult>{
 if(typeof window==='undefined'||!window.navigator.locks)return 'blocked';
 return window.navigator.locks.request(key(userId),{mode:'exclusive'},()=>
  recoverQaDurableEditLocked(window.localStorage,userId,sessionMatches,readback));
}
