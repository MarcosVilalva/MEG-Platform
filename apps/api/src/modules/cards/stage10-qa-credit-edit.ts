import {Prisma,prisma} from '@meg/database';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {mutationRequestHash} from '../app-state/mutation-receipt';
import {stage10QaCreditPreviewEnabled} from './stage10-qa-credit-preview';
import {cardStatementDueDate} from '../finance/card-statement-canonical';
export type QaCardEditContext={actorId:string;workspaceId:string;expectedSnapshot:string;purchaseId:string;targetId:string;kind:'purchase'|'installment'};
export class QaCardEditError extends Error{
 constructor(public statusCode:number,public code:string){super(code);}
}
const metadata=z.object({workspaceId:z.string().min(1),expectedSnapshot:z.string().regex(/^[a-f0-9]{64}$/),purchaseId:z.string().min(1),operationId:z.string().uuid()});
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;});
const decimal=z.string().regex(/^(0|[1-9]\d*)\.\d{2}$/).refine(v=>{const cents=Number(v.replace('.',''));return Number.isSafeInteger(cents)&&cents>0&&Math.round(Number(v)*100)===cents;});
const purchaseSchema=metadata.extend({cardId:z.string().min(1).optional(),categoryId:z.string().min(1).optional(),
 description:z.string().trim().min(2).max(160).optional(),notes:z.string().trim().max(1000).optional(),
 purchaseDate:day.optional(),allowOverLimit:z.boolean().optional()}).strict().refine(v=>[v.cardId,v.categoryId,v.description,v.notes,v.purchaseDate].some(x=>x!==undefined));
const installmentSchema=metadata.extend({amountDecimal:decimal.optional(),statementMonth:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
 allowOverLimit:z.boolean().optional()}).strict().refine(v=>v.amountDecimal!==undefined||v.statementMonth!==undefined);
export function parseQaCardEdit(request:FastifyRequest,kind:'purchase'|'installment',targetId:string){
 if(request.headers['x-meg-stage10-qa-card-edit']===undefined)return null;
 if(request.headers['x-meg-stage10-qa-card-edit']!=='v1'||!stage10QaCreditPreviewEnabled())throw new QaCardEditError(403,'QA_CARD_EDIT_DISABLED');
 const parsed=(kind==='purchase'?purchaseSchema:installmentSchema).safeParse(request.body);
 if(!parsed.success)throw new QaCardEditError(400,'QA_CARD_EDIT_INVALID_INPUT');
 const {workspaceId,expectedSnapshot,purchaseId,...body}=parsed.data;
 if(kind==='purchase'&&purchaseId!==targetId)throw new QaCardEditError(400,'QA_CARD_EDIT_TARGET_MISMATCH');
 const qa:QaCardEditContext={actorId:request.user.sub,workspaceId,expectedSnapshot,purchaseId,targetId,kind};
 return {qa,body};
}
export async function qaCardEditState(tx:Prisma.TransactionClient,actorId:string,workspaceId:string,ownerId:string){
 const member=await tx.workspaceMember.findFirst({where:{workspaceId,userId:actorId,isActive:true,status:'ACTIVE',role:'ADMIN',workspace:{isActive:true,ownerId}},select:{id:true}});
 const state=await tx.appState.findUnique({where:{workspaceId},select:{state:true}});
 if(!stage10QaCreditPreviewEnabled()||!member||!state||!isNormalizedPrimary(state.state))throw new QaCardEditError(403,'QA_CARD_EDIT_CONTEXT_MISMATCH');
 return state.state;
}
export async function qaCardEditSnapshot(tx:Prisma.TransactionClient,ownerId:string,purchaseId:string){
 const p=await tx.cardPurchase.findFirst({where:{id:purchaseId,userId:ownerId,status:'active',card:{userId:ownerId}},
  include:{entries:{orderBy:{number:'asc'}},card:true,category:true}});
 if(!p)throw new QaCardEditError(404,'QA_CARD_EDIT_PURCHASE_NOT_FOUND');
 if(p.category&&p.category.userId!==null&&p.category.userId!==ownerId)throw new QaCardEditError(409,'QA_CARD_EDIT_INVALID_CATEGORY');
 if(p.entries.length!==p.installments||p.entries.some((e,i)=>e.number!==i+1||!['open','paid'].includes(e.status)))throw new QaCardEditError(409,'QA_CARD_EDIT_INVALID_SCHEDULE');
 const exact=(v:Prisma.Decimal)=>{if(!v.isFinite()||!v.equals(v.toDecimalPlaces(2))||!Number.isSafeInteger(Number(v.mul(100).toString())))throw new QaCardEditError(409,'QA_CARD_EDIT_INVALID_AMOUNT');return v.toFixed(2);};
 const positivePurchase=!p.reversalOfPurchaseId&&p.totalAmount.gt(0)&&p.entries.every(e=>e.amount.gt(0))&&!(await tx.cardPurchase.count({where:{reversalOfPurchaseId:p.id}}));
 const entries=p.entries.map(e=>({id:e.id,number:e.number,amountDecimal:exact(e.amount),partialPaidDecimal:exact(e.partialPaidAmount),
  statementMonth:e.statementMonth,dueDate:cardStatementDueDate(e.statementMonth,p.card.closingDay,p.card.dueDay),
  status:e.status,paidAt:e.paidAt?.toISOString()??null,createdAt:e.createdAt.toISOString(),
  editable:positivePurchase&&p.card.isActive&&e.status==='open'&&e.partialPaidAmount.equals(0)}));
 const sum=p.entries.reduce((s,e)=>s.plus(e.amount),new Prisma.Decimal(0));
 if(!sum.equals(p.totalAmount))throw new QaCardEditError(409,'QA_CARD_EDIT_TOTAL_MISMATCH');
 const purchase={id:p.id,cardId:p.cardId,cardName:p.card.name,cardActive:p.card.isActive,
  categoryId:p.categoryId,categoryActive:p.category?.isActive??false,categoryType:p.category?.type??null,
  description:p.description,notes:p.notes??'',purchaseDate:p.purchaseDate.toISOString().slice(0,10),totalDecimal:exact(p.totalAmount),
  installments:p.installments,updatedAt:p.updatedAt.toISOString(),closingDay:p.card.closingDay,dueDay:p.card.dueDay,
  editable:p.card.isActive&&entries.every(e=>e.editable),entries};
 return {purchase,snapshot:mutationRequestHash(purchase)};
}
export async function qaEditAuditMatches(tx:Prisma.TransactionClient,qa:QaCardEditContext,operationId:string){
 const rows=await tx.auditLog.findMany({where:{userId:qa.actorId,entity:'CardPurchase',entityId:qa.purchaseId,action:'CARD_PURCHASE_UPDATED'},select:{metadata:true}});
 return rows.some(row=>{try{const c=JSON.parse(row.metadata??'').context;
  return c?.operationId===operationId&&c?.workspaceId===qa.workspaceId&&
   (qa.kind==='installment'?c.singleInstallmentEdit===true&&c.installmentId===qa.targetId:c.singleInstallmentEdit!==true);
 }catch{return false;}});
}
export function registerStage10QaCreditEditRead(app:FastifyInstance){
 if(!stage10QaCreditPreviewEnabled())return;
 app.get('/stage10-qa-edit-snapshot/:id',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const q=z.object({workspaceId:z.string().min(1)}).strict().safeParse(request.query);
  if(!q.success)return reply.code(400).send({error:'QA_CARD_EDIT_INVALID_QUERY'});
  const {id}=request.params as {id:string};
  try{
   const ctx=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
   if(ctx.workspaceId!==q.data.workspaceId)throw new QaCardEditError(403,'QA_CARD_EDIT_CONTEXT_MISMATCH');
   return await prisma.$transaction(async tx=>{
    await qaCardEditState(tx,request.user.sub,ctx.workspaceId,ctx.workspace.ownerId);
    return {protocol:'card-edit-snapshot-v1',workspaceId:ctx.workspaceId,...await qaCardEditSnapshot(tx,ctx.workspace.ownerId,id)};
   },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }catch(error){if(error instanceof QaCardEditError)return reply.code(error.statusCode).send({error:error.code});throw error;}
 });
 app.get('/stage10-qa-edit-operation/:operationId',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  const q=z.object({workspaceId:z.string().min(1),purchaseId:z.string().min(1),targetId:z.string().min(1),
   kind:z.enum(['purchase','installment']),expectedSnapshot:z.string().regex(/^[a-f0-9]{64}$/),requestHash:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict().safeParse(request.query);
  const params=z.object({operationId:z.string().uuid()}).safeParse(request.params);
  if(!q.success||!params.success)return reply.code(400).send({error:'QA_CARD_EDIT_INVALID_QUERY'});
  const qa={...q.data,actorId:request.user.sub},operationId=params.data.operationId;
  try{
   const ctx=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
   if(ctx.workspaceId!==qa.workspaceId)throw new QaCardEditError(403,'QA_CARD_EDIT_CONTEXT_MISMATCH');
   return await prisma.$transaction(async tx=>{
    await qaCardEditState(tx,qa.actorId,qa.workspaceId,ctx.workspace.ownerId);
    const r=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId:qa.workspaceId,operationId}}});
    if(!r||r.expiresAt<=new Date())return {status:'pending'};
    const response=r.response as {qaEdit?:{actorId?:string;purchaseId?:string;targetId?:string;kind?:string;expectedSnapshot?:string;afterSnapshot?:string}}|null;
    const m=response?.qaEdit;
    if((qa.requestHash!==undefined&&r.requestHash!==qa.requestHash)||r.mutationType!==(qa.kind==='purchase'?'CARD_PURCHASE_UPDATE':'CARD_INSTALLMENT_UPDATE')||
     !m||m.actorId!==qa.actorId||m.purchaseId!==qa.purchaseId||m.targetId!==qa.targetId||m.kind!==qa.kind||
     m.expectedSnapshot!==qa.expectedSnapshot||!await qaEditAuditMatches(tx,qa,operationId))return {status:'blocked'};
    const current=await qaCardEditSnapshot(tx,ctx.workspace.ownerId,qa.purchaseId);
    if(current.snapshot!==m.afterSnapshot)return {status:'blocked'};
    return {status:'found',operationId,workspaceId:qa.workspaceId,purchaseId:qa.purchaseId,targetId:qa.targetId,kind:qa.kind,expectedSnapshot:qa.expectedSnapshot,afterSnapshot:current.snapshot,requestHash:r.requestHash};
   },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }catch(error){if(error instanceof QaCardEditError)return reply.code(error.statusCode).send({error:error.code});throw error;}
 });
}
