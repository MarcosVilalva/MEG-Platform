import {obj,id,version,uuid,hashString} from './stage10-qa-benefit-edit-contract';
export const REVERSAL_PROTOCOL='meg-stage10-qa-credit-reversal-v1';
export type ReversalTarget={workspaceId:string;sourcePurchaseId:string;expectedSnapshot:string};
export type ReversalFields={date:string;statementMonth:string;amountDecimal:string;reason:string};
export type ReversalPayload=Omit<ReversalTarget,'sourcePurchaseId'>&ReversalFields;
export type ReversalIdentity=ReversalTarget&{requestHash:string};
export const rejectionCodes=new Set(['QA_CREDIT_REVERSAL_SOURCE_INVALID','QA_CREDIT_REVERSAL_DATE_INVALID','QA_CREDIT_REVERSAL_STALE','QA_CREDIT_REVERSAL_HISTORY_INVALID','QA_CREDIT_REVERSAL_EXCEEDS_SOURCE','QA_CREDIT_REVERSAL_DUPLICATE']);
const exact=(o:Record<string,unknown>,keys:string[])=>Object.keys(o).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(o,k));
export function normalizeReversal(target:ReversalTarget,fields:ReversalFields):ReversalPayload{
 const t=obj(target),f=obj(fields);
 if(!exact(t,['workspaceId','sourcePurchaseId','expectedSnapshot'])||!id(t.workspaceId)||!id(t.sourcePurchaseId)||!hashString(t.expectedSnapshot)||
 !exact(f,['date','statementMonth','amountDecimal','reason'])||typeof f.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(f.date)||
 !version(f.date+'T12:00:00.000Z')||typeof f.statementMonth!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(f.statementMonth)||typeof f.amountDecimal!=='string'||!/^(0|[1-9]\d*)\.\d{2}$/.test(f.amountDecimal)||
 typeof f.reason!=='string'||f.reason.trim().length<2||f.reason.trim().length>1000)throw Error('CREDIT_REVERSAL_INPUT_INVALID');
 const cents=Number(f.amountDecimal.replace('.',''));
 if(!Number.isSafeInteger(cents)||cents<=0||Math.round(Number(f.amountDecimal)*100)!==cents)throw Error('CREDIT_REVERSAL_INPUT_INVALID');
 return {workspaceId:t.workspaceId,expectedSnapshot:t.expectedSnapshot,date:f.date,statementMonth:f.statementMonth,amountDecimal:f.amountDecimal,reason:f.reason.trim()};
}
export async function reversalIdentity(actorId:string,sourcePurchaseId:string,payload:ReversalPayload):Promise<ReversalIdentity>{
 if(!id(actorId)||!id(sourcePurchaseId))throw Error('CREDIT_REVERSAL_IDENTITY_INVALID');
 const shape:Record<string,unknown>={protocol:REVERSAL_PROTOCOL,actorId,sourcePurchaseId,...payload};
 const data=JSON.stringify(Object.fromEntries(Object.keys(shape).sort().map(k=>[k,shape[k]])));
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data));
 return {workspaceId:payload.workspaceId,sourcePurchaseId,expectedSnapshot:payload.expectedSnapshot,requestHash:Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')};
}
export const reversalPath=(sourcePurchaseId:string)=>'/cards/stage10-qa-purchases/'+encodeURIComponent(sourcePurchaseId)+'/reversal';
export function reversalReceiptPath(operationId:string,i:ReversalIdentity){
 return '/cards/stage10-qa-purchases/reversal-operation/'+encodeURIComponent(operationId)+'?'+new URLSearchParams({workspaceId:i.workspaceId,sourcePurchaseId:i.sourcePurchaseId,requestHash:i.requestHash});
}
export function exactReversalReceipt(raw:unknown,actorId:string,operationId:string,i:ReversalIdentity):raw is {reversalPurchaseId:string;installmentId:string}{
 const r=obj(raw);
 return r.status==='found'&&r.actorId===actorId&&r.operationId===operationId&&r.workspaceId===i.workspaceId&&r.sourcePurchaseId===i.sourcePurchaseId&&r.requestHash===i.requestHash&&r.expectedSnapshot===i.expectedSnapshot&&
 id(r.reversalPurchaseId)&&r.reversalPurchaseId!==i.sourcePurchaseId&&id(r.installmentId);
}
export function exactReversalRejection(raw:unknown,actorId:string,operationId:string,i:ReversalIdentity){
 const r=obj(raw);
 return r.status===409&&r.disposition==='rejected-before-commit'&&r.actorId===actorId&&r.operationId===operationId&&r.workspaceId===i.workspaceId&&r.sourcePurchaseId===i.sourcePurchaseId&&r.requestHash===i.requestHash&&typeof r.code==='string'&&rejectionCodes.has(r.code)?r.code:null;
}


export type ReversalSnapshot=ReversalTarget&{description:string;sourceDate:string;cardId:string;originalDecimal:string;reversedDecimal:string;remainingDecimal:string;eligible:boolean};
const snapshotKeys=['workspaceId','sourcePurchaseId','expectedSnapshot','description','sourceDate','cardId','originalDecimal','reversedDecimal','remainingDecimal','eligible'];
function canonicalDecimal(v:unknown):v is string{
 return typeof v==='string'&&/^(0|[1-9]\d*)\.\d{2}$/.test(v)&&Number.isSafeInteger(Number(v.replace('.','')));
}
/** Display data only: never calculate remaining credit or infer eligibility from grid totals. */
export function validateReversalSnapshot(raw:unknown,workspaceId:string,sourcePurchaseId:string,cardId:string):ReversalSnapshot{
 const r=obj(raw);
 if(!exact(r,snapshotKeys)||r.workspaceId!==workspaceId||r.sourcePurchaseId!==sourcePurchaseId||
 !id(r.workspaceId)||!id(r.sourcePurchaseId)||!hashString(r.expectedSnapshot)||typeof r.description!=='string'||!r.description.trim()||r.description.length>160||
 typeof r.sourceDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.sourceDate)||!version(r.sourceDate+'T12:00:00.000Z')||
 !id(r.cardId)||r.cardId!==cardId||
 !canonicalDecimal(r.originalDecimal)||r.originalDecimal==='0.00'||!canonicalDecimal(r.reversedDecimal)||!canonicalDecimal(r.remainingDecimal)||
 typeof r.eligible!=='boolean'||r.eligible!==(r.remainingDecimal!=='0.00'))throw Error('CREDIT_REVERSAL_SNAPSHOT_INVALID');
 return r as ReversalSnapshot;
}
export const reversalSnapshotPath=(sourcePurchaseId:string,workspaceId:string)=>reversalPath(sourcePurchaseId)+'-snapshot?'+new URLSearchParams({workspaceId});
/** Only normalize the user's decimal input; the API authorizes the amount. */
export function reversalFormRequest(snapshot:ReversalSnapshot,fields:{date:string;statementMonth:string;amountInput:string;reason:string}){
 if(!snapshot.eligible)throw Error('CREDIT_REVERSAL_EXHAUSTED');
 const m=/^([0-9]+)(?:[,.]([0-9]{1,2}))?$/.exec(fields.amountInput.trim());
 if(!m||m[1].length>15)throw Error('CREDIT_REVERSAL_INPUT_INVALID');
 const amountDecimal=m[1].replace(/^0+(?=\d)/,'')+'.'+(m[2]??'').padEnd(2,'0');
 const target:ReversalTarget={workspaceId:snapshot.workspaceId,sourcePurchaseId:snapshot.sourcePurchaseId,expectedSnapshot:snapshot.expectedSnapshot};
 const {date,statementMonth,reason,amountDecimal:amount}=normalizeReversal(target,{date:fields.date,statementMonth:fields.statementMonth,amountDecimal,reason:fields.reason});
 if(date<snapshot.sourceDate)throw Error('CREDIT_REVERSAL_DATE_INVALID');
 return {target,fields:{date,statementMonth,amountDecimal:amount,reason}};
}
export function reversalMoneyLabel(value:string){
 return 'R$ '+value.split('.')[0].replace(/\B(?=(\d{3})+(?!\d))/g,'.')+','+value.split('.')[1];
}
