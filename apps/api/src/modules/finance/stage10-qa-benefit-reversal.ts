import {Prisma,prisma} from '@meg/database';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {stage10QaWebWriteEnabled} from '../app-state/stage10-qa-write-gate';
import {isConsumedOperationIdentity,mutationRequestHash,receiptCreateData} from '../app-state/mutation-receipt';
import {recordFinancialAudit} from './audit';
import {serializableFinancialTransaction} from './monetary-protection';
import {stage10QaBenefitCatalog} from './stage10-qa-benefit-catalog';
import {BENEFIT_REVERSAL_KIND,benefitReversalLink,linkedBenefitReversals,benefitReversalBalance,benefitReversalBudget} from './benefit-reversal-link';
import {BenefitEventMutationError} from './benefit-event-mutation';

const MUTATION='STAGE10_QA_BENEFIT_REVERSAL';
const precommitCodes=new Set(['QA_BENEFIT_REVERSAL_SOURCE_INVALID','QA_BENEFIT_REVERSAL_DATE_INVALID','FINANCIAL_EVENT_STALE_VERSION','QA_BENEFIT_REVERSAL_HISTORY_INVALID','QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE','QA_BENEFIT_REVERSAL_DUPLICATE']);
const fail=(code:string):never=>{throw new BenefitEventMutationError(code);};
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;});
const decimal=z.string().regex(/^(0|[1-9]\d*)\.\d{2}$/).refine(v=>{const cents=Number(v.replace('.',''));return Number.isSafeInteger(cents)&&cents>0&&Math.round(Number(v)*100)===cents;});
const version=z.string().datetime().refine(v=>new Date(v).toISOString()===v);
const workspaceId=z.string().min(1).max(128);
const eventId=z.string().min(1).max(128);
const input=z.object({workspaceId,operationId:z.string().uuid(),expectedUpdatedAt:version,date,amountDecimal:decimal,reason:z.string().trim().min(2).max(1000)}).strict();
const query=z.object({workspaceId,sourceEventId:eventId,requestHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Input=z.infer<typeof input>;
type Tx=Prisma.TransactionClient;
export function stage10QaBenefitReversalEnabled(){
 if(process.env.NODE_ENV!=='test'||process.env.MEG_STAGE10_WEB_FIRST_BENEFIT_REVERSAL_QA!=='1'||process.env.MEG_STAGE10_WEB_FIRST_BENEFIT_QA!=='1'||!stage10QaWebWriteEnabled())return false;
 try{const u=new URL(process.env.DATABASE_URL||'');return u.protocol==='postgresql:'&&u.port==='55459'&&u.password.length>=30&&!u.searchParams.has('host')&&!u.searchParams.has('sslmode');}catch{return false;}
}
function hash(actorId:string,sourceEventId:string,b:Input){return mutationRequestHash({protocol:BENEFIT_REVERSAL_KIND,actorId,sourceEventId,...b,operationId:undefined});}
async function authorized(tx:Tx,actorId:string,ws:string,ownerId:string){
 const member=await tx.workspaceMember.findFirst({where:{workspaceId:ws,userId:actorId,role:'ADMIN',status:'ACTIVE',isActive:true,workspace:{isActive:true,ownerId}},select:{id:true}});
 const state=await tx.appState.findUnique({where:{workspaceId:ws},select:{state:true,revision:true}});
 if(!stage10QaBenefitReversalEnabled()||!member||!state||!isNormalizedPrimary(state.state))return null;
 return state;
}
async function proof(tx:Tx,actorId:string,ownerId:string,ws:string,op:string,sourceId:string,requestHash:string){
 const blocked={status:'blocked' as const};
 const r=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId:ws,operationId:op}}});
 if(!r||r.expiresAt<=new Date())return {status:'pending' as const};
 if(r.mutationType!==MUTATION||r.requestHash!==requestHash)return blocked;
 const s=obj(r.response);
 if(typeof s.eventId!=='string'||s.sourceEventId!==sourceId||s.actorId!==actorId||s.workspaceId!==ws||s.operationId!==op||s.requestHash!==requestHash)return blocked;
 const [original,reverse,audits]=await Promise.all([
  tx.financialEvent.findFirst({where:{id:sourceId,workspaceId:ws,userId:ownerId,archivedAt:null}}),
  tx.financialEvent.findFirst({where:{id:s.eventId,workspaceId:ws,userId:ownerId,archivedAt:null},include:{ledgerEntries:true}}),
  tx.auditLog.findMany({where:{userId:actorId,entity:'FinancialEvent',entityId:s.eventId,action:'BENEFIT_EVENT_REVERSED',metadata:{contains:'"operationId":"'+op+'"'}},select:{metadata:true}}),
 ]);
 if(!original||!reverse||benefitReversalLink(reverse.sourcePayload)!==sourceId||reverse.type!=='expense'||reverse.status!=='paid'||original.status!=='paid'||original.updatedAt.toISOString()!==s.expectedUpdatedAt||
  reverse.accountId!==original.accountId||reverse.categoryId!==original.categoryId||reverse.paymentMethodId!==original.paymentMethodId||
  reverse.date.toISOString()!==s.date||reverse.updatedAt.toISOString()!==s.updatedAt||reverse.description!==s.description||reverse.notes!==s.reason||reverse.competence!==s.competence||reverse.amount.toFixed(2)!==s.amountDecimal||!reverse.signedAmount.equals(reverse.amount)||reverse.ledgerEntries.length!==1)return blocked;
 const l=reverse.ledgerEntries[0];
 if(l.id!==s.ledgerId||l.accountId!==reverse.accountId||l.date.getTime()!==reverse.date.getTime()||l.memo!==reverse.description||!l.debit.equals(reverse.amount)||!l.credit.isZero())return blocked;
 if(!audits.some(a=>{try{const j=obj(JSON.parse(a.metadata??'')),c=obj(j.context),after=obj(j.after);return c.protocol===BENEFIT_REVERSAL_KIND&&c.sourceEventId===sourceId&&c.operationId===op&&c.requestHash===requestHash&&c.workspaceId===ws&&after.id===reverse.id&&after.updatedAt===s.updatedAt&&after.description===s.description&&after.notes===s.reason&&after.competence===s.competence&&obj(j.before).id===sourceId;}catch{return false;}}))return blocked;
 return {status:'found' as const,...s};
}
async function loadReversalSource(tx:Tx,ownerId:string,ws:string,sourceId:string,check?:Pick<Input,'expectedUpdatedAt'|'date'>){
  const binding=await stage10QaBenefitCatalog(tx,ownerId);
  const original=await tx.financialEvent.findFirst({where:{id:sourceId,workspaceId:ws,userId:ownerId,archivedAt:null},include:{ledgerEntries:true,importedRow:true,receipt:true,payablePayment:true}});
  if(!binding.ready||!original||original.type!=='expense'||original.status!=='paid'||original.legacyTransactionId!==null||original.importedRow||original.receipt||original.payablePayment||benefitReversalLink(original.sourcePayload)||!original.categoryId||
   original.accountId!==binding.accountId||original.paymentMethodId!==binding.paymentMethodId||!original.amount.isPositive()||!original.signedAmount.equals(original.amount.negated())||original.ledgerEntries.length!==1)
   return fail('QA_BENEFIT_REVERSAL_SOURCE_INVALID');
  const l=original.ledgerEntries[0];
  if(l.accountId!==original.accountId||l.date.getTime()!==original.date.getTime()||!l.debit.isZero()||!l.credit.equals(original.amount))return fail('QA_BENEFIT_REVERSAL_SOURCE_INVALID');
  if(check){
   if(original.updatedAt.toISOString()!==check.expectedUpdatedAt)return fail('FINANCIAL_EVENT_STALE_VERSION');
   if(check.date<original.date.toISOString().slice(0,10))return fail('QA_BENEFIT_REVERSAL_DATE_INVALID');
  }
  const creation=await tx.auditLog.findMany({where:{entity:'FinancialEvent',entityId:sourceId,action:'BENEFIT_EVENT_CREATED'},select:{metadata:true}});
  if(!creation.some(a=>{try{const j=obj(JSON.parse(a.metadata??'')),c=obj(j.context);return c.contract==='benefit'&&c.workspaceId===ws&&obj(j.after).id===sourceId;}catch{return false;}}))return fail('QA_BENEFIT_REVERSAL_SOURCE_INVALID');
  const previous=await tx.financialEvent.findMany({where:linkedBenefitReversals(ws,sourceId),include:{ledgerEntries:true}});
  for(const e of previous){
   const ll=e.ledgerEntries[0];
   if(e.archivedAt||e.userId!==ownerId||e.type!=='expense'||e.status!=='paid'||e.accountId!==original.accountId||e.paymentMethodId!==original.paymentMethodId||e.categoryId!==original.categoryId||!e.amount.isPositive()||!e.signedAmount.equals(e.amount)||e.ledgerEntries.length!==1||!ll||ll.accountId!==e.accountId||ll.date.getTime()!==e.date.getTime()||ll.memo!==e.description||benefitReversalLink(e.sourcePayload)!==sourceId||!ll.debit.equals(e.amount)||!ll.credit.isZero())return fail('QA_BENEFIT_REVERSAL_HISTORY_INVALID');
  }
  const balance=benefitReversalBalance(original.amount.toString(),previous.map(e=>e.amount.toString()));
  if(!balance)return fail('QA_BENEFIT_REVERSAL_HISTORY_INVALID');
  return {original,previous,binding,balance};
}
async function reverseBenefit(actorId:string,ownerId:string,sourceId:string,b:Input){
 const requestHash=hash(actorId,sourceId,b);
 return serializableFinancialTransaction(async tx=>{
  const state=await authorized(tx,actorId,b.workspaceId,ownerId);
  if(!state)return fail('QA_BENEFIT_REVERSAL_CONTEXT_INVALID');
  const existing=await tx.cloudMutationReceipt.findUnique({where:{workspaceId_operationId:{workspaceId:b.workspaceId,operationId:b.operationId}}});
  if(existing){
   const found=await proof(tx,actorId,ownerId,b.workspaceId,b.operationId,sourceId,requestHash);
   if(found.status!=='found')return fail('OPERATION_ID_REUSED');
   return {...found,idempotentReplay:true};
  }
  if(await isConsumedOperationIdentity(tx,b.workspaceId,b.operationId))return fail('OPERATION_ID_REUSED');
  const {original,previous,binding}=await loadReversalSource(tx,ownerId,b.workspaceId,sourceId,b);
  const amount=new Prisma.Decimal(b.amountDecimal);
  const budget=benefitReversalBudget(original.amount.toString(),previous.map(e=>e.amount.toString()),b.amountDecimal);
  if(budget.status==='invalid')return fail('QA_BENEFIT_REVERSAL_HISTORY_INVALID');
  if(budget.status==='exceeds')return fail('QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE');
  if(previous.some(e=>e.date.toISOString().slice(0,10)===b.date&&e.amount.equals(amount)))return fail('QA_BENEFIT_REVERSAL_DUPLICATE');
  const d=new Date(b.date+'T12:00:00.000Z');
  const e=await tx.financialEvent.create({data:{userId:ownerId,workspaceId:b.workspaceId,description:('Estorno: '+original.description).slice(0,160),type:'expense',status:'paid',date:d,competence:b.date.slice(0,7),amount,signedAmount:amount,accountId:original.accountId,categoryId:original.categoryId,paymentMethodId:original.paymentMethodId,notes:b.reason,sourcePayload:{kind:BENEFIT_REVERSAL_KIND,sourceEventId:sourceId}}});
  const ledger=await tx.ledgerEntry.create({data:{eventId:e.id,date:d,accountId:binding.accountId,debit:amount,credit:0,memo:e.description}});
  await recordFinancialAudit(tx,{actorId,entity:'FinancialEvent',entityId:e.id,action:'BENEFIT_EVENT_REVERSED',before:original,after:e,context:{protocol:BENEFIT_REVERSAL_KIND,sourceEventId:sourceId,workspaceId:b.workspaceId,operationId:b.operationId,requestHash,previousReversed:budget.previousReversed,remaining:budget.remaining}});
  const response={eventId:e.id,sourceEventId:sourceId,actorId,workspaceId:b.workspaceId,operationId:b.operationId,requestHash,expectedUpdatedAt:b.expectedUpdatedAt,date:e.date.toISOString(),updatedAt:e.updatedAt.toISOString(),amountDecimal:amount.toFixed(2),description:e.description,reason:b.reason,competence:e.competence,ledgerId:ledger.id};
  await tx.cloudMutationReceipt.create({data:receiptCreateData({workspaceId:b.workspaceId,operationId:b.operationId,requestHash,mutationType:MUTATION,revision:state.revision,response})});
  return {status:'found',...response,idempotentReplay:false};
 },{maxAttempts:5,retryDelayMs:15});
}
export function registerStage10QaBenefitReversal(app:FastifyInstance){
 if(!stage10QaBenefitReversalEnabled())return;
 const deny={error:'QA_BENEFIT_REVERSAL_CONTEXT_INVALID'};
 app.get('/stage10-qa-benefit-events/:eventId/reversal-snapshot',{preHandler:app.authorize(['ADMIN'])},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!stage10QaBenefitReversalEnabled())return reply.code(403).send(deny);
  const p=z.object({eventId}).strict().safeParse(req.params),q=z.object({workspaceId}).strict().safeParse(req.query);
  if(!p.success||!q.success)return reply.code(400).send({error:'QA_BENEFIT_REVERSAL_QUERY_INVALID'});
  const ctx=await resolveWorkspaceContext(req.user.sub,{allowLegacyBootstrap:false}),ws=q.data.workspaceId;
  if(ctx.workspaceId!==ws||ctx.membership.role!=='ADMIN')return reply.code(403).send(deny);
  try{
   return await prisma.$transaction(async tx=>{
    if(!await authorized(tx,req.user.sub,ws,ctx.workspace.ownerId))return fail(deny.error);
    const {original,binding,balance}=await loadReversalSource(tx,ctx.workspace.ownerId,ws,p.data.eventId);
    return {workspaceId:ws,sourceEventId:original.id,expectedUpdatedAt:original.updatedAt.toISOString(),
     description:original.description,sourceDate:original.date.toISOString().slice(0,10),accountId:binding.accountId,
     paymentMethodId:binding.paymentMethodId,...balance,eligible:balance.remainingDecimal!=='0.00'};
   },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }catch(e){
   if(!(e instanceof BenefitEventMutationError))throw e;
   return reply.code(e.code===deny.error?403:409).send({error:e.code});
  }
 });
 app.post('/stage10-qa-benefit-events/:eventId/reversal',{preHandler:app.authorize(['ADMIN'])},async(req,reply)=>{
  if(!stage10QaBenefitReversalEnabled())return reply.code(403).send(deny);
  const p=z.object({eventId}).strict().safeParse(req.params),b=input.safeParse(req.body);
  if(!p.success||!b.success)return reply.code(400).send({error:'QA_BENEFIT_REVERSAL_INPUT_INVALID'});
  const ctx=await resolveWorkspaceContext(req.user.sub,{allowLegacyBootstrap:false});
  if(ctx.workspaceId!==b.data.workspaceId||ctx.membership.role!=='ADMIN')return reply.code(403).send(deny);
  try{return reply.code(201).send(await reverseBenefit(req.user.sub,ctx.workspace.ownerId,p.data.eventId,b.data));}
  catch(e){
   if(!(e instanceof BenefitEventMutationError))throw e;
   const rejected=precommitCodes.has(e.code);
   return reply.code(e.code===deny.error?403:409).send({error:e.code,...(rejected?{
    disposition:'rejected-before-commit',operationId:b.data.operationId,workspaceId:b.data.workspaceId,
    sourceEventId:p.data.eventId,actorId:req.user.sub,requestHash:hash(req.user.sub,p.data.eventId,b.data)
   }:{})});
  }
 });
 app.get('/stage10-qa-benefit-events/reversal-operation/:operationId',{preHandler:app.authorize(['ADMIN'])},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  if(!stage10QaBenefitReversalEnabled())return reply.code(403).send(deny);
  const p=z.object({operationId:z.string().uuid()}).strict().safeParse(req.params),q=query.safeParse(req.query);
  if(!p.success||!q.success)return reply.code(400).send({error:'QA_BENEFIT_REVERSAL_QUERY_INVALID'});
  const ctx=await resolveWorkspaceContext(req.user.sub,{allowLegacyBootstrap:false});
  if(ctx.workspaceId!==q.data.workspaceId||ctx.membership.role!=='ADMIN')return reply.code(403).send(deny);
  const {workspaceId:ws,sourceEventId,requestHash}=q.data;
  return prisma.$transaction(async tx=>{
   if(!await authorized(tx,req.user.sub,ws,ctx.workspace.ownerId))return {status:'blocked'};
   return proof(tx,req.user.sub,ctx.workspace.ownerId,ws,p.data.operationId,sourceEventId,requestHash);
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
}
