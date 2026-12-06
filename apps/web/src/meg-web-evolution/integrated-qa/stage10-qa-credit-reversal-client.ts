import {authenticatedRequest,readSession} from '../../app/auth-client';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';
import {qaEditReservationKey,withQaCreationLocks} from './stage10-qa-mutation-reservation';
import {isQaCreditReversalReservation,recoverQaCreditReversalLocked,submitQaCreditReversalLocked,type ReversalIntent,type ReversalResult} from './stage10-qa-credit-durable-reversal';
import {reversalPath,reversalReceiptPath,reversalSnapshotPath,validateReversalSnapshot,type ReversalTarget,type ReversalFields} from './stage10-qa-credit-reversal-contract';
type Gate={protocol:string;allowed:boolean;workspaceId?:string;creditReversalSupported?:boolean;creditReversalReadbackSupported?:boolean};
const same=(u:string)=>stage10LocalQaWriteOptIn()&&readSession()?.user?.id===u;
export function stage10CreditReversalQaEnabled(){return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_CREDIT_REVERSAL==='true';}
export function pendingQaCreditReversalForUser(userId:string){try{return isQaCreditReversalReservation(window.localStorage,userId);}catch{return false;}}
async function gate(userId:string,workspaceId:string){
 if(!same(userId)||!workspaceId)return null;
 const g=await authenticatedRequest<Gate>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 return same(userId)&&g.allowed===true&&g.protocol==='meg-stage10-qa-transactional-mirror-v1'&&g.workspaceId===workspaceId&&g.creditReversalReadbackSupported===true?g:null;
}
function ports(userId:string,workspaceId:string){
 return {storage:window.localStorage,sessionMatches:()=>same(userId),lookup:async(i:ReversalIntent)=>{
  if(i.workspaceId!==workspaceId||!await gate(userId,workspaceId))return {status:'blocked'};
  return authenticatedRequest<unknown>(reversalReceiptPath(i.operationId,i),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 }};
}
export async function recoverStage10QaCreditReversal(userId:string,workspaceId:string|null):Promise<ReversalResult>{
 if(!same(userId)||!workspaceId||!window.navigator.locks)return {phase:'blocked',reason:'REVERSAL_GATE_OR_LOCK_UNAVAILABLE'};
 return window.navigator.locks.request(qaEditReservationKey(userId),{mode:'exclusive'},()=>recoverQaCreditReversalLocked(ports(userId,workspaceId),userId));
}
export async function submitStage10QaCreditReversal(userId:string,target:ReversalTarget,fields:ReversalFields):Promise<ReversalResult>{
 if(!stage10CreditReversalQaEnabled()||!same(userId)||!window.navigator.locks||!crypto.randomUUID)return {phase:'blocked',reason:'REVERSAL_GATE_OR_LOCK_UNAVAILABLE'};
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  if(!(await gate(userId,target.workspaceId))?.creditReversalSupported)return {phase:'blocked',reason:'REVERSAL_GATE_CLOSED'};
  return submitQaCreditReversalLocked({...ports(userId,target.workspaceId),submit:(eventId,body)=>authenticatedRequest<unknown>(reversalPath(eventId),{method:'POST',body:JSON.stringify(body),cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false})},userId,target,fields,crypto.randomUUID());
 });
}

export async function loadStage10QaCreditReversalSnapshot(userId:string,workspaceId:string,sourcePurchaseId:string,cardId:string,signal:AbortSignal){
 if(!stage10CreditReversalQaEnabled()||!same(userId)||signal.aborted)throw Error('REVERSAL_GATE_CLOSED');
 const g=await gate(userId,workspaceId);
 if(!g?.creditReversalSupported||signal.aborted)throw Error('REVERSAL_GATE_CLOSED');
 const raw=await authenticatedRequest<unknown>(reversalSnapshotPath(sourcePurchaseId,workspaceId),{cache:'no-store',signal},{expectedUserId:userId,retryUnauthorized:false});
 if(!same(userId)||signal.aborted)throw Error('REVERSAL_CONTEXT_CHANGED');
 return validateReversalSnapshot(raw,workspaceId,sourcePurchaseId,cardId);
}
