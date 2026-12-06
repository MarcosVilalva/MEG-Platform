import {stage10QaIncomeCatalog} from './stage10-qa-income-catalog';
import {assertWorkspaceWriteAccess} from '../platform-admin/service';
import { OPENING_BALANCE_EVENT_PREFIX } from './opening-balance';
import { Prisma, prisma } from '@meg/database';
import { isConsumedOperationIdentity, mutationRequestHash, receiptCreateData } from '../app-state/mutation-receipt';
import { isNormalizedPrimary } from '../app-state/normalization-migration';
import { buildNormalizationPreview, normalizationFingerprint } from '../app-state/normalization-migration-core';
import { writeBackNormalizedEventsToAppState } from '../app-state/normalized-primary-writeback';
import { stage10QaWebWriteEnabled,stage10QaIncomeEnabled } from '../app-state/stage10-qa-write-gate';
import { resolveWorkspaceContext } from '../workspaces/service';
import { recordFinancialAudit } from './audit';
import { financialAmountValues } from './amount-sign';
import { activeAccountForUser, activeCategoryForUser, activePaymentMethodForUser } from './catalog-scope';
import { isBenefitFinancialEvent, isMonetaryAccountType, resolveCanonicalFinancialStatus } from './financial-policy';
import { monetaryAccountBalanceAt, serializableFinancialTransaction } from './monetary-protection';
import { syncLedger } from './service';

export class Stage10QaEditError extends Error {
  constructor(public code: string) { super(code); }
}
export type Stage10QaEditInput = {
  operationId:string;
  expectedUpdatedAt:string;
  expectedRevision:number;
  description:string;
  date:string;
  status:'planned'|'paid';
  amount:number;
  accountId:string|null;
  categoryId:string;
  paymentMethodId:string;
  notes:string;
};

const SOURCE='web-monetary-create-v1';
function payloadRecord(v:unknown):Record<string,unknown>{
  return v && typeof v==='object' && !Array.isArray(v) ? v as Record<string,unknown> : {};
}
function normalized(v:unknown){
  return String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
}

/**
 * Edição apenas da despesa criada no QA Web com identidade e espelho comprovados.
 * Valores, ID, historico e FK nunca são recriados; transação única e serializável.
 */
export async function updateStage10QaMonetaryExpense(actorId:string,eventId:string,input:Stage10QaEditInput,incomeQa?:{workspaceId:string}){
 if(!stage10QaWebWriteEnabled())throw new Stage10QaEditError('STAGE10_QA_WRITE_DISABLED');
 if(incomeQa&&!stage10QaIncomeEnabled())throw new Stage10QaEditError('STAGE10_QA_WRITE_DISABLED');
 const nullAccountEdit=!incomeQa&&input.accountId===null;
 const context=await resolveWorkspaceContext(actorId,incomeQa||nullAccountEdit?{allowLegacyBootstrap:false}:{});
 if(nullAccountEdit){
  if(context.membership.role!=='ADMIN')throw new Stage10QaEditError('STAGE10_QA_PENDING_CONTEXT_INVALID');
  await assertWorkspaceWriteAccess(context.workspaceId);
 }
 if(incomeQa&&(context.workspaceId!==incomeQa.workspaceId||context.membership.role!=='ADMIN'))throw new Stage10QaEditError('STAGE10_QA_INCOME_CONTEXT_INVALID');
 if(incomeQa)await assertWorkspaceWriteAccess(context.workspaceId);
 const domain=incomeQa?'income':'expense';
 const contract=incomeQa?'meg-stage10-qa-income-edit-v1':'meg-stage10-qa-expense-edit-v1';
 const mutationType=incomeQa?'STAGE10_QA_INCOME_EDIT':'STAGE10_QA_MONETARY_EDIT';
 const ownerId=context.workspace.ownerId;
 const workspaceId=context.workspaceId;
 const requestHash=mutationRequestHash({protocol:contract,eventId,...input,...(incomeQa?{workspaceId}:{}),operationId:undefined});
 try{
  return await serializableFinancialTransaction(async tx=>{
   if(incomeQa||nullAccountEdit){
    const member=await tx.workspaceMember.findFirst({where:{workspaceId,userId:actorId,role:'ADMIN',status:'ACTIVE',isActive:true,workspace:{isActive:true,ownerId}},select:{id:true}});
    if(!member)throw new Stage10QaEditError(incomeQa?'STAGE10_QA_INCOME_CONTEXT_INVALID':'STAGE10_QA_PENDING_CONTEXT_INVALID');
   }
   const receipt=await tx.cloudMutationReceipt.findUnique({
    where:{workspaceId_operationId:{workspaceId,operationId:input.operationId}},
   });
   if(receipt){
    if(receipt.requestHash!==requestHash||receipt.mutationType!==mutationType){
      throw new Stage10QaEditError('OPERATION_ID_REUSED');
    }
    if(incomeQa||nullAccountEdit){
     const audits=await tx.auditLog.findMany({where:{userId:actorId,entity:'FinancialEvent',entityId:eventId,action:'FINANCIAL_EVENT_UPDATED',metadata:{contains:'"operationId":"'+input.operationId+'"'}},select:{metadata:true}});
     const valid=audits.some(row=>{try{const a=JSON.parse(row.metadata??'null'),c=a?.context;return c?.contract===contract&&c?.workspaceId===workspaceId&&c?.operationId===input.operationId&&a?.before?.updatedAt===input.expectedUpdatedAt&&a?.after?.id===eventId&&a?.after?.updatedAt===payloadRecord(receipt.response).updatedAt;}catch{return false;}});
     if(!valid)throw new Stage10QaEditError('OPERATION_ID_REUSED');
    }
    return {...payloadRecord(receipt.response),idempotentReplay:true};
   }
   if((incomeQa||nullAccountEdit)&&await isConsumedOperationIdentity(tx,workspaceId,input.operationId))throw new Stage10QaEditError('OPERATION_ID_REUSED');
   const state=await tx.appState.findUnique({
    where:{workspaceId},select:{revision:true,state:true},
   });
   if(!state||!isNormalizedPrimary(state.state))throw new Stage10QaEditError('STAGE10_QA_PRIMARY_REQUIRED');
   if(state.revision!==input.expectedRevision)throw new Stage10QaEditError('STAGE10_QA_REVISION_CONFLICT');
   const current=await tx.financialEvent.findFirst({
    where:{id:eventId,userId:ownerId,workspaceId,archivedAt:null},
    include:{
      account:true,category:true,paymentMethod:true,ledgerEntries:true,
      receipt:{select:{id:true}},payablePayment:{select:{id:true}},
      importedRow:{select:{id:true}},
    },
   });
   if(!current)throw new Stage10QaEditError('STAGE10_QA_EVENT_NOT_FOUND');
   const raw=payloadRecord(current.sourcePayload);
   const unassignedPending=!incomeQa&&current.type==='expense'&&current.status==='planned'&&current.accountId===null&&current.account===null&&raw.financialAccountId===null&&Number(current.signedAmount)<0&&current.ledgerEntries.length===0;
   if(raw.__megStage10QaSource!==(incomeQa?'web-monetary-income-create-v1':SOURCE)||current.legacyTransactionId!==current.id
     ||raw.id!==current.id||current.type!==domain
     ||!['paid','planned'].includes(current.status)
     ||current.receipt||current.payablePayment||current.importedRow
     ||(!unassignedPending&&(!current.account||!isMonetaryAccountType(current.account.type)))
     ||isBenefitFinancialEvent(current)
     ||normalized(current.paymentMethod?.type)==='CREDIT') {
    throw new Stage10QaEditError('STAGE10_QA_EDIT_DOMAIN_UNSUPPORTED');
   }
   if(incomeQa&&(current.status!=='paid'||Number(current.signedAmount)<=0||current.ledgerEntries.length!==1||
     current.ledgerEntries[0].accountId!==current.accountId||String(current.ledgerEntries[0].debit)!==String(current.amount)||Number(current.ledgerEntries[0].credit)!==0||current.ledgerEntries[0].date.getTime()!==current.date.getTime()))
    throw new Stage10QaEditError('STAGE10_QA_EDIT_DOMAIN_UNSUPPORTED');
   if(current.updatedAt.toISOString()!==input.expectedUpdatedAt)
      throw new Stage10QaEditError('STAGE10_QA_STALE_EVENT');
   // Mudanca de conta, data e situacao exige caracterizacao financeira de
   // saldos em varias competencias. Por ora apenas o writer deste recorte.
   if(input.accountId!==current.accountId
     ||input.date!==current.date.toISOString().slice(0,10)
     ||input.status!==current.status){
    throw new Stage10QaEditError('STAGE10_QA_SCOPE_ACCOUNT_DATE_STATUS_LOCKED');
   }
   const [account,category,method]=await Promise.all([
    input.accountId?activeAccountForUser(tx,ownerId,input.accountId):Promise.resolve(null),
    activeCategoryForUser(tx,ownerId,input.categoryId),
    activePaymentMethodForUser(tx,ownerId,input.paymentMethodId),
   ]);
   if((!unassignedPending&&(!account||!isMonetaryAccountType(account.type)))||!category||!method
     ||(incomeQa?category.type!=='income':(category.type && category.type!=='expense'))
     ||normalized(method.type)==='CREDIT'
     ||/CREDITO|CARTAO|VEROCARD/.test(normalized(method.name))
     ||isBenefitFinancialEvent({description:input.description,paymentMethod:method,account})){
    throw new Stage10QaEditError('STAGE10_QA_CATALOG_DOMAIN_UNSUPPORTED');
   }
   if(incomeQa){
    const catalog=await stage10QaIncomeCatalog(tx,ownerId);
    if(!catalog.ready||!catalog.ids.includes(method.id)||input.amount<=0||!Number.isSafeInteger(Math.round(input.amount*100))||Math.abs(input.amount*100-Math.round(input.amount*100))>0.00001)
      throw new Stage10QaEditError('STAGE10_QA_INCOME_INPUT_INVALID');
   }
   const resolved=resolveCanonicalFinancialStatus({
    type:domain,requestedStatus:input.status,category,paymentMethod:method,
   });
   if(resolved!==current.status)throw new Stage10QaEditError('STAGE10_QA_STATUS_POLICY_CONFLICT');
   const values=financialAmountValues(domain,input.amount);
   if(!Number.isFinite(values.signedAmount)||!Number.isFinite(values.amount)
     ||values.amount===0 ||Math.sign(values.signedAmount)!==Math.sign(Number(current.signedAmount))) {
    throw new Stage10QaEditError('STAGE10_QA_SIGN_CHANGE_REQUIRES_SPECIAL_WRITER');
   }
   if(input.description.trim().length<1||input.description.trim().length>160
     ||input.notes.length>1000)throw new Stage10QaEditError('STAGE10_QA_TEXT_INVALID');

   // A politica monetaria fica na API, nunca na tela. Em revisao de despesa
   // realizada, um aumento de debito afeta TODOS os saldos em datas futuras.
   if(current.status==='paid' && Number(values.signedAmount)<Number(current.signedAmount)){
    if(!account)throw new Stage10QaEditError('STAGE10_QA_CATALOG_DOMAIN_UNSUPPORTED');
    const dates=await tx.financialEvent.findMany({
     where:{userId:ownerId,accountId:account.id,archivedAt:null,
       date:{gte:current.date},status:{in:['paid','reconciled','confirmed']}},
     select:{date:true},orderBy:{date:'asc'},
    });
    const unique=[...new Set(dates.map(item=>item.date.toISOString().slice(0,10)))];
    if(unique.length>200)throw new Stage10QaEditError('STAGE10_QA_BALANCE_WINDOW_TOO_LARGE');
    const delta=Number(values.signedAmount)-Number(current.signedAmount);
    for(const day of unique){
     const balance=await monetaryAccountBalanceAt(tx,ownerId,account,day);
     if(Math.round((balance+delta)*100)<0){
       throw new Stage10QaEditError('STAGE10_QA_INSUFFICIENT_ACCOUNT_BALANCE');
     }
    }
   }
   const nextSource={
    ...raw,description:input.description.trim(),
    notes:input.notes.trim(),category:category.name,group:category.group||'',
    paymentMethod:method.name,amount:input.amount,...(incomeQa?{incomeAmount:Math.abs(input.amount)}:{expenseAmount:Math.abs(input.amount)}),
   };
   const beforeState=payloadRecord(state.state);
   const legacyRows=Array.isArray(beforeState.transactions)?beforeState.transactions:[];
   const replaced=legacyRows.map(row=>
     payloadRecord(row).id===current.id?nextSource:row
   );
   const candidate=buildNormalizationPreview({...beforeState,transactions:replaced},{
    workspaceId,userId:ownerId,revision:state.revision+1,
   });
   const projection=candidate.events.find(x=>x.legacyTransactionId===current.id);
   if(candidate.summary.invalidCount||!projection
     ||Number(projection.amount)!==Number(values.amount)
     ||Number(projection.signedAmount)!==Number(values.signedAmount)
     ||projection.accountId!==current.accountId||projection.type!==domain||projection.status!==current.status){
    throw new Stage10QaEditError('STAGE10_QA_MIRROR_PROJECTION_MISMATCH');
   }
   const updated=await tx.financialEvent.updateMany({
    where:{id:current.id,userId:ownerId,workspaceId,archivedAt:null,
      updatedAt:current.updatedAt},
    data:{
      description:input.description.trim(),notes:input.notes.trim(),
      categoryId:category.id,paymentMethodId:method.id,
      amount:values.amount,signedAmount:values.signedAmount,
      sourcePayload:nextSource as Prisma.InputJsonValue,
      sourceRevision:state.revision+1,
      amountBehavior:projection.amountBehavior,
      necessity:projection.necessity,frequency:projection.frequency,
      classificationConfidence:projection.classificationConfidence,
      classificationSource:projection.classificationSource,
    },
   });
   if(updated.count!==1)throw new Stage10QaEditError('STAGE10_QA_STALE_EVENT');
   await syncLedger(tx,current.id);
   let updatedEvent=await tx.financialEvent.findUniqueOrThrow({
    where:{id:current.id},
    include:{account:true,category:true,paymentMethod:true,ledgerEntries:true},
   });
   const mirror=await writeBackNormalizedEventsToAppState(tx,workspaceId,[updatedEvent]);
   if(!mirror.active||!mirror.changed||mirror.revision!==state.revision+1){
     throw new Stage10QaEditError('STAGE10_QA_MIRROR_NOT_CONFIRMED');
   }
   const after=await tx.appState.findUniqueOrThrow({where:{workspaceId},select:{state:true}});
   const final=buildNormalizationPreview(after.state,{
    workspaceId,userId:ownerId,revision:mirror.revision,
   });
   const rows=await tx.financialEvent.findMany({
    where:{
      workspaceId,legacyTransactionId:{not:null},archivedAt:null,
      NOT:{legacyTransactionId:{startsWith:OPENING_BALANCE_EVENT_PREFIX}},
    },
    select:{
     legacyTransactionId:true,date:true,description:true,type:true,status:true,
     amount:true,signedAmount:true,notes:true,sourcePayload:true,amountBehavior:true,
     necessity:true,frequency:true,classificationConfidence:true,classificationSource:true,
    },
   });
   if(final.summary.invalidCount||final.summary.validCount!==rows.length
     ||final.summary.fingerprint!==normalizationFingerprint(rows)){
    throw new Stage10QaEditError('STAGE10_QA_MIRROR_FINGERPRINT_DIVERGENCE');
   }
   // A mirror source refresh can change the final row version. Read it
   // inside the same transaction before creating audit and receipt.
   updatedEvent=await tx.financialEvent.findUniqueOrThrow({
    where:{id:current.id},include:{account:true,category:true,paymentMethod:true,ledgerEntries:true},
   });
   await recordFinancialAudit(tx,{
    actorId,entity:'FinancialEvent',entityId:current.id,
    action:'FINANCIAL_EVENT_UPDATED',before:current,after:updatedEvent,
    context:{
     contract,
     operationId:input.operationId,
     workspaceId,expectedRevision:input.expectedRevision,
     resultingRevision:mirror.revision,expectedUpdatedAt:input.expectedUpdatedAt,
    },
   });
   const response={
    id:updatedEvent.id,legacyTransactionId:updatedEvent.legacyTransactionId,
    updatedAt:updatedEvent.updatedAt.toISOString(),
    revision:mirror.revision,idempotentReplay:false,
   };
   await tx.cloudMutationReceipt.create({data:receiptCreateData({
    workspaceId,operationId:input.operationId,requestHash,
    mutationType,
    revision:mirror.revision,response,
   })});
   return response;
  });
 }catch(error){
  if(!incomeQa&&!nullAccountEdit&&error&&typeof error==='object'&&'code'in error
    &&(error as {code?:string}).code==='P2002'){
   const prior=await prisma.cloudMutationReceipt.findUnique({
    where:{workspaceId_operationId:{workspaceId,operationId:input.operationId}},
   });
   if(prior){
    if(prior.requestHash!==requestHash||prior.mutationType!=='STAGE10_QA_MONETARY_EDIT'){
     throw new Stage10QaEditError('OPERATION_ID_REUSED');
    }
    return {...payloadRecord(prior.response),idempotentReplay:true};
   }
  }
  throw error;
 }
}
