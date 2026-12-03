import {Prisma,prisma} from '@meg/database';
import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import {resolveWorkspaceContext} from '../workspaces/service';
import {verifyStage10EditReadback,type EditReadbackKind} from './stage10-qa-edit-readback-contract';

const paramsSchema=z.object({operationId:z.guid()}).strict();
const querySchema=z.object({
 eventId:z.string().min(1).max(128),legacyTransactionId:z.string().min(1).max(256),
 requestHash:z.string().regex(/^[a-f0-9]{64}$/),
 expectedRevision:z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-1),
 expectedUpdatedAt:z.string().datetime({offset:true}),
}).strict();
/** Both callers must supply their existing isolated runtime gate. No bootstrap. */
export function registerStage10EditReadback(
 app:FastifyInstance,path:string,kind:EditReadbackKind,enabled:()=>boolean,
){
 const roles:('ADMIN'|'MANAGER')[]=kind==='monetary'?['ADMIN']:['ADMIN','MANAGER'];
 app.get(path,{preHandler:app.authorize(roles)},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!enabled())return reply.code(403).send({error:'STAGE10_QA_WRITE_DISABLED'});
  const params=paramsSchema.safeParse(request.params),query=querySchema.safeParse(request.query);
  if(!params.success||!query.success)return reply.code(400).send({error:'INVALID_EDIT_READBACK_QUERY'});
  let ctx;
  try{ctx=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});}
  catch(error){
   if(error instanceof Error&&error.message==='WORKSPACE_ACCESS_REQUIRED')
    return reply.code(403).send({error:'WORKSPACE_ACCESS_REQUIRED'});
   throw error;
  }
  if(ctx.membership.role!=='ADMIN'&&(kind==='monetary'||ctx.membership.role!=='MANAGER'))
   return reply.code(403).send({error:'WORKSPACE_EDIT_ROLE_REQUIRED'});
  const actorId=request.user.sub,workspaceId=ctx.workspaceId,ownerId=ctx.workspace.ownerId;
  const operationId=params.data.operationId;
  return prisma.$transaction(async tx=>{
   const receipt=await tx.cloudMutationReceipt.findUnique({
    where:{workspaceId_operationId:{workspaceId,operationId}},
    select:{workspaceId:true,operationId:true,requestHash:true,mutationType:true,revision:true,response:true,expiresAt:true},
   });
   if(!receipt||receipt.expiresAt<=new Date())
    return {status:'pending',reason:'RECEIPT_NOT_FOUND_OR_EXPIRED'};
   const event=await tx.financialEvent.findFirst({
    where:{id:query.data.eventId,workspaceId,userId:ownerId,archivedAt:null},
    select:{id:true,legacyTransactionId:true,workspaceId:true,userId:true,updatedAt:true,archivedAt:true,type:true},
   });
   const audits=await tx.auditLog.findMany({
    where:{userId:actorId,entity:'FinancialEvent',entityId:query.data.eventId,
     action:'FINANCIAL_EVENT_UPDATED',metadata:{contains:'"operationId":"'+operationId+'"'}},
    select:{userId:true,entity:true,entityId:true,action:true,metadata:true},
   });
   return verifyStage10EditReadback({kind,query:query.data,actorId,workspaceId,ownerId,
    operationId,receipt,event,audits,now:new Date()});
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
}
