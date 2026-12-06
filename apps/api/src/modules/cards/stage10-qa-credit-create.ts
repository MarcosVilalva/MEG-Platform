import type {FastifyInstance,FastifyReply} from 'fastify';
import {Prisma,prisma} from '@meg/database';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {stage10QaCreditPreviewEnabled} from './stage10-qa-credit-preview';
import {CardDomainError,createCardPurchaseProtected} from './service';
import {cardCreateAuditMatches} from './stage10-qa-credit-operation';

const dateSchema=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const parsed=new Date(value+'T12:00:00.000Z');
  return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
});
const amountSchema=z.string().regex(/^\d+\.\d{2}$/).refine(value=>{
  const cents=Number(value.replace('.',''));
  return Number.isSafeInteger(cents)&&cents>0&&Math.round(Number(value)*100)===cents;
});
const bodySchema=z.object({
  workspaceId:z.string().min(1),operationId:z.string().uuid(),
  cardId:z.string().min(1),categoryId:z.string().min(1),description:z.string().trim().min(2).max(160),
  notes:z.string().trim().max(1000).optional(),
  purchaseDate:dateSchema,amountDecimal:amountSchema,installments:z.number().int().min(1).max(48),
  allowDuplicate:z.boolean().optional(),allowOverLimit:z.boolean().optional(),
}).strict();

function denied(reply:FastifyReply){return reply.code(403).send({error:'STAGE10_QA_CREDIT_DISABLED_OR_CONTEXT_MISMATCH'});}

/** Isolated Web First bridge only; preserves the existing purchase writer. */
export function registerStage10QaCreditCreate(app:FastifyInstance){
  if(!stage10QaCreditPreviewEnabled())return;
  app.post('/stage10-qa-purchases',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
    if(!stage10QaCreditPreviewEnabled())return denied(reply);
    const parsed=bodySchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'INVALID_CREDIT_PURCHASE'});
    const {workspaceId,amountDecimal,...input}=parsed.data;
    const context=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
    if(context.workspaceId!==workspaceId||context.membership.role!=='ADMIN')return denied(reply);
    try{
      const saved=await createCardPurchaseProtected(request.user.sub,{...input,totalAmount:Number(amountDecimal)},{expectedWorkspaceId:workspaceId});
      return reply.code(201).send(saved);
    }catch(error){
      if(!(error instanceof CardDomainError))throw error;
      if(error.code==='QA_CARD_CONTEXT_MISMATCH')return denied(reply);
      const conflict=['OPERATION_ID_REUSED','POSSIBLE_DUPLICATE','CARD_LIMIT_EXCEEDED','CARD_LIMIT_CONFIRMATION_REQUIRED'].includes(error.code);
      // These three domain errors are raised before any write, after the
      // receipt/consumed-identity checks, in the rolled-back transaction.
      // Do not mark ambiguous identity conflicts or infrastructure errors safe.
      const rejectedBeforeCommit=['POSSIBLE_DUPLICATE','CARD_LIMIT_EXCEEDED','CARD_LIMIT_CONFIRMATION_REQUIRED'].includes(error.code);
      return reply.code(conflict?409:400).send({...(error.details??{}),error:error.code,
        ...(rejectedBeforeCommit?{disposition:'rejected-before-commit',operationId:input.operationId,workspaceId}:{})});
    }
  });
  app.get('/stage10-qa-purchases/operation/:operationId',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!stage10QaCreditPreviewEnabled())return denied(reply);
    const params=z.object({operationId:z.string().uuid()}).safeParse(request.params);
    const query=z.object({workspaceId:z.string().min(1),month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)}).strict().safeParse(request.query);
    if(!params.success||!query.success)return reply.code(400).send({error:'INVALID_CREDIT_OPERATION_LOOKUP'});
    const {workspaceId,month}=query.data;
    const {operationId}=params.data;
    const context=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
    if(context.workspaceId!==workspaceId||context.membership.role!=='ADMIN')return denied(reply);
    return prisma.$transaction(async tx=>{
      const blocked={status:'blocked',reason:'RECEIPT_PURCHASE_INCONSISTENT'};
      const membership=await tx.workspaceMember.findFirst({where:{
        workspaceId,userId:request.user.sub,isActive:true,status:'ACTIVE',role:'ADMIN',
        workspace:{isActive:true,ownerId:context.workspace.ownerId},
      },select:{id:true}});
      const state=await tx.appState.findUnique({where:{workspaceId},select:{state:true}});
      if(!membership||!state||!isNormalizedPrimary(state.state))return blocked;
      const receipt=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId,operationId}}});
      if(!receipt||receipt.expiresAt<=new Date())return {status:'pending',reason:'RECEIPT_NOT_FOUND_OR_EXPIRED'};
      if(receipt.mutationType!=='CARD_PURCHASE_CREATE'||!receipt.response||typeof receipt.response!=='object'||Array.isArray(receipt.response))return blocked;
      const response=receipt.response as Record<string,unknown>;
      if(typeof response.id!=='string'||typeof response.purchaseDate!=='string'||response.purchaseDate.slice(0,7)!==month||response.userId!==context.workspace.ownerId)return blocked;
      const purchase=await tx.cardPurchase.findFirst({where:{id:response.id,userId:context.workspace.ownerId},include:{entries:true}});
      if(!purchase||purchase.status!=='active'||purchase.purchaseDate.toISOString()!==response.purchaseDate||
        purchase.cardId!==response.cardId||purchase.categoryId!==response.categoryId||
        purchase.description!==response.description||purchase.notes!==(response.notes??null)||
        String(purchase.totalAmount)!==String(response.totalAmount)||purchase.installments!==response.installments||
        !Array.isArray(response.entries)||response.entries.length!==purchase.entries.length||
        purchase.entries.length!==purchase.installments||
        !await cardCreateAuditMatches(tx,request.user.sub,workspaceId,operationId,purchase.id))return blocked;
      // Confirmation is deliberately fail-closed if a later mutation changed the
      // original purchase schedule. Payment status may evolve independently.
      for(const entry of purchase.entries){
        const saved=response.entries.find((value:unknown)=>value&&typeof value==='object'&&
          (value as Record<string,unknown>).id===entry.id) as Record<string,unknown>|undefined;
        if(!saved||saved.number!==entry.number||saved.statementMonth!==entry.statementMonth||
          String(saved.amount)!==String(entry.amount))return blocked;
      }
      return {status:'found',operationId,workspaceId,purchaseId:purchase.id,date:response.purchaseDate.slice(0,10)};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  });
}
