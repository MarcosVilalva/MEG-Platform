import type {FinancialEvent} from '../../app/finance-client';
import type {ExpenseCatalogs,ExpenseDraft} from '../stage10/ExpenseForm';
import {brlFromCanonicalDecimal,brlSignedDecimal} from '../stage10/brl-money-mask';
import {buildEditReadbackIdentity,editReadbackConfirmed,type EditReadbackIdentity} from './stage10-qa-edit-readback-contract';
import {runQaDurableEditLocked,type QaEditIntent} from './stage10-qa-durable-edit';
import {qaEditReservationKey,hasOtherQaReservation,type MutationStorage} from './stage10-qa-mutation-reservation';
export function incomeEditDraft(e:FinancialEvent|undefined,c:ExpenseCatalogs|null):ExpenseDraft|null{
 if(!e||!c||e.type!=='income'||e.status!=='paid'||e.legacyTransactionId!==e.id||e.sourcePayload?.__megStage10QaSource!=='web-monetary-income-create-v1'||!e.updatedAt||
 !e.accountId||!e.categoryId||!e.paymentMethodId||!c.accounts.some(a=>a.active&&a.kind==='monetary'&&a.id===e.accountId)||
 !c.categories.some(a=>a.active&&a.id===e.categoryId)||!c.paymentMethods.some(a=>a.active&&a.kind==='ordinary'&&a.id===e.paymentMethodId)||
 (!Number.isFinite(Number(e.signedAmount))||Number(e.signedAmount)<=0||Number(e.signedAmount)!==Number(e.amount)))return null;
 const money=brlFromCanonicalDecimal(String(e.amount));const amountInput=money&&brlSignedDecimal(money);
 if(!amountInput)return null;
 return {description:e.description,notes:e.notes??'',categoryId:e.categoryId,accountId:e.accountId,paymentMethodId:e.paymentMethodId,
  date:e.date.slice(0,10),amountInput,requestedStatus:'paid',modality:'cash',creditCardId:'',installmentsInput:'1',firstInstallmentDate:''};
}
export function incomeEditFields(e:FinancialEvent,d:ExpenseDraft,c:ExpenseCatalogs){
 const original=incomeEditDraft(e,c);
 if(!original||d.accountId!==original.accountId||d.date!==original.date||d.requestedStatus!=='paid'||d.modality!=='cash'||d.creditCardId||d.installmentsInput!=='1'||d.firstInstallmentDate||
  !c.categories.some(a=>a.active&&a.id===d.categoryId)||!c.paymentMethods.some(a=>a.active&&a.kind==='ordinary'&&a.id===d.paymentMethodId)||
  !/^(0|[1-9]\d*)\.\d{2}$/.test(d.amountInput)||Number(d.amountInput)<=0||!Number.isSafeInteger(Number(d.amountInput.replace('.','')))||
  Math.round(Number(d.amountInput)*100)!==Number(d.amountInput.replace('.',''))||!d.description.trim()||d.description.trim().length>160||d.notes.trim().length>1000)throw Error('QA_INCOME_EDIT_FIELDS_INVALID');
 const fields={description:d.description.trim(),notes:d.notes.trim(),date:d.date,status:'paid' as const,amount:Number(d.amountInput),accountId:d.accountId,categoryId:d.categoryId,paymentMethodId:d.paymentMethodId};
 if(fields.description===original.description&&fields.notes===original.notes&&fields.amount===Number(original.amountInput)&&fields.categoryId===original.categoryId&&fields.paymentMethodId===original.paymentMethodId)throw Error('QA_INCOME_EDIT_NO_CHANGES');
 return fields;
}
export type IncomeEditRequest=ReturnType<typeof incomeEditFields>&{workspaceId:string;operationId:string;expectedUpdatedAt:string;expectedRevision:number};
const record=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const safe=new Set(['STAGE10_QA_REVISION_CONFLICT','STAGE10_QA_STALE_EVENT','STAGE10_QA_SCOPE_ACCOUNT_DATE_STATUS_LOCKED','STAGE10_QA_CATALOG_DOMAIN_UNSUPPORTED','STAGE10_QA_INCOME_INPUT_INVALID','STAGE10_QA_INSUFFICIENT_ACCOUNT_BALANCE','STAGE10_QA_EDIT_DOMAIN_UNSUPPORTED']);
export function pendingIncomeEdit(storage:MutationStorage,userId:string){
 try{const r=record(JSON.parse(storage.getItem(qaEditReservationKey(userId))??'null'));return r.userId===userId&&record(r.readback).kind==='income';}catch{return false;}
}
type Ports={storage:MutationStorage;sessionMatches:()=>boolean;submit:(request:IncomeEditRequest)=>Promise<unknown>;lookup:(identity:EditReadbackIdentity)=>Promise<unknown>};
export async function submitIncomeEditLocked(p:Ports,userId:string,eventId:string,request:IncomeEditRequest){
 if(hasOtherQaReservation(p.storage,userId,'edit'))throw Error('QA_PREVIOUS_CREATE_NOT_RECONCILED');
 const readback=await buildEditReadbackIdentity(eventId,request,{kind:'income',legacyTransactionId:eventId,workspaceId:request.workspaceId});
 if(!p.sessionMatches()||hasOtherQaReservation(p.storage,userId,'edit'))throw Error('QA_INCOME_EDIT_CONTEXT_CHANGED');
 const intent:QaEditIntent={userId,eventId,operationId:request.operationId,payloadFingerprint:readback.requestHash,readback};
 let rejection=false;
 return runQaDurableEditLocked(p.storage,intent,p.sessionMatches,async()=>{
  try{await p.submit(request);}catch(error){
   const e=record(error);
   rejection=e.status===409&&e.disposition==='rejected-before-commit'&&e.workspaceId===request.workspaceId&&e.eventId===eventId&&e.operationId===request.operationId&&e.requestHash===readback.requestHash&&typeof e.code==='string'&&safe.has(e.code);
   if(rejection)throw error;
  }
  if(!p.sessionMatches())throw Error('QA_INCOME_EDIT_SESSION_CHANGED');
  const result=await p.lookup(readback);
  if(!editReadbackConfirmed(result,eventId,request.operationId,readback))throw Error('QA_INCOME_EDIT_RECEIPT_PENDING');
  return result;
 },()=>!rejection);
}
