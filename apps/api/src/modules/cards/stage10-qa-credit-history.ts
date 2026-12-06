import type {FastifyInstance} from 'fastify';
import {Prisma,prisma} from '@meg/database';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {cardInstallmentRemaining,cardStatementDueDate} from '../finance/card-statement-canonical';
import {stage10QaCreditPreviewEnabled} from './stage10-qa-credit-preview';

const LIMIT=5000;
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
 const date=new Date(value+'T12:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
});
const querySchema=z.object({workspaceId:z.string().min(1),start:day.optional(),end:day.optional()})
 .strict().refine(q=>q.start===undefined?q.end===undefined:q.end!==undefined&&q.start<=q.end);
const monthPattern=/^\d{4}-(0[1-9]|1[0-2])$/;
function earlierMonth(date:string){
 const parsed=new Date(date.slice(0,7)+'-01T12:00:00Z');
 parsed.setUTCMonth(parsed.getUTCMonth()-2);
 return parsed.toISOString().slice(0,7);
}
function decimal(value:Prisma.Decimal){
 if(!value.isFinite()||!value.equals(value.toDecimalPlaces(2))||
    !Number.isSafeInteger(Number(value.mul(100).toString())))throw new Error('CARD_HISTORY_INVALID_AMOUNT');
 return value.toFixed(2);
}
function failure(reason:string){return {kind:'blocked' as const,reason};}

/** Normalized card-installment history; not a monetary FinancialEvent list.
 * Period is civil due date, retaining the stored statement month separately.
 * Never guesses links to imported records, never mutates a purchase or balance.
 */
export function registerStage10QaCreditHistory(app:FastifyInstance){
 if(!stage10QaCreditPreviewEnabled())return;
 app.get('/stage10-qa-installment-history',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!stage10QaCreditPreviewEnabled())return reply.code(403).send({error:'STAGE10_QA_CREDIT_DISABLED'});
  const parsed=querySchema.safeParse(request.query);
  if(!parsed.success)return reply.code(400).send({error:'INVALID_CARD_HISTORY_PERIOD'});
  const {workspaceId,start,end}=parsed.data;
  const context=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
  if(context.workspaceId!==workspaceId||context.membership.role!=='ADMIN')return reply.code(403).send({error:'CARD_HISTORY_CONTEXT_MISMATCH'});
  return prisma.$transaction(async tx=>{
   const membership=await tx.workspaceMember.findFirst({where:{workspaceId,userId:request.user.sub,
    role:'ADMIN',isActive:true,status:'ACTIVE',workspace:{isActive:true,ownerId:context.workspace.ownerId}},select:{id:true}});
   const state=await tx.appState.findUnique({where:{workspaceId},select:{state:true}});
   if(!membership||!state||!isNormalizedPrimary(state.state))return failure('CARD_HISTORY_CONTEXT_MISMATCH');
   const ownerId=context.workspace.ownerId;
   const entries=await tx.cardInstallment.findMany({
    where:{purchase:{userId:ownerId,status:'active',card:{userId:ownerId}},
     status:{notIn:['cancelled','canceled']},
     ...(start&&end?{statementMonth:{gte:earlierMonth(start),lte:end.slice(0,7)}}:{})},
    include:{purchase:{include:{card:true,category:true}}},
    orderBy:{id:'asc'},take:LIMIT+1,
   });
   if(entries.length>LIMIT)return {kind:'limit-exceeded',limit:LIMIT};
   const rows=[];
   const purchaseIds=new Set<string>();
   for(const entry of entries){
    const purchase=entry.purchase,card=purchase.card;
    if(!monthPattern.test(entry.statementMonth)||!['open','paid'].includes(entry.status)||
      !Number.isInteger(card.closingDay)||card.closingDay<1||card.closingDay>31||
      !Number.isInteger(card.dueDay)||card.dueDay<1||card.dueDay>31||
      !Number.isInteger(entry.number)||entry.number<1||entry.number>purchase.installments||
      (purchase.category&&purchase.category.userId!==null&&purchase.category.userId!==ownerId))
     return failure('CARD_HISTORY_INVALID_RECORD');
    const dueDate=cardStatementDueDate(entry.statementMonth,card.closingDay,card.dueDay);
    if(!day.safeParse(dueDate).success)return failure('CARD_HISTORY_INVALID_DUE_DATE');
    if(start&&end&&(dueDate<start||dueDate>end))continue;
    const amount=decimal(entry.amount);
    const remaining=cardInstallmentRemaining(entry);
    if(!Number.isSafeInteger(Math.round(remaining*100)))return failure('CARD_HISTORY_INVALID_AMOUNT');
    purchaseIds.add(purchase.id);
    rows.push({
     id:'installment:'+entry.id,source:'card-installment' as const,
     purchaseId:purchase.id,installmentId:entry.id,cardId:card.id,cardName:card.name,
     cardActive:card.isActive,categoryId:purchase.categoryId,categoryName:purchase.category?.name??null,
     description:purchase.description,notes:purchase.notes??'',
     purchaseDate:purchase.purchaseDate.toISOString().slice(0,10),
     dueDate,statementMonth:entry.statementMonth,competence:dueDate.slice(0,7),
     installmentNo:entry.number,installmentQty:purchase.installments,
     amountDecimal:amount,signedAmountDecimal:entry.amount.negated().toFixed(2),remainingDecimal:remaining.toFixed(2),
     sourceStatus:entry.status,
     displayStatus:entry.status==='paid'?'paid':remaining!==Number(amount)?'partial':'pending',
     monetaryMovement:false as const,
    });
   }
   // The canonical statement deduplicates explicitly linked legacy events.
   // The grid must not silently drop historical FinancialEvents or count them twice.
   // Fail closed until the overlap has a verified reconciliation contract.
   if(purchaseIds.size){
    const overlaps=await tx.$queryRaw<Array<{id:string}>>(Prisma.sql`
     SELECT "id" FROM "FinancialEvent"
     WHERE "userId"=${ownerId} AND "archivedAt" IS NULL
       AND "sourcePayload"->>'purchaseId' IN (${Prisma.join([...purchaseIds])})
     LIMIT 1`);
    if(overlaps.length)return failure('CARD_HISTORY_EXPLICIT_LEGACY_OVERLAP');
   }
   rows.sort((a,b)=>b.dueDate.localeCompare(a.dueDate)||a.id.localeCompare(b.id));
   return {kind:'complete',protocol:'card-installment-history-v1',consistency:'repeatable-read',
    workspaceId,period:{start:start??null,end:end??null},basis:'due-date',
    monetarySummaryScope:'financial-events-only',total:rows.length,items:rows};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
}
