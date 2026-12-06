/** Transport identity only; no financial calculation or stored request body. */
export type EditReadbackKind='monetary'|'historical'|'income'|'archive';
export type EditReadbackIdentity={
 kind:EditReadbackKind;legacyTransactionId:string;requestHash:string;
 expectedRevision:number;expectedUpdatedAt:string;workspaceId?:string;
};
export type EditReadbackOptions=Pick<EditReadbackIdentity,'kind'|'legacyTransactionId'|'workspaceId'>;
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
 return (r.kind==='monetary'||r.kind==='historical'||(r.kind==='income'||r.kind==='archive')&&typeof r.workspaceId==='string'&&r.workspaceId.length>0)&&
  typeof r.legacyTransactionId==='string'&&r.legacyTransactionId.length>0&&r.legacyTransactionId.length<=256&&
  typeof r.requestHash==='string'&&/^[a-f0-9]{64}$/.test(r.requestHash)&&
  typeof r.expectedRevision==='number'&&Number.isSafeInteger(r.expectedRevision)&&
  r.expectedRevision>=0&&r.expectedRevision<Number.MAX_SAFE_INTEGER&&
  typeof r.expectedUpdatedAt==='string'&&Number.isFinite(Date.parse(r.expectedUpdatedAt));
}
export async function buildEditReadbackIdentity(eventId:string,request:unknown,options:EditReadbackOptions):Promise<EditReadbackIdentity>{
 const r=record(request);
 if(options.kind==='archive'){
  if(!options.workspaceId||r.workspaceId!==options.workspaceId||options.legacyTransactionId!==eventId)throw Error('QA_ARCHIVE_IDENTITY_INVALID');
  const shape={ids:[eventId],archive:true,expectedUpdatedAtById:{[eventId]:r.expectedUpdatedAt},protocol:'meg-stage10-qa-archive-v1',workspaceId:r.workspaceId,expectedRevision:r.expectedRevision};
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonicalValue(shape))));
  const identity={...options,requestHash:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join(''),expectedRevision:r.expectedRevision,expectedUpdatedAt:r.expectedUpdatedAt};
  if(!validEditReadback(identity))throw Error('QA_ARCHIVE_IDENTITY_INVALID');return identity;
 }
 if(typeof r.description!=='string'||typeof r.notes!=='string')throw new Error('QA_EDIT_READBACK_REQUEST_INVALID');
 if(options.kind==='income'&&r.workspaceId!==options.workspaceId)throw Error('QA_INCOME_EDIT_WORKSPACE_MISMATCH');
 const payload=options.kind==='income'?{protocol:'meg-stage10-qa-income-edit-v1',eventId,...r,operationId:undefined}:options.kind==='monetary'?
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
 if(identity.kind==='archive')return '/finance/events/stage10-qa-archive-operation/'+encodeURIComponent(operationId)+'?'+new URLSearchParams({workspaceId:identity.workspaceId!,eventId,requestHash:identity.requestHash,expectedRevision:String(identity.expectedRevision),expectedUpdatedAt:identity.expectedUpdatedAt});
 const path=identity.kind==='income'?'stage10-qa-income-edit-operation':identity.kind==='monetary'?'stage10-qa-edit-operation':'stage10-historical-edit-operation';
 const query=new URLSearchParams({eventId,legacyTransactionId:identity.legacyTransactionId,
  requestHash:identity.requestHash,expectedRevision:String(identity.expectedRevision),
  expectedUpdatedAt:identity.expectedUpdatedAt});
 if(identity.kind==='income'&&identity.workspaceId)query.set('workspaceId',identity.workspaceId);
 return '/finance/events/'+path+'/'+encodeURIComponent(operationId)+'?'+query.toString();
}
export function editReadbackConfirmed(value:unknown,eventId:string,operationId:string,identity:EditReadbackIdentity){
 const r=record(value);
 if(identity.kind==='archive')return r.status==='found'&&r.operationId===operationId&&r.workspaceId===identity.workspaceId&&r.eventId===eventId&&r.requestHash===identity.requestHash&&r.revision===identity.expectedRevision+1&&typeof r.archivedAt==='string'&&Number.isFinite(Date.parse(r.archivedAt))&&new Date(r.archivedAt).toISOString()===r.archivedAt;
 return r.status==='found'&&r.kind===identity.kind&&r.eventId===eventId&&r.operationId===operationId&&
  r.legacyTransactionId===identity.legacyTransactionId&&r.requestHash===identity.requestHash&&
  r.revision===identity.expectedRevision+1&&typeof r.updatedAt==='string'&&Number.isFinite(Date.parse(r.updatedAt));
}
