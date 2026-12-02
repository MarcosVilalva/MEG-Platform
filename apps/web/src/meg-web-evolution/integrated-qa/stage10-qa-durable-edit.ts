/**
 * Etapa 10 QA: reserva de edição antes do PATCH, compartilhada entre abas.
 * Sem payload persistido, sem repetição automática e sem regra financeira.
 * Enquanto não houver consulta canônica de recibo de edição, ausência de ACK
 * permanece bloqueada; recarregar a tela não libera a identidade.
 */
const PROTOCOL='meg-stage10-qa-edit-durable-v1';
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export type QaEditIntent={
 userId:string;eventId:string;operationId:string;payloadFingerprint:string;
};
function key(userId:string){return PROTOCOL+':'+encodeURIComponent(userId);}
function valid(intent:QaEditIntent){
 return Boolean(intent.userId&&intent.eventId&&intent.operationId&&
  /^[a-f0-9]{64}$/.test(intent.payloadFingerprint));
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
 needsReadback:(error:unknown)=>boolean,
):Promise<T>{
 if(typeof window==='undefined'||!window.navigator.locks||!globalThis.crypto?.subtle)
  throw new Error('QA_EDIT_DURABLE_LOCK_UNAVAILABLE');
 return window.navigator.locks.request(key(userId),{mode:'exclusive'},async()=>{
  if(!sessionMatches())throw new Error('QA_EDIT_SESSION_CHANGED');
  const bytes=new TextEncoder().encode(JSON.stringify(request));
  const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
  const payloadFingerprint=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  return runQaDurableEditLocked(window.localStorage,
   {userId,eventId,operationId,payloadFingerprint},sessionMatches,submit,needsReadback);
 });
}
