/** Isolated credit create/recovery adapter. No financial calculation. */
import {authenticatedRequest,readSession} from '../../app/auth-client';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key';
import {withQaCreationLocks,hasOtherQaReservation} from './stage10-qa-mutation-reservation';
import {createQaCreditLocked,recoverQaCreditLocked,isQaCreditReservation,type CreditCreateInput,type CreditCreateResult} from './stage10-qa-credit-durable-create';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';

function sameSession(userId:string){
 return stage10LocalQaWriteOptIn()&&readSession()?.user?.id===userId;
}
async function verifyGate(userId:string,workspaceId:string){
 if(!sameSession(userId)||!workspaceId)return false;
 const gate=await authenticatedRequest<{protocol:string;allowed:boolean;creditPreviewSupported?:boolean;creditHistorySupported?:boolean;workspaceId?:string}>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 return sameSession(userId)&&gate.protocol==='meg-stage10-qa-transactional-mirror-v1'&&
  gate.allowed===true&&gate.creditPreviewSupported===true&&gate.creditHistorySupported===true&&gate.workspaceId===workspaceId;
}
export function pendingQaCreditForUser(userId:string):boolean{
 if(!stage10LocalQaWriteOptIn())return false;
 try{return isQaCreditReservation(window.localStorage,userId);}
 catch{return false;}
}
function ports(userId:string,workspaceId:string){
 return {
  storage:window.localStorage,sessionMatches:()=>sameSession(userId),
  lookup:async(intent:{workspaceId:string;operationId:string;month:string})=>{
   if(intent.workspaceId!==workspaceId||!await verifyGate(userId,workspaceId))return {status:'blocked'};
   const query=new URLSearchParams({workspaceId,month:intent.month});
   return authenticatedRequest<unknown>('/cards/stage10-qa-purchases/operation/'+
    encodeURIComponent(intent.operationId)+'?'+query.toString(),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
  },
 };
}
export async function recoverStage10QaCreditWithoutPayload(userId:string,workspaceId:string|null):Promise<CreditCreateResult>{
 if(!sameSession(userId)||!workspaceId||!window.navigator.locks)return {phase:'blocked',reason:'QA_CREDIT_GATE_OR_LOCK_UNAVAILABLE'};
 return window.navigator.locks.request(qaCreateReservationKey(userId),{mode:'exclusive'},()=>
  recoverQaCreditLocked(ports(userId,workspaceId),userId));
}
/** Explicit development-only opt-in for isolated browser homologation.
 * Default and production builds remain read-only for card creation. */
export function stage10CreditFormQaEnabled(){
 return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_CREDIT_FORM==='true';
}
export async function createStage10QaCreditWithDurableReadback(userId:string,input:CreditCreateInput):Promise<CreditCreateResult>{
 if(!stage10CreditFormQaEnabled()||!sameSession(userId)||!window.navigator.locks||!crypto.randomUUID)return {phase:'blocked',reason:'QA_CREDIT_GATE_OR_LOCK_UNAVAILABLE'};
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  if(hasOtherQaReservation(window.localStorage,userId,'create'))return {phase:'blocked',reason:'QA_PREVIOUS_EDIT_UNCONFIRMED'};
  if(!await verifyGate(userId,input.workspaceId))return {phase:'blocked',reason:'QA_CREDIT_GATE_CLOSED'};
  return createQaCreditLocked({...ports(userId,input.workspaceId),
   submit:payload=>authenticatedRequest<unknown>('/cards/stage10-qa-purchases',
    {method:'POST',body:JSON.stringify(payload),cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false}),
  },userId,input,crypto.randomUUID());
 });
}
