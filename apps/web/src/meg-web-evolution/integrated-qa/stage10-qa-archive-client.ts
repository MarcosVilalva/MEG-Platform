import {authenticatedRequest,readSession} from '../../app/auth-client';
import {stage10LocalQaWriteOptIn} from './stage10-qa-monetary-create';
import {withQaCreationLocks} from './stage10-qa-mutation-reservation';
import {submitArchiveLocked,pendingArchive} from './stage10-qa-archive-contract';
import {editReadbackPath} from './stage10-qa-edit-readback-contract';
import {recoverQaDurableEdit} from './stage10-qa-durable-edit';
export function stage10ArchiveEnabled(){return stage10LocalQaWriteOptIn()&&import.meta.env.VITE_STAGE10_QA_ARCHIVE==='true';}
const same=(userId:string)=>stage10LocalQaWriteOptIn()&&readSession()?.user?.id===userId;
export function pendingQaArchiveForUser(userId:string){try{return pendingArchive(window.localStorage,userId);}catch{return false;}}
async function gate(userId:string,workspaceId:string){
 const g=await authenticatedRequest<{protocol:string;allowed:boolean;workspaceId?:string;revision:number|null;archiveSupported?:boolean}>('/app-state/stage10-qa-write-gate',{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 if(!same(userId)||!g.allowed||g.protocol!=='meg-stage10-qa-transactional-mirror-v1'||g.workspaceId!==workspaceId||!g.archiveSupported||g.revision===null||!Number.isSafeInteger(g.revision))throw Error('QA_ARCHIVE_GATE_CLOSED');
 return g.revision;
}
export async function submitStage10QaArchive(userId:string,workspaceId:string,eventId:string,expectedUpdatedAt:string){
 if(!stage10ArchiveEnabled()||!same(userId)||!window.navigator.locks||!crypto.randomUUID)throw Error('QA_ARCHIVE_GATE_OR_LOCK_UNAVAILABLE');
 return withQaCreationLocks(window.navigator.locks,userId,async()=>{
  const expectedRevision=await gate(userId,workspaceId),operationId=crypto.randomUUID();
  return submitArchiveLocked({storage:window.localStorage,sessionMatches:()=>same(userId),
   submit:body=>authenticatedRequest('/finance/events/'+encodeURIComponent(eventId)+'/stage10-qa-archive',{method:'POST',body:JSON.stringify(body),cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false}),
   lookup:i=>authenticatedRequest(editReadbackPath(eventId,operationId,i),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false})},userId,eventId,{workspaceId,operationId,expectedUpdatedAt,expectedRevision});
 });
}
export async function recoverStage10QaArchive(userId:string,workspaceId:string){
 if(!same(userId)||!workspaceId)return 'blocked' as const;
 return recoverQaDurableEdit(userId,()=>same(userId),async i=>{
  if(i.readback?.kind!=='archive'||i.readback.workspaceId!==workspaceId)return {status:'blocked'};
  await gate(userId,workspaceId);
  return authenticatedRequest(editReadbackPath(i.eventId,i.operationId,i.readback),{cache:'no-store'},{expectedUserId:userId,retryUnauthorized:false});
 });
}
