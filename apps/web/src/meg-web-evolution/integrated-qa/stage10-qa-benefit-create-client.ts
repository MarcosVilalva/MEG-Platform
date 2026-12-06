/** Isolated browser adapter; same locks and reservation as monetary and credit. */
import {authenticatedRequest,readSession} from '../../app/auth-client';
import {qaCreateReservationKey} from './stage10-qa-create-reservation-key';
import {withQaCreationLocks,hasOtherQaReservation} from './stage10-qa-mutation-reservation';
import {createQaBenefitLocked,recoverQaBenefitLocked,isQaBenefitReservation,type BenefitCreateResult} from './stage10-qa-benefit-durable-create';
import {benefitReadbackPath,type BenefitCreateInput,type BenefitReadbackIdentity} from './stage10-qa-benefit-readback-contract';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';
type Gate={protocol:string;allowed:boolean;workspaceId?:string;benefitSupported?:boolean;benefitReadbackSupported?:boolean;
 benefitBinding?:{accountId:string;paymentMethodId:string}|null};
const sameSession=(userId:string)=>stage10LocalQaWriteOptIn()&&readSession()?.user?.id===userId;
async function verifyGate(userId:string,workspaceId:string):Promise<Gate|null>{
 if(!sameSession(userId)||!workspaceId)return null;
 const gate=await authenticatedRequest<Gate>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 return sameSession(userId)&&gate.protocol==='meg-stage10-qa-transactional-mirror-v1'&&gate.allowed===true&&
   gate.benefitReadbackSupported===true&&gate.workspaceId===workspaceId?gate:null;
}
export function stage10BenefitFormQaEnabled(){return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_BENEFIT_FORM==='true';}
export function pendingQaBenefitForUser(userId:string){
 if(!stage10LocalQaWriteOptIn())return false;
 try{return isQaBenefitReservation(window.localStorage,userId);}catch{return false;}
}
function ports(userId:string,workspaceId:string){
 return {storage:window.localStorage,sessionMatches:()=>sameSession(userId),
  lookup:async(intent:BenefitReadbackIdentity&{operationId:string})=>{
   if(intent.workspaceId!==workspaceId||!await verifyGate(userId,workspaceId))return {status:'blocked'};
   // Pass only the three allowed query fields; reservation has local metadata.
   return authenticatedRequest<unknown>(benefitReadbackPath(intent.operationId,{workspaceId,month:intent.month,requestHash:intent.requestHash}),
    {cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
  }};
}
export async function recoverStage10QaBenefitWithoutPayload(userId:string,workspaceId:string|null):Promise<BenefitCreateResult>{
 if(!sameSession(userId)||!workspaceId||!window.navigator.locks)return {phase:'blocked',reason:'QA_BENEFIT_GATE_OR_LOCK_UNAVAILABLE'};
 return window.navigator.locks.request(qaCreateReservationKey(userId),{mode:'exclusive'},()=>
  recoverQaBenefitLocked(ports(userId,workspaceId),userId));
}
export async function createStage10QaBenefitWithDurableReadback(userId:string,input:BenefitCreateInput):Promise<BenefitCreateResult>{
 if(!stage10BenefitFormQaEnabled()||!sameSession(userId)||!window.navigator.locks||!crypto.randomUUID)
  return {phase:'blocked',reason:'QA_BENEFIT_GATE_OR_LOCK_UNAVAILABLE'};
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  if(hasOtherQaReservation(window.localStorage,userId,'create'))return {phase:'blocked',reason:'QA_PREVIOUS_EDIT_UNCONFIRMED'};
  const gate=await verifyGate(userId,input.workspaceId);
  if(!gate?.benefitSupported||gate.benefitBinding?.accountId!==input.accountId||gate.benefitBinding?.paymentMethodId!==input.paymentMethodId)
   return {phase:'blocked',reason:'QA_BENEFIT_CATALOG_UNAVAILABLE'};
  return createQaBenefitLocked({...ports(userId,input.workspaceId),
    submit:payload=>authenticatedRequest<unknown>('/finance/stage10-qa-benefit-events',
     {method:'POST',body:JSON.stringify(payload),cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false}),
   },userId,input,crypto.randomUUID());
 });
}
