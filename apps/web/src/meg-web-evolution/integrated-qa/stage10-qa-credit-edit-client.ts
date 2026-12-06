import {authenticatedRequest,readSession} from '../../app/auth-client';
import {validateCardEditSnapshot,type CardEditSelection} from './stage10-qa-credit-editor-contract';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';
import {qaEditReservationKey,withQaCreationLocks} from './stage10-qa-mutation-reservation';
import {isQaCardEditReservation,recoverQaCardEditLocked,submitQaCardEditLocked,type QaCardEditTarget,type QaCardEditChanges,type QaCardEditIntent,type QaCardEditResult} from './stage10-qa-credit-durable-edit';
function session(userId:string){return stage10LocalQaWriteOptIn()&&readSession()?.user?.id===userId;}
async function gate(userId:string,workspaceId:string){
 if(!session(userId)||!workspaceId)return false;
 const g=await authenticatedRequest<{allowed:boolean;protocol:string;workspaceId?:string;creditEditSupported?:boolean}>(
 '/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 return session(userId)&&g.allowed===true&&g.protocol==='meg-stage10-qa-transactional-mirror-v1'&&g.workspaceId===workspaceId&&g.creditEditSupported===true;
}
export function stage10CreditEditQaEnabled(){return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_CREDIT_EDIT==='true';}
export function pendingQaCardEditForUser(userId:string){
 try{return isQaCardEditReservation(window.localStorage,userId);}catch{return false;}
}
function ports(userId:string,workspaceId:string){
 return {storage:window.localStorage,sessionMatches:()=>session(userId),lookup:async(i:QaCardEditIntent)=>{
  if(i.workspaceId!==workspaceId||!await gate(userId,workspaceId))return {status:'blocked'};
  const query=new URLSearchParams({workspaceId,purchaseId:i.purchaseId,targetId:i.targetId,kind:i.kind,
   expectedSnapshot:i.expectedSnapshot,requestHash:i.requestHash});
  return authenticatedRequest<unknown>('/cards/stage10-qa-edit-operation/'+encodeURIComponent(i.operationId)+'?'+query,
   {cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 }};
}
export async function recoverStage10QaCardEdit(userId:string,workspaceId:string|null):Promise<QaCardEditResult>{
 if(!session(userId)||!workspaceId||!window.navigator.locks)return {phase:'blocked',reason:'QA_CARD_EDIT_GATE_OR_LOCK_UNAVAILABLE'};
 return window.navigator.locks.request(qaEditReservationKey(userId),{mode:'exclusive'},()=>
  recoverQaCardEditLocked(ports(userId,workspaceId),userId));
}
export async function submitStage10QaCardEdit(userId:string,target:QaCardEditTarget,changes:QaCardEditChanges):Promise<QaCardEditResult>{
 if(!stage10CreditEditQaEnabled()||!session(userId)||!window.navigator.locks||!crypto.randomUUID)
  return {phase:'blocked',reason:'QA_CARD_EDIT_GATE_OR_LOCK_UNAVAILABLE'};
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  if(!await gate(userId,target.workspaceId))return {phase:'blocked',reason:'QA_CARD_EDIT_GATE_CLOSED'};
  return submitQaCardEditLocked({...ports(userId,target.workspaceId),submit:(t,payload)=>
   authenticatedRequest<unknown>('/cards/'+(t.kind==='purchase'?'purchases':'installments')+'/'+encodeURIComponent(t.targetId),
    {method:'PATCH',body:JSON.stringify(payload),cache:'no-store',headers:{'X-MEG-Stage10-QA-Card-Edit':'v1'}},
    {expectedUserId:userId,retryUnauthorized:false})},userId,target,changes,crypto.randomUUID());
 });
}

export async function loadStage10QaCardEditSnapshot(userId:string,workspaceId:string,selection:CardEditSelection,signal:AbortSignal){
 if(!await gate(userId,workspaceId)||signal.aborted)throw new Error('QA_CARD_EDIT_GATE_CLOSED');
 const query=new URLSearchParams({workspaceId});
 const raw=await authenticatedRequest<unknown>('/cards/stage10-qa-edit-snapshot/'+encodeURIComponent(selection.purchaseId)+'?'+query,
  {cache:'no-store',signal},{expectedUserId:userId,retryUnauthorized:false});
 if(!session(userId)||signal.aborted)throw new Error('QA_CARD_EDIT_CONTEXT_CHANGED');
 return validateCardEditSnapshot(raw,workspaceId,selection);
}
