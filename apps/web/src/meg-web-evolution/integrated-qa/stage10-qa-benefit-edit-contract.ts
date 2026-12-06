/** Canonical benefit-edit transport, without financial calculations in the UI. */
export type BenefitEditFields={description:string;date:string;amountDecimal:string;categoryId:string;notes:string};
export type BenefitEditTarget={workspaceId:string;eventId:string;expectedUpdatedAt:string;accountId:string;paymentMethodId:string};
export type BenefitEditSnapshot=BenefitEditTarget&BenefitEditFields&{type:'expense';status:'paid'};
export type BenefitEditIdentity={workspaceId:string;eventId:string;expectedUpdatedAt:string;month:string;requestHash:string};
export type BenefitEditPayload=Omit<BenefitEditTarget,'eventId'>&BenefitEditFields;
export const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
export const id=(v:unknown):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=128;
export const version=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export const hashString=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
function day(v:unknown):v is string{
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
 const d=new Date(v+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;
}
function amount(v:unknown):v is string{
 if(typeof v!=='string'||!/^(0|[1-9]\d*)\.\d{2}$/.test(v))return false;
 const cents=Number(v.replace('.',''));return Number.isSafeInteger(cents)&&cents>0&&Math.round(Number(v)*100)===cents;
}
const targetKeys=['workspaceId','eventId','expectedUpdatedAt','accountId','paymentMethodId'];
const fieldKeys=['description','date','amountDecimal','categoryId','notes'];
function fields(v:Record<string,unknown>):BenefitEditFields{
 const {description,date,amountDecimal,categoryId,notes}=v;
 if(typeof description!=='string'||description.trim().length<2||description.trim().length>160||
  typeof notes!=='string'||notes.trim().length>1000||!day(date)||!amount(amountDecimal)||!id(categoryId))throw Error('BENEFIT_EDIT_FIELDS_INVALID');
 return {description:description.trim(),date,amountDecimal,categoryId,notes:notes.trim()};
}
export function normalizeBenefitEdit(target:BenefitEditTarget,changes:BenefitEditFields):BenefitEditPayload{
 const t=obj(target),f=obj(changes);
 if(Object.keys(t).length!==targetKeys.length||Object.keys(t).some(k=>!targetKeys.includes(k))||
  !id(t.workspaceId)||!id(t.eventId)||!version(t.expectedUpdatedAt)||!id(t.accountId)||!id(t.paymentMethodId)||
  Object.keys(f).length!==fieldKeys.length||Object.keys(f).some(k=>!fieldKeys.includes(k)))throw Error('BENEFIT_EDIT_SCOPE_INVALID');
 return {workspaceId:t.workspaceId,expectedUpdatedAt:t.expectedUpdatedAt,accountId:t.accountId,paymentMethodId:t.paymentMethodId,...fields(f)};
}
export function validateBenefitEditSnapshot(raw:unknown,workspaceId:string,eventId:string,binding:{accountId:string;paymentMethodId:string}):BenefitEditSnapshot{
 const r=obj(raw);
 if(Object.keys(r).length!==12||Object.keys(r).some(k=>![...targetKeys,...fieldKeys,'type','status'].includes(k))||
  r.workspaceId!==workspaceId||r.eventId!==eventId||r.accountId!==binding.accountId||r.paymentMethodId!==binding.paymentMethodId||
  !id(r.eventId)||!id(r.workspaceId)||!id(r.accountId)||!id(r.paymentMethodId)||!version(r.expectedUpdatedAt)||
  r.type!=='expense'||r.status!=='paid')throw Error('BENEFIT_EDIT_SNAPSHOT_INVALID');
 return {...fields(r),workspaceId,eventId,expectedUpdatedAt:r.expectedUpdatedAt,accountId:r.accountId,paymentMethodId:r.paymentMethodId,type:'expense',status:'paid'};
}
export async function benefitEditIdentity(eventId:string,payload:BenefitEditPayload):Promise<BenefitEditIdentity>{
 const {workspaceId,amountDecimal,...rest}=payload;
 const shape:Record<string,unknown>={contract:'benefit-update',eventId,...rest,type:'expense',amount:Number(amountDecimal)};
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(Object.fromEntries(Object.keys(shape).sort().map(k=>[k,shape[k]])))));
 return {workspaceId,eventId,expectedUpdatedAt:payload.expectedUpdatedAt,month:payload.date.slice(0,7),requestHash:Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')};
}
export const benefitEditPath=(eventId:string)=>'/finance/stage10-qa-benefit-events/'+encodeURIComponent(eventId);
export function benefitEditReadbackPath(operationId:string,i:BenefitEditIdentity){
 return '/finance/stage10-qa-benefit-events/edit-operation/'+encodeURIComponent(operationId)+'?'+new URLSearchParams({workspaceId:i.workspaceId,eventId:i.eventId,expectedUpdatedAt:i.expectedUpdatedAt,month:i.month,requestHash:i.requestHash});
}
export function benefitEditConfirmed(raw:unknown,operationId:string,i:BenefitEditIdentity,ackVersion?:string):raw is {updatedAt:string}{
 const r=obj(raw);
 return r.status==='found'&&r.operationId===operationId&&r.workspaceId===i.workspaceId&&r.eventId===i.eventId&&r.requestHash===i.requestHash&&
  day(r.date)&&r.date.slice(0,7)===i.month&&version(r.updatedAt)&&r.updatedAt>i.expectedUpdatedAt&&(!ackVersion||r.updatedAt===ackVersion);
}
