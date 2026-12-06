import {registerStage10QaBenefitReversal} from './stage10-qa-benefit-reversal';
import {registerStage10QaBenefitEdit} from './stage10-qa-benefit-edit';
import {stage10QaBenefitCatalog} from './stage10-qa-benefit-catalog';
import {registerStage10QaBenefitOperation} from './stage10-qa-benefit-operation';
import type {FastifyInstance, FastifyReply} from 'fastify';
import {prisma} from '@meg/database';
import {z} from 'zod';
import {resolveWorkspaceContext} from '../workspaces/service';
import {isNormalizedPrimary} from '../app-state/normalization-migration';
import {stage10QaWebWriteEnabled} from '../app-state/stage10-qa-write-gate';
import {BenefitEventMutationError,createBenefitEventProtected} from './benefit-event-mutation';

export function stage10QaBenefitEnabled(){
  if(process.env.NODE_ENV!=='test'||process.env.MEG_STAGE10_WEB_FIRST_BENEFIT_QA!=='1'||!stage10QaWebWriteEnabled())return false;
  try{
    const uri=new URL(process.env.DATABASE_URL||'');
    return uri.protocol==='postgresql:'&&uri.port==='55459'&&uri.password.length>=30
      &&!uri.searchParams.has('host')&&!uri.searchParams.has('sslmode');
  }catch{return false;}
}
const dateSchema=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const parsed=new Date(value+'T12:00:00.000Z');
  return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
});
const amountSchema=z.string().regex(/^\d+\.\d{2}$/).refine(value=>{
  const cents=Number(value.replace('.',''));
  return Number.isSafeInteger(cents)&&cents>0&&Math.round(Number(value)*100)===cents;
});
const schema=z.object({
  workspaceId:z.string().min(1).max(128),operationId:z.string().uuid(),
  description:z.string().trim().min(2).max(160),type:z.enum(['income','expense']),
  date:dateSchema,amountDecimal:amountSchema,accountId:z.string().min(1),
  categoryId:z.string().min(1).optional(),paymentMethodId:z.string().min(1),
  notes:z.string().trim().max(1000).optional(),allowDuplicate:z.boolean().optional(),
}).strict();
const denied=(reply:FastifyReply)=>reply.code(403).send({error:'STAGE10_QA_BENEFIT_DISABLED_OR_CONTEXT_MISMATCH'});

/** Web First disposable adapter. Financial decisions and writes remain in the benefit writer. */
export function registerStage10QaBenefitCreate(app:FastifyInstance){
  if(!stage10QaBenefitEnabled())return;
  registerStage10QaBenefitOperation(app,stage10QaBenefitEnabled);
  registerStage10QaBenefitEdit(app,stage10QaBenefitEnabled);
  registerStage10QaBenefitReversal(app);
  app.post('/stage10-qa-benefit-events',{preHandler:app.authorize(['ADMIN'])},async(request,reply)=>{
    if(!stage10QaBenefitEnabled())return denied(reply);
    const parsed=schema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'INVALID_QA_BENEFIT_EVENT'});
    const {workspaceId,amountDecimal,...input}=parsed.data;
    let context;
    try{
      context=await resolveWorkspaceContext(request.user.sub,{allowLegacyBootstrap:false});
    }catch(error){
      if(error instanceof Error&&error.message==='WORKSPACE_ACCESS_REQUIRED')return denied(reply);
      throw error;
    }
    if(context.workspaceId!==workspaceId||context.membership.role!=='ADMIN')return denied(reply);
    const state=await prisma.appState.findUnique({where:{workspaceId},select:{state:true}});
    if(!state||!isNormalizedPrimary(state.state))return denied(reply);
    const binding=await stage10QaBenefitCatalog(prisma,context.workspace.ownerId);
    if(!binding.ready||binding.accountId!==input.accountId||binding.paymentMethodId!==input.paymentMethodId)
      return reply.code(409).send({error:'QA_BENEFIT_CATALOG_UNAVAILABLE'});
    try{
      const saved=await createBenefitEventProtected(request.user.sub,{...input,amount:Number(amountDecimal)},workspaceId);
      return reply.code(201).send(saved);
    }catch(error){
      if(!(error instanceof BenefitEventMutationError))throw error;
      if(['WORKSPACE_CONTEXT_CHANGED','BENEFIT_WORKSPACE_WRITE_REQUIRED'].includes(error.code))return denied(reply);
      const conflict=['OPERATION_ID_REUSED','POSSIBLE_DUPLICATE','INSUFFICIENT_BENEFIT_BALANCE'].includes(error.code);
      const rejected=['POSSIBLE_DUPLICATE','INSUFFICIENT_BENEFIT_BALANCE'].includes(error.code);
      return reply.code(conflict?409:400).send({...(error.details??{}),error:error.code,
        ...(rejected?{disposition:'rejected-before-commit',operationId:input.operationId,workspaceId}:{})});
    }
  });
}
