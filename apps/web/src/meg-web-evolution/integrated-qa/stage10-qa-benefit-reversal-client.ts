import {authenticatedRequest,readSession} from '../../app/auth-client';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';
import {qaEditReservationKey,withQaCreationLocks} from './stage10-qa-mutation-reservation';
import {isQaBenefitReversalReservation,recoverQaBenefitReversalLocked,submitQaBenefitReversalLocked,type ReversalIntent,type ReversalResult} from './stage10-qa-benefit-durable-reversal';
import {reversalPath,reversalReceiptPath,reversalSnapshotPath,validateReversalSnapshot,type ReversalTarget,type ReversalFields} from './stage10-qa-benefit-reversal-contract';
type Gate={protocol:string;allowed:boolean;workspaceId?:string;benefitReversalSupported?:boolean;benefitReversalReadbackSupported?:boolean;benefitBinding?:{accountId:string;paymentMethodId:string}|null};
const same=(u:string)=>stage10LocalQaWriteOptIn()&&readSession()?.user?.id===u;
export function stage10BenefitReversalQaEnabled(){return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_BENEFIT_REVERSAL==='true';}
export function pendingQaBenefitReversalForUser(userId:string){try{return isQaBenefitReversalReservation(window.localStorage,userId);}catch{return false;}}
async function gate(userId:string,workspaceId:string){
 if(!same(userId)||!workspaceId)return null;
 const g=await authenticatedRequest<Gate>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 return same(userId)&&g.allowed===true&&g.protocol==='meg-stage10-qa-transactional-mirror-v1'&&g.workspaceId===workspaceId&&g.benefitReversalReadbackSupported===true?g:null;
}
function ports(userId:string,workspaceId:string){
 return {storage:window.localStorage,sessionMatches:()=>same(userId),lookup:async(i:ReversalIntent)=>{
  if(i.workspaceId!==workspaceId||!await gate(userId,workspaceId))return {status:'blocked'};
  return authenticatedRequest<unknown>(reversalReceiptPath(i.operationId,i),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 }};
}
export async function recoverStage10QaBenefitReversal(userId:string,workspaceId:string|null):Promise<ReversalResult>{
 if(!same(userId)||!workspaceId||!window.navigator.locks)return {phase:'blocked',reason:'REVERSAL_GATE_OR_LOCK_UNAVAILABLE'};
 return window.navigator.locks.request(qaEditReservationKey(userId),{mode:'exclusive'},()=>recoverQaBenefitReversalLocked(ports(userId,workspaceId),userId));
}
export async function submitStage10QaBenefitReversal(userId:string,target:ReversalTarget,fields:ReversalFields):Promise<ReversalResult>{
 if(!stage10BenefitReversalQaEnabled()||!same(userId)||!window.navigator.locks||!crypto.randomUUID)return {phase:'blocked',reason:'REVERSAL_GATE_OR_LOCK_UNAVAILABLE'};
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  if(!(await gate(userId,target.workspaceId))?.benefitReversalSupported)return {phase:'blocked',reason:'REVERSAL_GATE_CLOSED'};
  return submitQaBenefitReversalLocked({...ports(userId,target.workspaceId),submit:(eventId,body)=>authenticatedRequest<unknown>(reversalPath(eventId),{method:'POST',body:JSON.stringify(body),cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false})},userId,target,fields,crypto.randomUUID());
 });
}

export async function loadStage10QaBenefitReversalSnapshot(userId:string,workspaceId:string,sourceEventId:string,signal:AbortSignal){
 if(!stage10BenefitReversalQaEnabled()||!same(userId)||signal.aborted)throw Error('REVERSAL_GATE_CLOSED');
 const g=await gate(userId,workspaceId);
 if(!g?.benefitReversalSupported||!g.benefitBinding||signal.aborted)throw Error('REVERSAL_GATE_CLOSED');
 const raw=await authenticatedRequest<unknown>(reversalSnapshotPath(sourceEventId,workspaceId),{cache:'no-store',signal},{expectedUserId:userId,retryUnauthorized:false});
 if(!same(userId)||signal.aborted)throw Error('REVERSAL_CONTEXT_CHANGED');
 return validateReversalSnapshot(raw,workspaceId,sourceEventId,g.benefitBinding);
}
