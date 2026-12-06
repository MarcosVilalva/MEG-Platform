import {benefitReversalLink,linkedBenefitReversals} from './benefit-reversal-link';
import {mutationRequestHash} from '../app-state/mutation-receipt';
import type {FastifyInstance,FastifyReply} from 'fastify';
import {z} from 'zod';
import {BenefitEventMutationError,updateBenefitEventProtected} from './benefit-event-mutation';
import {resolveWorkspaceContext} from '../workspaces/service';
import {prisma,Prisma} from '@meg/database';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {stage10QaBenefitCatalog} from './stage10-qa-benefit-catalog';

const params=z.object({eventId:z.string().min(1).max(128)}).strict();
const query=z.object({workspaceId:z.string().min(1).max(128)}).strict();
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;});
const amount=z.string().regex(/^(0|[1-9]\d*)\.\d{2}$/).refine(v=>{const c=Number(v.replace('.',''));return Number.isSafeInteger(c)&&c>0&&Math.round(Number(v)*100)===c;});
const version=z.string().datetime().refine(v=>new Date(v).toISOString()===v);
const schema=z.object({workspaceId:z.string().min(1).max(128),operationId:z.string().uuid(),
 expectedUpdatedAt:version,description:z.string().trim().min(2).max(160),date,amountDecimal:amount,
 accountId:z.string().min(1),paymentMethodId:z.string().min(1),categoryId:z.string().min(1),
 notes:z.string().trim().max(1000)}).strict();
const denied=(reply:FastifyReply)=>reply.code(403).send({error:'STAGE10_QA_BENEFIT_DISABLED_OR_CONTEXT_MISMATCH'});
export function registerStage10QaBenefitEdit(app:FastifyInstance,enabled:()=>boolean){
 app.get('/stage10-qa-benefit-events/:eventId/edit-snapshot',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!enabled())return denied(reply);
  const p=params.safeParse(request.params),q=query.safeParse(request.query);
  if(!p.success||!q.success)return reply.code(400).send({error:'INVALID_QA_BENEFIT_EDIT_QUERY'});
  const ctx=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
  if(ctx.workspaceId!==q.data.workspaceId||ctx.membership.role!=='ADMIN')return denied(reply);
  return prisma.$transaction(async tx=>{
   const state=await tx.appState.findUnique({where:{workspaceId:ctx.workspaceId},select:{state:true}});
   const member=await tx.workspaceMember.findFirst({where:{workspaceId:ctx.workspaceId,userId:request.user.sub,role:'ADMIN',status:'ACTIVE',isActive:true,workspace:{isActive:true,ownerId:ctx.workspace.ownerId}},select:{id:true}});
   if(!member||!state||!isNormalizedPrimary(state.state))return denied(reply);
   const binding=await stage10QaBenefitCatalog(tx,ctx.workspace.ownerId);
   if(!binding.ready)return reply.code(409).send({error:'QA_BENEFIT_CATALOG_UNAVAILABLE'});
   const e=await tx.financialEvent.findFirst({where:{id:p.data.eventId,workspaceId:ctx.workspaceId,userId:ctx.workspace.ownerId,archivedAt:null,
    type:'expense',status:'paid',legacyTransactionId:null,accountId:binding.accountId,paymentMethodId:binding.paymentMethodId},include:{ledgerEntries:true}});
   if(!e||!e.categoryId||e.ledgerEntries.length!==1||e.ledgerEntries[0].accountId!==e.accountId||
     Number(e.ledgerEntries[0].debit)!==0||String(e.ledgerEntries[0].credit)!==String(e.amount)||
     Number(e.signedAmount)!==-Number(e.amount)||e.ledgerEntries[0].date.getTime()!==e.date.getTime())
     return reply.code(404).send({error:'QA_BENEFIT_EDIT_SCOPE_INVALID'});
   if(benefitReversalLink(e.sourcePayload)||await tx.financialEvent.findFirst({where:linkedBenefitReversals(ctx.workspaceId,e.id),select:{id:true}}))return reply.code(409).send({error:'QA_BENEFIT_REVERSAL_LINK_PROTECTED'});
   return {workspaceId:ctx.workspaceId,eventId:e.id,expectedUpdatedAt:e.updatedAt.toISOString(),description:e.description,
    date:e.date.toISOString().slice(0,10),amountDecimal:e.amount.toFixed(2),categoryId:e.categoryId,accountId:e.accountId,
    paymentMethodId:e.paymentMethodId,notes:e.notes??'',type:'expense',status:'paid'};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
 app.patch('/stage10-qa-benefit-events/:eventId',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  if(!enabled())return denied(reply);
  const p=params.safeParse(request.params),b=schema.safeParse(request.body);
  if(!p.success||!b.success)return reply.code(400).send({error:'INVALID_QA_BENEFIT_EDIT'});
  const {workspaceId,amountDecimal,...input}=b.data;
  const ctx=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
  if(ctx.workspaceId!==workspaceId||ctx.membership.role!=='ADMIN')return denied(reply);
  const canonicalInput={...input,type:'expense' as const,amount:Number(amountDecimal)};
  const requestHash=mutationRequestHash({contract:'benefit-update',eventId:p.data.eventId,...canonicalInput,operationId:undefined});
  try{return await updateBenefitEventProtected(request.user.sub,p.data.eventId,canonicalInput,{expectedWorkspaceId:workspaceId});}
  catch(error){
   if(!(error instanceof BenefitEventMutationError))throw error;
   if(['WORKSPACE_CONTEXT_CHANGED','BENEFIT_WORKSPACE_WRITE_REQUIRED'].includes(error.code))return denied(reply);
   const safe=['FINANCIAL_EVENT_STALE_VERSION','INSUFFICIENT_BENEFIT_BALANCE','QA_BENEFIT_EDIT_SCOPE_INVALID','QA_BENEFIT_REVERSAL_LINK_PROTECTED','INVALID_CATEGORY','BENEFIT_CATEGORY_TYPE_MISMATCH'].includes(error.code);
   return reply.code(safe||error.code==='OPERATION_ID_REUSED'?409:error.code==='BENEFIT_EVENT_NOT_FOUND'?404:400)
    .send({...(error.details??{}),error:error.code,...(safe?{disposition:'rejected-before-commit',operationId:input.operationId,workspaceId,eventId:p.data.eventId,requestHash}:{})});
  }
 });
}
