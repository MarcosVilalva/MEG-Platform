/** Transport identity only; no financial calculation or stored request body. */
export type EditReadbackKind='monetary'|'historical';
export type EditReadbackIdentity={
 kind:EditReadbackKind;legacyTransactionId:string;requestHash:string;
 expectedRevision:number;expectedUpdatedAt:string;
};
export type EditReadbackOptions=Pick<EditReadbackIdentity,'kind'|'legacyTransactionId'>;
function record(v:unknown):Record<string,unknown>{
 return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
}
function canonicalValue(value:unknown):unknown{
 if(Array.isArray(value))return value.map(canonicalValue);
 if(!value||typeof value!=='object')return value;
 const obj=value as Record<string,unknown>;
 return Object.fromEntries(Object.keys(obj).sort().map(key=>[key,canonicalValue(obj[key])]));
}
export function validEditReadback(v:unknown):v is EditReadbackIdentity{
 const r=record(v);
 return (r.kind==='monetary'||r.kind==='historical')&&
  typeof r.legacyTransactionId==='string'&&r.legacyTransactionId.length>0&&r.legacyTransactionId.length<=256&&
  typeof r.requestHash==='string'&&/^[a-f0-9]{64}$/.test(r.requestHash)&&
  typeof r.expectedRevision==='number'&&Number.isSafeInteger(r.expectedRevision)&&
  r.expectedRevision>=0&&r.expectedRevision<Number.MAX_SAFE_INTEGER&&
  typeof r.expectedUpdatedAt==='string'&&Number.isFinite(Date.parse(r.expectedUpdatedAt));
}
export async function buildEditReadbackIdentity(eventId:string,request:unknown,options:EditReadbackOptions):Promise<EditReadbackIdentity>{
 const r=record(request);
 if(typeof r.description!=='string'||typeof r.notes!=='string')throw new Error('QA_EDIT_READBACK_REQUEST_INVALID');
 const payload=options.kind==='monetary'?
  {protocol:'meg-stage10-qa-expense-edit-v1',eventId,...r,operationId:undefined}:
  {protocol:'stage10-historical-text-edit-v1',eventId,description:r.description.trim(),notes:r.notes.trim(),
   expectedUpdatedAt:r.expectedUpdatedAt,expectedRevision:r.expectedRevision,
   amount:r.amount,categoryId:r.categoryId,paymentMethodId:r.paymentMethodId,date:r.date,accountId:r.accountId};
 const hash=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonicalValue(payload))));
 const identity={...options,requestHash:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join(''),
  expectedRevision:r.expectedRevision,expectedUpdatedAt:r.expectedUpdatedAt};
 if(!validEditReadback(identity))throw new Error('QA_EDIT_READBACK_IDENTITY_INVALID');
 return identity;
}
export function editReadbackPath(eventId:string,operationId:string,identity:EditReadbackIdentity){
 const path=identity.kind==='monetary'?'stage10-qa-edit-operation':'stage10-historical-edit-operation';
 const query=new URLSearchParams({eventId,legacyTransactionId:identity.legacyTransactionId,
  requestHash:identity.requestHash,expectedRevision:String(identity.expectedRevision),
  expectedUpdatedAt:identity.expectedUpdatedAt});
 return '/finance/events/'+path+'/'+encodeURIComponent(operationId)+'?'+query.toString();
}
export function editReadbackConfirmed(value:unknown,eventId:string,operationId:string,identity:EditReadbackIdentity){
 const r=record(value);
 return r.status==='found'&&r.kind===identity.kind&&r.eventId===eventId&&r.operationId===operationId&&
  r.legacyTransactionId===identity.legacyTransactionId&&r.requestHash===identity.requestHash&&
  r.revision===identity.expectedRevision+1&&typeof r.updatedAt==='string'&&Number.isFinite(Date.parse(r.updatedAt));
}
