import type {FastifyInstance} from 'fastify';
import {Prisma,prisma} from '@meg/database';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {stage10QaCreditPreviewEnabled} from './stage10-qa-credit-preview';

const LIMIT=5000;
const schema=z.object({workspaceId:z.string().min(1),query:z.string().trim().min(2).max(120)}).strict();
const fold=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR').trim();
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
    select:{id:true,description:true,card:{select:{id:true,name:true}},category:{select:{id:true,name:true}}},
    orderBy:[{purchaseDate:'desc'},{createdAt:'desc'},{id:'asc'}],take:LIMIT+1,
   });
   if(candidates.length>LIMIT)return {kind:'limit-exceeded',limit:LIMIT};
   const term=fold(query),seen=new Set<string>();
   const items=[];
   for(const row of candidates){
    const description=row.description.trim();
    if(!row.category||!description||!fold(description).includes(term))continue;
    const signature=JSON.stringify([fold(description),row.category.id,row.card.id]);
    if(seen.has(signature))continue;
    seen.add(signature);
    items.push({purchaseId:row.id,description,categoryId:row.category.id,categoryName:row.category.name,
     cardId:row.card.id,cardName:row.card.name});
    if(items.length===5)break;
   }
   return {kind:'complete',protocol:'card-purchase-autocomplete-v1',consistency:'repeatable-read',workspaceId,query,
    total:items.length,items};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 });
}
