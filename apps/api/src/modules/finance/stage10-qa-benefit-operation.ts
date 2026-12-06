import {Prisma,prisma} from '@meg/database';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {isBenefitPaymentMethod} from './financial-policy';

const paramsSchema=z.object({operationId:z.string().uuid()}).strict();
const querySchema=z.object({
 workspaceId:z.string().min(1).max(128),month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
 requestHash:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
function record(value:unknown):Record<string,unknown>|null{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}
/** Read-only recovery of the precise original benefit operation. No writer or replay. */
export function registerStage10QaBenefitOperation(app:FastifyInstance,enabled:()=>boolean){
 for(const kind of ['create','update'] as const){
 const path=kind==='create'?'/stage10-qa-benefit-events/operation/:operationId':'/stage10-qa-benefit-events/edit-operation/:operationId';
 app.get(path,{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');
  const denied=()=>reply.code(403).send({error:'STAGE10_QA_BENEFIT_DISABLED_OR_CONTEXT_MISMATCH'});
  if(!enabled())return denied();
  const p=paramsSchema.safeParse(request.params),q=(kind==='create'?querySchema:querySchema.extend({eventId:z.string().min(1),expectedUpdatedAt:z.string().datetime()})).safeParse(request.query);
  if(!p.success||!q.success)return reply.code(400).send({error:'INVALID_QA_BENEFIT_OPERATION_QUERY'});
  const {operationId}=p.data,{workspaceId,month,requestHash}=q.data;
  const actorId=request.user.sub;
  let ctx;
  try{ctx=await resolveWorkspaceContext(actorId,{allowLegacyBootstrap:false});}
  catch(error){if(error instanceof Error&&error.message==='WORKSPACE_ACCESS_REQUIRED')return denied();throw error;}
  if(ctx.workspaceId!==workspaceId||ctx.membership.role!=='ADMIN')return denied();
  const ownerId=ctx.workspace.ownerId;
  return prisma.$transaction(async tx=>{
   const blocked={status:'blocked',reason:'RECEIPT_BENEFIT_EVENT_INCONSISTENT'};
   const member=await tx.workspaceMember.findFirst({where:{workspaceId,userId:actorId,isActive:true,status:'ACTIVE',role:'ADMIN',workspace:{isActive:true,ownerId}},select:{id:true}});
   const state=await tx.appState.findUnique({where:{workspaceId},select:{state:true}});
   if(!member||!state||!isNormalizedPrimary(state.state))return blocked;
   const receipt=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId,operationId}}});
   if(!receipt||receipt.expiresAt<=new Date())return {status:'pending',reason:'RECEIPT_NOT_FOUND_OR_EXPIRED'};
   if(receipt.mutationType!==(kind==='create'?'BENEFIT_EVENT_CREATE':'BENEFIT_EVENT_UPDATE')||receipt.requestHash!==requestHash)return blocked;
   const saved=record(receipt.response);
   if(!saved||typeof saved.id!=='string'||saved.workspaceId!==workspaceId||saved.userId!==ownerId||
      typeof saved.date!=='string'||saved.date.slice(0,7)!==month||
      (saved.type!=='income'&&saved.type!=='expense')||saved.status!=='paid')return blocked;
   if(kind==='update'&&(!('eventId' in q.data)||q.data.eventId!==saved.id))return blocked;
   const event=await tx.financialEvent.findFirst({
    where:{id:saved.id,workspaceId,userId:ownerId,archivedAt:null},
    include:{account:{select:{type:true}},paymentMethod:{select:{name:true}},ledgerEntries:true},
   });
   if(!event||event.status!=='paid'||event.type!==saved.type||event.description!==saved.description||
     event.date.toISOString()!==saved.date||event.updatedAt.toISOString()!==saved.updatedAt||
     event.competence!==saved.competence||event.accountId!==saved.accountId||event.categoryId!==(saved.categoryId??null)||
     event.paymentMethodId!==saved.paymentMethodId||event.notes!==(saved.notes??null)||
     String(event.amount)!==String(saved.amount)||String(event.signedAmount)!==String(saved.signedAmount)||
     String(event.account?.type).trim().toUpperCase()!=='BENEFIT'||!isBenefitPaymentMethod(event.paymentMethod?.name)||
     !Array.isArray(saved.ledgerEntries)||saved.ledgerEntries.length!==1||event.ledgerEntries.length!==1)return blocked;
   const oldLedger=record(saved.ledgerEntries[0]),ledger=event.ledgerEntries[0];
   if(!oldLedger||ledger.id!==oldLedger.id||ledger.eventId!==event.id||ledger.eventId!==oldLedger.eventId||
     ledger.accountId!==event.accountId||ledger.accountId!==oldLedger.accountId||
     ledger.date.toISOString()!==oldLedger.date||ledger.memo!==oldLedger.memo||
     String(ledger.debit)!==String(oldLedger.debit)||String(ledger.credit)!==String(oldLedger.credit))return blocked;
   const audits=await tx.auditLog.findMany({where:{userId:actorId,entity:'FinancialEvent',entityId:event.id,
    action:kind==='create'?'BENEFIT_EVENT_CREATED':'BENEFIT_EVENT_UPDATED',metadata:{contains:'"operationId":"'+operationId+'"'}},select:{metadata:true}});
   const verified=audits.some(row=>{
    try{
     const audit=record(JSON.parse(row.metadata??''));
     const context=record(audit?.context),after=record(audit?.after);
     return context?.workspaceId===workspaceId&&context?.operationId===operationId&&context?.contract==='benefit'&&after?.id===event.id&&
      (kind==='create'||('expectedUpdatedAt' in q.data&&record(audit?.before)?.updatedAt===q.data.expectedUpdatedAt&&after?.updatedAt===saved.updatedAt));
    }catch{return false;}
   });
   if(!verified)return blocked;
   return {status:'found',operationId,workspaceId,requestHash,eventId:event.id,date:event.date.toISOString().slice(0,10),...(kind==='update'?{updatedAt:event.updatedAt.toISOString()}:{})};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
 }
}
