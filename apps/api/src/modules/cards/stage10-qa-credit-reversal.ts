import {Prisma,prisma} from '@meg/database';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {isConsumedOperationIdentity,mutationRequestHash,receiptCreateData} from '../app-state/mutation-receipt';
import {recordFinancialAudit} from '../finance/audit';
import {serializableFinancialTransaction} from '../finance/monetary-protection';
import {benefitReversalBalance,benefitReversalBudget} from '../finance/benefit-reversal-link';
import {stage10QaCreditPreviewEnabled} from './stage10-qa-credit-preview';
import {qaCardEditSnapshot} from './stage10-qa-credit-edit';

const PROTOCOL='meg-stage10-qa-credit-reversal-v1',MUTATION='STAGE10_QA_CREDIT_REVERSAL';
const deny='QA_CREDIT_REVERSAL_CONTEXT_INVALID';
class ReversalError extends Error{constructor(public code:string){super(code);}}
const fail=(code:string):never=>{throw new ReversalError(code);};
const id=z.string().min(1).max(128);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;});
const month=z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const hashSchema=z.string().regex(/^[a-f0-9]{64}$/);
const input=z.object({workspaceId:id,operationId:z.string().uuid(),expectedSnapshot:hashSchema,date:day,statementMonth:month,amountDecimal:z.string().regex(/^(0|[1-9]\d*)\.\d{2}$/).refine(v=>{const n=Number(v.replace('.',''));return Number.isSafeInteger(n)&&n>0&&Math.round(Number(v)*100)===n;}),reason:z.string().trim().min(2).max(1000)}).strict();
type Input=z.infer<typeof input>;
type Tx=Prisma.TransactionClient;
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const precommit=new Set(['QA_CREDIT_REVERSAL_SOURCE_INVALID','QA_CREDIT_REVERSAL_HISTORY_INVALID','QA_CREDIT_REVERSAL_STALE','QA_CREDIT_REVERSAL_DATE_INVALID','QA_CREDIT_REVERSAL_EXCEEDS_SOURCE','QA_CREDIT_REVERSAL_DUPLICATE']);
export function stage10QaCreditReversalEnabled(){return stage10QaCreditPreviewEnabled()&&process.env.MEG_STAGE10_WEB_FIRST_CREDIT_REVERSAL_QA==='1';}
function requestHash(actorId:string,sourcePurchaseId:string,b:Input){return mutationRequestHash({protocol:PROTOCOL,actorId,sourcePurchaseId,...b,operationId:undefined});}
async function authority(tx:Tx,actorId:string,workspaceId:string,ownerId:string){
 const member=await tx.workspaceMember.findFirst({where:{workspaceId,userId:actorId,role:'ADMIN',status:'ACTIVE',isActive:true,workspace:{isActive:true,ownerId}},select:{id:true}});
 const state=await tx.appState.findUnique({where:{workspaceId},select:{revision:true,state:true}});
 if(!stage10QaCreditReversalEnabled()||!member||!state||!isNormalizedPrimary(state.state))return fail(deny);
 return state;
}
async function source(tx:Tx,ownerId:string,ws:string,sourceId:string){
 const p=await tx.cardPurchase.findFirst({where:{id:sourceId,userId:ownerId,status:'active',card:{userId:ownerId}},include:{entries:true,card:true,category:true}});
 if(!p||p.reversalOfPurchaseId||!p.card.isActive||!p.categoryId||p.category?.type!=='expense'||(p.category.userId!==null&&p.category.userId!==ownerId)||p.entries.length!==p.installments||!p.totalAmount.gt(0)||p.entries.some(e=>!e.amount.gt(0)||!['open','paid'].includes(e.status)||!e.amount.equals(e.amount.toDecimalPlaces(2)))||!p.entries.reduce((sum,e)=>sum.plus(e.amount),new Prisma.Decimal(0)).equals(p.totalAmount))return fail('QA_CREDIT_REVERSAL_SOURCE_INVALID');
 // Only explicitly normalized purchases with original creation evidence in this workspace.
 const audits=await tx.auditLog.findMany({where:{entity:'CardPurchase',entityId:sourceId,action:'CARD_PURCHASE_CREATED'},select:{metadata:true}});
 if(!audits.some(a=>{try{const m=obj(JSON.parse(a.metadata??''));return obj(m.context).workspaceId===ws&&obj(m.after).id===sourceId;}catch{return false;}}))return fail('QA_CREDIT_REVERSAL_SOURCE_INVALID');
 const previous=await tx.cardPurchase.findMany({where:{reversalOfPurchaseId:sourceId},include:{entries:true}});
 for(const r of previous){
  const e=r.entries[0];
  if(r.userId!==ownerId||r.cardId!==p.cardId||r.categoryId!==p.categoryId||r.status!=='active'||!r.totalAmount.lt(0)||r.installments!==1||r.entries.length!==1||!e||e.number!==1||!e.amount.equals(r.totalAmount)||!e.partialPaidAmount.isZero()||!['open','paid'].includes(e.status))return fail('QA_CREDIT_REVERSAL_HISTORY_INVALID');
 }
 const values=previous.map(r=>r.totalAmount.negated().toString());
 const balance=benefitReversalBalance(p.totalAmount.toString(),values);
 if(!balance)return fail('QA_CREDIT_REVERSAL_HISTORY_INVALID');
 const snap=await qaCardEditSnapshot(tx,ownerId,sourceId);
 // Include accumulated reversals in the concurrency token, not only the purchase.
 const expectedSnapshot=mutationRequestHash({source:snap.snapshot,previous:previous.map(r=>({id:r.id,amount:r.totalAmount.toString()})).sort((a,b)=>a.id.localeCompare(b.id))});
 return {p,previous,values,balance,expectedSnapshot};
}
async function proof(tx:Tx,actorId:string,ownerId:string,ws:string,sourceId:string,operationId:string,hash:string){
 const receipt=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId:ws,operationId}}});
 if(!receipt||receipt.expiresAt<=new Date())return {status:'pending' as const};
 const blocked={status:'blocked' as const};
 const r=obj(receipt.response);
 if(receipt.mutationType!==MUTATION||receipt.requestHash!==hash||r.actorId!==actorId||r.workspaceId!==ws||r.sourcePurchaseId!==sourceId||r.operationId!==operationId||r.requestHash!==hash||typeof r.reversalPurchaseId!=='string'||typeof r.installmentId!=='string'||typeof r.amountDecimal!=='string')return blocked;
 const [p,audits]=await Promise.all([
  tx.cardPurchase.findFirst({where:{id:r.reversalPurchaseId,userId:ownerId,reversalOfPurchaseId:sourceId,status:'active'},include:{entries:true}}),
  tx.auditLog.findMany({where:{userId:actorId,entity:'CardPurchase',entityId:r.reversalPurchaseId,action:'CARD_PURCHASE_REVERSED'},select:{metadata:true}}),
 ]);
 if(!p||p.cardId!==r.cardId||p.categoryId!==r.categoryId||p.description!==r.description||p.notes!==r.reason||p.purchaseDate.toISOString().slice(0,10)!==r.date||!p.totalAmount.lt(0)||p.totalAmount.negated().toFixed(2)!==r.amountDecimal||p.entries.length!==1)return blocked;
 const e=p.entries[0];
 if(e.id!==r.installmentId||e.statementMonth!==r.statementMonth||!e.amount.equals(p.totalAmount)||!e.partialPaidAmount.isZero()||!['open','paid'].includes(e.status))return blocked;
 if(!audits.some(a=>{try{const m=obj(JSON.parse(a.metadata??'')),c=obj(m.context);return c.protocol===PROTOCOL&&c.workspaceId===ws&&c.sourcePurchaseId===sourceId&&c.operationId===operationId&&c.requestHash===hash&&obj(m.before).id===sourceId&&obj(m.after).id===p.id;}catch{return false;}}))return blocked;
 return {...r,status:'found' as const};
}
async function write(actorId:string,ownerId:string,sourceId:string,b:Input){
 const hash=requestHash(actorId,sourceId,b);
 return serializableFinancialTransaction(async tx=>{
  const state=await authority(tx,actorId,b.workspaceId,ownerId);
  const existing=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId:b.workspaceId,operationId:b.operationId}}});
  if(existing){
   const found=await proof(tx,actorId,ownerId,b.workspaceId,sourceId,b.operationId,hash);
   if(found.status!=='found')return fail('OPERATION_ID_REUSED');
   return {...found,idempotentReplay:true};
  }
  if(await isConsumedOperationIdentity(tx,b.workspaceId,b.operationId))return fail('OPERATION_ID_REUSED');
  const {p,previous,values,expectedSnapshot}=await source(tx,ownerId,b.workspaceId,sourceId);
  if(expectedSnapshot!==b.expectedSnapshot)return fail('QA_CREDIT_REVERSAL_STALE');
  if(b.date<p.purchaseDate.toISOString().slice(0,10))return fail('QA_CREDIT_REVERSAL_DATE_INVALID');
  const budget=benefitReversalBudget(p.totalAmount.toString(),values,b.amountDecimal);
  if(budget.status==='invalid')return fail('QA_CREDIT_REVERSAL_HISTORY_INVALID');
  if(budget.status==='exceeds')return fail('QA_CREDIT_REVERSAL_EXCEEDS_SOURCE');
  const negative=new Prisma.Decimal(b.amountDecimal).negated();
  if(previous.some(r=>r.purchaseDate.toISOString().slice(0,10)===b.date&&r.totalAmount.equals(negative)&&r.entries[0].statementMonth===b.statementMonth))return fail('QA_CREDIT_REVERSAL_DUPLICATE');
  const saved=await tx.cardPurchase.create({data:{userId:ownerId,cardId:p.cardId,categoryId:p.categoryId,reversalOfPurchaseId:p.id,description:('Estorno: '+p.description).slice(0,160),notes:b.reason,purchaseDate:new Date(b.date+'T12:00:00.000Z'),totalAmount:negative,installments:1,entries:{create:{number:1,amount:negative,statementMonth:b.statementMonth}}},include:{entries:true}});
  const response={actorId,workspaceId:b.workspaceId,sourcePurchaseId:sourceId,operationId:b.operationId,requestHash:hash,expectedSnapshot:b.expectedSnapshot,reversalPurchaseId:saved.id,installmentId:saved.entries[0].id,cardId:saved.cardId,categoryId:saved.categoryId,description:saved.description,reason:b.reason,date:b.date,statementMonth:b.statementMonth,amountDecimal:b.amountDecimal};
  await recordFinancialAudit(tx,{actorId,entity:'CardPurchase',entityId:saved.id,action:'CARD_PURCHASE_REVERSED',before:p,after:saved,context:{protocol:PROTOCOL,workspaceId:b.workspaceId,sourcePurchaseId:sourceId,operationId:b.operationId,requestHash:hash,remaining:budget.remaining}});
  await tx.cloudMutationReceipt.create({data:receiptCreateData({workspaceId:b.workspaceId,operationId:b.operationId,requestHash:hash,mutationType:MUTATION,revision:state.revision,response})});
  return {...response,status:'found',idempotentReplay:false};
 },{maxAttempts:5,retryDelayMs:15});
}
export function registerStage10QaCreditReversal(app:FastifyInstance){
 if(!stage10QaCreditReversalEnabled())return;
 app.get('/stage10-qa-purchases/:id/reversal-snapshot',{preHandler:app.authorize(['ADMIN'])},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!stage10QaCreditReversalEnabled())return reply.code(403).send({error:deny});
  const p=z.object({id}).strict().safeParse(req.params),q=z.object({workspaceId:id}).strict().safeParse(req.query);
  if(!p.success||!q.success)return reply.code(400).send({error:'QA_CREDIT_REVERSAL_QUERY_INVALID'});
  const ctx=await resolveWorkspaceContext(req.user.sub,{allowLegacyBootstrap:false}),ws=q.data.workspaceId;
  if(ctx.workspaceId!==ws||ctx.membership.role!=='ADMIN')return reply.code(403).send({error:deny});
  try{return await prisma.$transaction(async tx=>{
   await authority(tx,req.user.sub,ws,ctx.workspace.ownerId);
   const {p:original,balance,expectedSnapshot}=await source(tx,ctx.workspace.ownerId,ws,p.data.id);
   return {workspaceId:ws,sourcePurchaseId:original.id,cardId:original.cardId,description:original.description,sourceDate:original.purchaseDate.toISOString().slice(0,10),expectedSnapshot,...balance,eligible:balance.remainingDecimal!=='0.00'};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});}
  catch(e){if(!(e instanceof ReversalError))throw e;return reply.code(e.code===deny?403:409).send({error:e.code});}
 });
 app.post('/stage10-qa-purchases/:id/reversal',{preHandler:app.authorize(['ADMIN'])},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!stage10QaCreditReversalEnabled())return reply.code(403).send({error:deny});
  const p=z.object({id}).strict().safeParse(req.params),b=input.safeParse(req.body);
  if(!p.success||!b.success)return reply.code(400).send({error:'QA_CREDIT_REVERSAL_INPUT_INVALID'});
  const ctx=await resolveWorkspaceContext(req.user.sub,{allowLegacyBootstrap:false});
  if(ctx.workspaceId!==b.data.workspaceId||ctx.membership.role!=='ADMIN')return reply.code(403).send({error:deny});
  try{return reply.code(201).send(await write(req.user.sub,ctx.workspace.ownerId,p.data.id,b.data));}
  catch(e){if(!(e instanceof ReversalError))throw e;return reply.code(e.code===deny?403:409).send({error:e.code,...(precommit.has(e.code)?{disposition:'rejected-before-commit',actorId:req.user.sub,workspaceId:b.data.workspaceId,sourcePurchaseId:p.data.id,operationId:b.data.operationId,requestHash:requestHash(req.user.sub,p.data.id,b.data)}:{})});}
 });
 app.get('/stage10-qa-purchases/reversal-operation/:operationId',{preHandler:app.authorize(['ADMIN'])},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!stage10QaCreditReversalEnabled())return reply.code(403).send({error:deny});
  const p=z.object({operationId:z.string().uuid()}).strict().safeParse(req.params),q=z.object({workspaceId:id,sourcePurchaseId:id,requestHash:hashSchema}).strict().safeParse(req.query);
  if(!p.success||!q.success)return reply.code(400).send({error:'QA_CREDIT_REVERSAL_QUERY_INVALID'});
  const ctx=await resolveWorkspaceContext(req.user.sub,{allowLegacyBootstrap:false}),{workspaceId:ws,sourcePurchaseId,requestHash:hash}=q.data;
  if(ctx.workspaceId!==ws||ctx.membership.role!=='ADMIN')return reply.code(403).send({error:deny});
  try{return await prisma.$transaction(async tx=>{
   await authority(tx,req.user.sub,ws,ctx.workspace.ownerId);
   return proof(tx,req.user.sub,ctx.workspace.ownerId,ws,sourcePurchaseId,p.data.operationId,hash);
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});}
  catch(e){if(!(e instanceof ReversalError))throw e;return reply.code(e.code===deny?403:409).send({error:e.code});}
 });
}
