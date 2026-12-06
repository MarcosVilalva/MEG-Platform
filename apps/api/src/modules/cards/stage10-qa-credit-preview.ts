import type {FastifyInstance} from 'fastify';
import {prisma} from '@meg/database';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {stage10QaWebWriteEnabled} from '../app-state/stage10-qa-write-gate';
import {cardPurchaseCyclePreview} from './purchase-cycle-canonical';

export function stage10QaCreditPreviewEnabled() {
  if(process.env.NODE_ENV!=='test'||process.env.MEG_STAGE10_WEB_FIRST_CREDIT_QA!=='1'||!stage10QaWebWriteEnabled())return false;
  try{
    const uri=new URL(process.env.DATABASE_URL||'');
    return uri.protocol==='postgresql:'&&uri.port==='55459'&&uri.password.length>=30
      &&!uri.searchParams.has('host')&&!uri.searchParams.has('sslmode');
  }catch{return false;}
}

const querySchema=z.object({
  workspaceId:z.string().min(1),
  cardId:z.string().min(1),
  purchaseDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T12:00:00.000Z');
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0,10)===value;
  }),
  amountDecimal:z.string().regex(/^\d+\.\d{2}$/).refine(value=>{
    const cents=Number(value.replace('.',''));
    return Number.isSafeInteger(cents)&&cents>0&&Math.round(Number(value)*100)===cents;
  }),
  installments:z.coerce.number().int().min(1).max(48),
}).strict();

/** Read-only preview of the canonical purchase schedule; never authorizes a write. */
export function registerStage10QaCreditPreview(app:FastifyInstance) {
  if(!stage10QaCreditPreviewEnabled())return;
  app.get('/stage10-qa-purchase-preview',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!stage10QaCreditPreviewEnabled())return reply.code(403).send({error:'STAGE10_QA_CREDIT_DISABLED'});
    const parsed=querySchema.safeParse(request.query);
    if(!parsed.success)return reply.code(400).send({error:'INVALID_CREDIT_PREVIEW'});
    const {workspaceId,cardId,purchaseDate,amountDecimal,installments}=parsed.data;
    const context=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
    if(context.workspaceId!==workspaceId||context.membership.role!=='ADMIN')
      return reply.code(403).send({error:'CREDIT_PREVIEW_CONTEXT_MISMATCH'});
    const state=await prisma.appState.findUnique({where:{workspaceId},select:{state:true}});
    if(!state||!isNormalizedPrimary(state.state))
      return reply.code(403).send({error:'CREDIT_PREVIEW_CONTEXT_MISMATCH'});
    const card=await prisma.creditCard.findFirst({
      where:{id:cardId,userId:context.workspace.ownerId,isActive:true},
      select:{closingDay:true,dueDay:true},
    });
    if(!card)return reply.code(404).send({error:'INVALID_CARD'});
    const totalAmount=Number(amountDecimal);
    const rows=cardPurchaseCyclePreview({purchaseDate,totalAmount,installments,...card});
    return {source:'canonical',canWrite:false,workspaceId,cardId,purchaseDate,amountDecimal,installments,
      rows:rows.map(row=>({sequence:row.number,dueDate:row.dueDate,amountDecimal:row.amount.toFixed(2),statementMonth:row.statementMonth,competence:row.dueDate.slice(0,7)}))};
  });
}
