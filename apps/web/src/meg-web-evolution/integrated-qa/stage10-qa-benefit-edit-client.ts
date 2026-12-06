import {authenticatedRequest,readSession} from '../../app/auth-client';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';
import {qaEditReservationKey,withQaCreationLocks} from './stage10-qa-mutation-reservation';
import {isQaBenefitEditReservation,recoverQaBenefitEditLocked,submitQaBenefitEditLocked,type BenefitEditIntent,type BenefitEditResult} from './stage10-qa-benefit-durable-edit';
import {benefitEditPath,benefitEditReadbackPath,validateBenefitEditSnapshot,type BenefitEditTarget,type BenefitEditFields} from './stage10-qa-benefit-edit-contract';
type Gate={protocol:string;allowed:boolean;workspaceId?:string;benefitEditSupported?:boolean;benefitEditReadbackSupported?:boolean;benefitBinding?:{accountId:string;paymentMethodId:string}|null};
const session=(userId:string)=>stage10LocalQaWriteOptIn()&&readSession()?.user?.id===userId;
async function gate(userId:string,workspaceId:string){
 if(!session(userId)||!workspaceId)return null;
 const g=await authenticatedRequest<Gate>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 return session(userId)&&g.allowed===true&&g.protocol==='meg-stage10-qa-transactional-mirror-v1'&&g.workspaceId===workspaceId&&g.benefitEditReadbackSupported===true?g:null;
}
export function stage10BenefitEditQaEnabled(){return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_BENEFIT_EDIT==='true';}
export function pendingQaBenefitEditForUser(userId:string){try{return isQaBenefitEditReservation(window.localStorage,userId);}catch{return false;}}
function ports(userId:string,workspaceId:string){
 return {storage:window.localStorage,sessionMatches:()=>session(userId),lookup:async(i:BenefitEditIntent)=>{
  if(i.workspaceId!==workspaceId||!await gate(userId,workspaceId))return {status:'blocked'};
  return authenticatedRequest<unknown>(benefitEditReadbackPath(i.operationId,i),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 }};
}
export async function recoverStage10QaBenefitEdit(userId:string,workspaceId:string|null):Promise<BenefitEditResult>{
 if(!session(userId)||!workspaceId||!window.navigator.locks)return {phase:'blocked',reason:'BENEFIT_EDIT_GATE_OR_LOCK_UNAVAILABLE'};
 return window.navigator.locks.request(qaEditReservationKey(userId),{mode:'exclusive'},()=>recoverQaBenefitEditLocked(ports(userId,workspaceId),userId));
}
export async function submitStage10QaBenefitEdit(userId:string,target:BenefitEditTarget,changes:BenefitEditFields):Promise<BenefitEditResult>{
 if(!stage10BenefitEditQaEnabled()||!session(userId)||!window.navigator.locks||!crypto.randomUUID)return {phase:'blocked',reason:'BENEFIT_EDIT_GATE_OR_LOCK_UNAVAILABLE'};
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  const g=await gate(userId,target.workspaceId);
  if(!g?.benefitEditSupported||g.benefitBinding?.accountId!==target.accountId||g.benefitBinding?.paymentMethodId!==target.paymentMethodId)return {phase:'blocked',reason:'BENEFIT_EDIT_CATALOG_UNAVAILABLE'};
  return submitQaBenefitEditLocked({...ports(userId,target.workspaceId),submit:(eventId,payload)=>
   authenticatedRequest<unknown>(benefitEditPath(eventId),{method:'PATCH',body:JSON.stringify(payload),cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false})},userId,target,changes,crypto.randomUUID());
 });
}
export async function loadStage10QaBenefitEditSnapshot(userId:string,workspaceId:string,eventId:string,signal:AbortSignal){
 const g=await gate(userId,workspaceId);
 if(!stage10BenefitEditQaEnabled()||!g?.benefitEditSupported||!g.benefitBinding||signal.aborted)throw Error('BENEFIT_EDIT_GATE_CLOSED');
 const raw=await authenticatedRequest<unknown>(benefitEditPath(eventId)+'/edit-snapshot?'+new URLSearchParams({workspaceId}),{cache:'no-store',signal},{expectedUserId:userId,retryUnauthorized:false});
 if(!session(userId)||signal.aborted)throw Error('BENEFIT_EDIT_CONTEXT_CHANGED');
 return validateBenefitEditSnapshot(raw,workspaceId,eventId,g.benefitBinding);
}
