import {authenticatedRequest,readSession} from '../../app/auth-client';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';
import {withQaCreationLocks} from './stage10-qa-mutation-reservation';
import {submitIncomeEditLocked,pendingIncomeEdit,type IncomeEditRequest} from './stage10-qa-income-edit-contract';
import {editReadbackPath} from './stage10-qa-edit-readback-contract';
import {recoverQaDurableEdit} from './stage10-qa-durable-edit';
export function stage10IncomeEditEnabled(){return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_INCOME_EDIT==='true';}
const same=(userId:string)=>stage10LocalQaWriteOptIn()&&readSession()?.user?.id===userId;
export function pendingQaIncomeEditForUser(userId:string){try{return pendingIncomeEdit(window.localStorage,userId);}catch{return false;}}
type Gate={protocol:string;allowed:boolean;workspaceId?:string;revision:number|null;incomeEditSupported?:boolean;incomeEditReadbackSupported?:boolean;incomePaymentMethodIds?:string[]};
async function gate(userId:string,workspaceId:string){
 const g=await authenticatedRequest<Gate>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 if(!same(userId)||!g.allowed||g.protocol!=='meg-stage10-qa-transactional-mirror-v1'||g.workspaceId!==workspaceId||!g.incomeEditReadbackSupported)throw Error('QA_INCOME_EDIT_GATE_CLOSED');
 return g;
}
export async function submitStage10QaIncomeEdit(userId:string,workspaceId:string,eventId:string,expectedUpdatedAt:string,fields:Omit<IncomeEditRequest,'workspaceId'|'operationId'|'expectedUpdatedAt'|'expectedRevision'>){
 if(!stage10IncomeEditEnabled()||!same(userId)||!window.navigator.locks||!crypto.randomUUID)throw Error('QA_INCOME_EDIT_GATE_OR_LOCK_UNAVAILABLE');
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  const g=await gate(userId,workspaceId);
  if(!g.incomeEditSupported||!g.incomePaymentMethodIds?.includes(fields.paymentMethodId)||g.revision===null||!Number.isSafeInteger(g.revision))throw Error('QA_INCOME_EDIT_CATALOG_UNAVAILABLE');
  const operationId=crypto.randomUUID();
  const request={...fields,workspaceId,operationId,expectedUpdatedAt,expectedRevision:g.revision};
  return submitIncomeEditLocked({storage:window.localStorage,sessionMatches:()=>same(userId),
   submit:body=>authenticatedRequest('/finance/events/'+encodeURIComponent(eventId)+'/stage10-qa-income-edit',{method:'PATCH',body:JSON.stringify(body),cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false}),
   lookup:i=>authenticatedRequest(editReadbackPath(eventId,operationId,i),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false})},userId,eventId,request);
 });
}
export async function recoverStage10QaIncomeEdit(userId:string,workspaceId:string){
 if(!same(userId)||!workspaceId)return 'blocked' as const;
 return recoverQaDurableEdit(userId,()=>same(userId),async i=>{
  if(i.readback?.kind!=='income'||i.readback.workspaceId!==workspaceId)return {status:'blocked'};
  await gate(userId,workspaceId);
  return authenticatedRequest(editReadbackPath(i.eventId,i.operationId,i.readback),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 });
}
