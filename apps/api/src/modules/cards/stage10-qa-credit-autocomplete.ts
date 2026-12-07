import type {FastifyInstance} from 'fastify';
import {rankRelatedHistory} from '../../../../../packages/core/src/insights/history-recommendation';
import {Prisma,prisma} from '@meg/database';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {stage10QaCreditPreviewEnabled} from './stage10-qa-credit-preview';

const LIMIT=5000;
const schema=z.object({workspaceId:z.string().min(1),query:z.string().trim().min(2).max(120)}).strict();
export function registerStage10QaCreditAutocomplete(app:FastifyInstance){
 if(!stage10QaCreditPreviewEnabled())return;
 app.get('/stage10-qa-purchase-suggestions',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!stage10QaCreditPreviewEnabled())return reply.code(403).send({error:'STAGE10_QA_CREDIT_DISABLED'});
  const parsed=schema.safeParse(request.query);
  if(!parsed.success)return reply.code(400).send({error:'INVALID_CREDIT_SUGGESTION_QUERY'});
  const {workspaceId,query}=parsed.data;
  const context=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
  if(context.workspaceId!==workspaceId||context.membership.role!=='ADMIN')return reply.code(403).send({error:'CREDIT_SUGGESTION_CONTEXT_MISMATCH'});
  return prisma.$transaction(async tx=>{
   const ownerId=context.workspace.ownerId;
   const membership=await tx.workspaceMember.findFirst({where:{workspaceId,userId:request.user.sub,role:'ADMIN',
    isActive:true,status:'ACTIVE',workspace:{isActive:true,ownerId}},select:{id:true}});
   const state=await tx.appState.findUnique({where:{workspaceId},select:{state:true}});
   if(!membership||!state||!isNormalizedPrimary(state.state))return {kind:'blocked',reason:'CREDIT_SUGGESTION_CONTEXT_MISMATCH'};
   // Read purchases rather than installments; no monetary fields leave the server.
   // Bounded complete candidate set prevents silent truncation of accented matches.
   const candidates=await tx.cardPurchase.findMany({
    where:{userId:ownerId,status:'active',reversalOfPurchaseId:null,totalAmount:{gt:0},card:{userId:ownerId,isActive:true},
     category:{isActive:true,type:'expense',OR:[{userId:ownerId},{userId:null}]},
     entries:{some:{status:{in:['open','paid']}}}},
    select:{id:true,description:true,createdAt:true,purchaseDate:true,card:{select:{id:true,name:true}},category:{select:{id:true,name:true}}},
    orderBy:[{purchaseDate:'desc'},{createdAt:'desc'},{id:'asc'}],take:LIMIT+1,
   });
   if(candidates.length>LIMIT)return {kind:'limit-exceeded',limit:LIMIT};
   const ranked=rankRelatedHistory(candidates.flatMap(row=>row.category?[{
    id:row.id,description:row.description.trim(),categoryId:row.category.id,domain:'credit' as const,
    linkKey:row.card.id,occurredAt:row.purchaseDate??row.createdAt,card:row.card,category:row.category
   }]:[]),query);
   // Preserve the existing six-field protocol. Ranking dates/counts never leave this endpoint.
   const items=ranked.slice(0,5).map(({row})=>({purchaseId:row.id,description:row.description,categoryId:row.category.id,
    categoryName:row.category.name,cardId:row.card.id,cardName:row.card.name}));
   return {kind:'complete',protocol:'card-purchase-autocomplete-v1',consistency:'repeatable-read',workspaceId,query,
    total:items.length,items};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
}
