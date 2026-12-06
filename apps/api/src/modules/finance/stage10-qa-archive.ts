import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {Prisma,prisma} from '@meg/database';
import {resolveWorkspaceContext} from '../workspaces/service';
import {stage10QaArchiveEnabled} from './stage10-qa-archive-gate';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {mutationRequestHash} from '../app-state/mutation-receipt';
import {archiveFinancialEventsBulkProtected} from './event-bulk-mutation';
import {FinancialEventMutationError} from './event-mutation';
const version=z.string().datetime().refine(v=>new Date(v).toISOString()===v);
const id=z.string().min(1).max(128);
const payload=z.object({workspaceId:id,expectedRevision:z.number().int().nonnegative(),expectedUpdatedAt:version,operationId:z.guid()}).strict();
const query=z.object({workspaceId:id,eventId:id,expectedRevision:z.coerce.number().int().nonnegative(),expectedUpdatedAt:version,requestHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
export function qaArchiveHash(eventId:string,p:{workspaceId:string;expectedRevision:number;expectedUpdatedAt:string}){
 return mutationRequestHash({ids:[eventId],archive:true,expectedUpdatedAtById:{[eventId]:p.expectedUpdatedAt},protocol:'meg-stage10-qa-archive-v1',workspaceId:p.workspaceId,expectedRevision:p.expectedRevision});
}
export function registerStage10QaArchive(app:FastifyInstance){
 if(!stage10QaArchiveEnabled())return;
 app.post('/events/:eventId/stage10-qa-archive',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  if(!stage10QaArchiveEnabled())return reply.code(403).send({error:'QA_ARCHIVE_GATE_CLOSED'});
  const p=z.object({eventId:id}).strict().safeParse(request.params),b=payload.safeParse(request.body);
  if(!p.success||!b.success)return reply.code(400).send({error:'INVALID_QA_ARCHIVE'});
  const eventId=p.data.eventId,{workspaceId,expectedRevision,expectedUpdatedAt,operationId}=b.data;
  try{return await archiveFinancialEventsBulkProtected(request.user.sub,{ids:[eventId],expectedUpdatedAtById:{[eventId]:expectedUpdatedAt},operationId},{workspaceId,expectedRevision});}
  catch(error){
   if(error instanceof Error&&error.message==='WORKSPACE_ACCESS_REQUIRED')return reply.code(403).send({error:'WORKSPACE_ACCESS_REQUIRED'});
   if(!(error instanceof FinancialEventMutationError))throw error;
   const safe=['FINANCIAL_EVENT_STALE_VERSION','FINANCIAL_EVENT_LINKED_DOMAIN','INSUFFICIENT_ACCOUNT_BALANCE','QA_ARCHIVE_REVISION_CONFLICT','QA_ARCHIVE_DOMAIN_UNSUPPORTED'].includes(error.code);
   return reply.code(error.code==='QA_ARCHIVE_CONTEXT_INVALID'?403:409).send({error:error.code,...(safe?{disposition:'rejected-before-commit',workspaceId,eventId,operationId,requestHash:qaArchiveHash(eventId,b.data)}:{})});
  }
 });
 app.get('/events/stage10-qa-archive-operation/:operationId',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!stage10QaArchiveEnabled())return reply.code(403).send({error:'QA_ARCHIVE_GATE_CLOSED'});
  const p=z.object({operationId:z.guid()}).strict().safeParse(request.params),q=query.safeParse(request.query);
  if(!p.success||!q.success)return reply.code(400).send({error:'INVALID_QA_ARCHIVE_QUERY'});
  const {workspaceId,eventId,expectedRevision,expectedUpdatedAt,requestHash}=q.data,operationId=p.data.operationId,actor=request.user.sub;
  let ctx;try{ctx=await resolveWorkspaceContext(actor,{allowLegacyBootstrap:false});}catch(error){if(error instanceof Error&&error.message==='WORKSPACE_ACCESS_REQUIRED')return reply.code(403).send({error:'WORKSPACE_ACCESS_REQUIRED'});throw error;}
  if(ctx.workspaceId!==workspaceId||ctx.membership.role!=='ADMIN')return reply.code(403).send({error:'WORKSPACE_CONTEXT_CHANGED'});
  const owner=ctx.workspace.ownerId;
  return prisma.$transaction(async tx=>{
   const blocked={status:'blocked',reason:'QA_ARCHIVE_PROOF_INCONSISTENT'};
   if(requestHash!==qaArchiveHash(eventId,q.data))return blocked;
   const member=await tx.workspaceMember.findFirst({where:{workspaceId,userId:actor,role:'ADMIN',status:'ACTIVE',isActive:true,workspace:{isActive:true,ownerId:owner}},select:{id:true}});
   const state=await tx.appState.findUnique({where:{workspaceId},select:{state:true,revision:true}});
   if(!member||!state||!isNormalizedPrimary(state.state))return blocked;
   const receipt=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId,operationId}}});
   if(!receipt||receipt.expiresAt<=new Date())return {status:'pending',reason:'RECEIPT_NOT_FOUND_OR_EXPIRED'};
   if(state.revision<expectedRevision+1)return blocked;
   const response=obj(receipt.response);
   if(receipt.mutationType!=='STAGE10_QA_WEB_ARCHIVE'||receipt.requestHash!==requestHash||receipt.revision!==expectedRevision+1||response.id!==eventId||response.workspaceId!==workspaceId||response.revision!==receipt.revision||typeof response.archivedAt!=='string')return blocked;
   const event=await tx.financialEvent.findFirst({where:{id:eventId,userId:owner,workspaceId,status:'archived'},include:{ledgerEntries:true}});
   const rows=obj(state.state).transactions;
   if(!event||event.legacyTransactionId!==eventId||event.archivedAt?.toISOString()!==response.archivedAt||event.ledgerEntries.length!==0||!Array.isArray(rows)||rows.some(row=>obj(row).id===eventId))return blocked;
   const audits=await tx.auditLog.findMany({where:{userId:actor,entity:'FinancialEvent',entityId:eventId,action:'FINANCIAL_EVENT_ARCHIVED',metadata:{contains:'"operationId":"'+operationId+'"'}},select:{metadata:true}});
   const verified=audits.filter(row=>{try{const a=JSON.parse(row.metadata??'null'),c=a?.context;return c?.protocol==='meg-stage10-qa-archive-v1'&&c?.operationId===operationId&&c?.workspaceId===workspaceId&&c?.expectedRevision===expectedRevision&&a?.before?.id===eventId&&a?.before?.updatedAt===expectedUpdatedAt&&a?.after?.id===eventId&&a?.after?.archivedAt===response.archivedAt;}catch{return false;}});
   if(verified.length!==1)return blocked;
   return {status:'found',operationId,workspaceId,eventId,requestHash,archivedAt:response.archivedAt,revision:receipt.revision};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
}
