import {obj,id,version,uuid,hashString} from './stage10-qa-benefit-edit-contract';
export const REVERSAL_PROTOCOL='meg-stage10-qa-benefit-reversal-v1';
export type ReversalTarget={workspaceId:string;sourceEventId:string;expectedUpdatedAt:string};
export type ReversalFields={date:string;amountDecimal:string;reason:string};
export type ReversalPayload=Omit<ReversalTarget,'sourceEventId'>&ReversalFields;
export type ReversalIdentity=ReversalTarget&{requestHash:string};
export const rejectionCodes=new Set(['QA_BENEFIT_REVERSAL_SOURCE_INVALID','QA_BENEFIT_REVERSAL_DATE_INVALID','FINANCIAL_EVENT_STALE_VERSION','QA_BENEFIT_REVERSAL_HISTORY_INVALID','QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE','QA_BENEFIT_REVERSAL_DUPLICATE']);
const exact=(o:Record<string,unknown>,keys:string[])=>Object.keys(o).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(o,k));
export function normalizeReversal(target:ReversalTarget,fields:ReversalFields):ReversalPayload{
 const t=obj(target),f=obj(fields);
 if(!exact(t,['workspaceId','sourceEventId','expectedUpdatedAt'])||!id(t.workspaceId)||!id(t.sourceEventId)||!version(t.expectedUpdatedAt)||
 !exact(f,['date','amountDecimal','reason'])||typeof f.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(f.date)||
 !version(f.date+'T12:00:00.000Z')||typeof f.amountDecimal!=='string'||!/^(0|[1-9]\d*)\.\d{2}$/.test(f.amountDecimal)||
 typeof f.reason!=='string'||f.reason.trim().length<2||f.reason.trim().length>1000)throw Error('BENEFIT_REVERSAL_INPUT_INVALID');
 const cents=Number(f.amountDecimal.replace('.',''));
 if(!Number.isSafeInteger(cents)||cents<=0||Math.round(Number(f.amountDecimal)*100)!==cents)throw Error('BENEFIT_REVERSAL_INPUT_INVALID');
 return {workspaceId:t.workspaceId,expectedUpdatedAt:t.expectedUpdatedAt,date:f.date,amountDecimal:f.amountDecimal,reason:f.reason.trim()};
}
export async function reversalIdentity(actorId:string,sourceEventId:string,payload:ReversalPayload):Promise<ReversalIdentity>{
 if(!id(actorId)||!id(sourceEventId))throw Error('BENEFIT_REVERSAL_IDENTITY_INVALID');
 const shape:Record<string,unknown>={protocol:REVERSAL_PROTOCOL,actorId,sourceEventId,...payload};
 const data=JSON.stringify(Object.fromEntries(Object.keys(shape).sort().map(k=>[k,shape[k]])));
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data));
 return {workspaceId:payload.workspaceId,sourceEventId,expectedUpdatedAt:payload.expectedUpdatedAt,requestHash:Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')};
}
export const reversalPath=(sourceEventId:string)=>'/finance/stage10-qa-benefit-events/'+encodeURIComponent(sourceEventId)+'/reversal';
export function reversalReceiptPath(operationId:string,i:ReversalIdentity){
 return '/finance/stage10-qa-benefit-events/reversal-operation/'+encodeURIComponent(operationId)+'?'+new URLSearchParams({workspaceId:i.workspaceId,sourceEventId:i.sourceEventId,requestHash:i.requestHash});
}
export function exactReversalReceipt(raw:unknown,actorId:string,operationId:string,i:ReversalIdentity):raw is {eventId:string;updatedAt:string}{
 const r=obj(raw);
 return r.status==='found'&&r.actorId===actorId&&r.operationId===operationId&&r.workspaceId===i.workspaceId&&r.sourceEventId===i.sourceEventId&&r.requestHash===i.requestHash&&r.expectedUpdatedAt===i.expectedUpdatedAt&&
 id(r.eventId)&&r.eventId!==i.sourceEventId&&version(r.updatedAt)&&version(r.date)&&id(r.ledgerId);
}
export function exactReversalRejection(raw:unknown,actorId:string,operationId:string,i:ReversalIdentity){
 const r=obj(raw);
 return r.status===409&&r.disposition==='rejected-before-commit'&&r.actorId===actorId&&r.operationId===operationId&&r.workspaceId===i.workspaceId&&r.sourceEventId===i.sourceEventId&&r.requestHash===i.requestHash&&typeof r.code==='string'&&rejectionCodes.has(r.code)?r.code:null;
}


export type ReversalSnapshot=ReversalTarget&{description:string;sourceDate:string;accountId:string;paymentMethodId:string;originalDecimal:string;reversedDecimal:string;remainingDecimal:string;eligible:boolean};
const snapshotKeys=['workspaceId','sourceEventId','expectedUpdatedAt','description','sourceDate','accountId','paymentMethodId','originalDecimal','reversedDecimal','remainingDecimal','eligible'];
function canonicalDecimal(v:unknown):v is string{
 return typeof v==='string'&&/^(0|[1-9]\d*)\.\d{2}$/.test(v)&&Number.isSafeInteger(Number(v.replace('.','')));
}
/** Display data only: never calculate remaining credit or infer eligibility from grid totals. */
export function validateReversalSnapshot(raw:unknown,workspaceId:string,sourceEventId:string,binding:{accountId:string;paymentMethodId:string}):ReversalSnapshot{
 const r=obj(raw);
 if(!exact(r,snapshotKeys)||r.workspaceId!==workspaceId||r.sourceEventId!==sourceEventId||
 !id(r.workspaceId)||!id(r.sourceEventId)||!version(r.expectedUpdatedAt)||typeof r.description!=='string'||!r.description.trim()||r.description.length>160||
 typeof r.sourceDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.sourceDate)||!version(r.sourceDate+'T12:00:00.000Z')||
 !id(r.accountId)||r.accountId!==binding.accountId||!id(r.paymentMethodId)||r.paymentMethodId!==binding.paymentMethodId||
 !canonicalDecimal(r.originalDecimal)||r.originalDecimal==='0.00'||!canonicalDecimal(r.reversedDecimal)||!canonicalDecimal(r.remainingDecimal)||
 typeof r.eligible!=='boolean'||r.eligible!==(r.remainingDecimal!=='0.00'))throw Error('BENEFIT_REVERSAL_SNAPSHOT_INVALID');
 return r as ReversalSnapshot;
}
export const reversalSnapshotPath=(sourceEventId:string,workspaceId:string)=>reversalPath(sourceEventId)+'-snapshot?'+new URLSearchParams({workspaceId});
/** Only normalize the user's decimal input; the API authorizes the amount. */
export function reversalFormRequest(snapshot:ReversalSnapshot,fields:{date:string;amountInput:string;reason:string}){
 if(!snapshot.eligible)throw Error('BENEFIT_REVERSAL_EXHAUSTED');
 const m=/^([0-9]+)(?:[,.]([0-9]{1,2}))?$/.exec(fields.amountInput.trim());
 if(!m||m[1].length>15)throw Error('BENEFIT_REVERSAL_INPUT_INVALID');
 const amountDecimal=m[1].replace(/^0+(?=\d)/,'')+'.'+(m[2]??'').padEnd(2,'0');
 const target:ReversalTarget={workspaceId:snapshot.workspaceId,sourceEventId:snapshot.sourceEventId,expectedUpdatedAt:snapshot.expectedUpdatedAt};
 const {date,reason,amountDecimal:amount}=normalizeReversal(target,{date:fields.date,amountDecimal,reason:fields.reason});
 if(date<snapshot.sourceDate)throw Error('BENEFIT_REVERSAL_DATE_INVALID');
 return {target,fields:{date,amountDecimal:amount,reason}};
}
export function reversalMoneyLabel(value:string){
 return 'R$ '+value.split('.')[0].replace(/\B(?=(\d{3})+(?!\d))/g,'.')+','+value.split('.')[1];
}
