/** Transport identity matching the canonical benefit writer receipt, not a financial calculation. */
export type BenefitCreateInput={
 workspaceId:string;description:string;type:'income'|'expense';date:string;amountDecimal:string;
 accountId:string;categoryId?:string;paymentMethodId:string;notes?:string;allowDuplicate?:boolean;
};
export type BenefitReadbackIdentity={workspaceId:string;month:string;requestHash:string};
function record(value:unknown):Record<string,unknown>{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
export async function benefitCreateReadbackIdentity(input:BenefitCreateInput):Promise<BenefitReadbackIdentity>{
 const date=new Date(input.date+'T12:00:00Z');
 const amount=Number(input.amountDecimal),cents=Number(input.amountDecimal.replace('.',''));
 if(!input.workspaceId||!/^\d{4}-\d{2}-\d{2}$/.test(input.date)||!Number.isFinite(date.getTime())||
  date.toISOString().slice(0,10)!==input.date||!/^\d+\.\d{2}$/.test(input.amountDecimal)||
  !Number.isSafeInteger(cents)||cents<=0||Math.round(amount*100)!==cents||
  (input.type!=='expense'&&input.type!=='income')||!input.description.trim()||!input.accountId||!input.paymentMethodId)
  throw new Error('QA_BENEFIT_IDENTITY_INVALID');
 // Keep keys identical to createBenefitEventProtected; operationId and allowDuplicate
 // are excluded by the existing canonical receipt contract.
 const payload:Record<string,unknown>={contract:'benefit',description:input.description.trim(),type:input.type,
  date:input.date,amount,accountId:input.accountId,categoryId:input.categoryId,paymentMethodId:input.paymentMethodId,
  notes:input.notes?.trim()};
 const canonical=Object.fromEntries(Object.keys(payload).sort().map(key=>[key,payload[key]]));
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical)));
 return {workspaceId:input.workspaceId,month:input.date.slice(0,7),
  requestHash:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')};
}
export function benefitReadbackPath(operationId:string,identity:BenefitReadbackIdentity){
 return '/finance/stage10-qa-benefit-events/operation/'+encodeURIComponent(operationId)+'?'+
  new URLSearchParams(identity).toString();
}
export function benefitReadbackConfirmed(value:unknown,operationId:string,identity:BenefitReadbackIdentity,eventId?:string){
 const r=record(value);
 if(r.status!=='found'||r.operationId!==operationId||r.workspaceId!==identity.workspaceId||
  r.requestHash!==identity.requestHash||typeof r.eventId!=='string'||!r.eventId||
  (eventId!==undefined&&r.eventId!==eventId)||typeof r.date!=='string'||r.date.slice(0,7)!==identity.month||
  !/^\d{4}-\d{2}-\d{2}$/.test(r.date))return false;
 const date=new Date(r.date+'T12:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===r.date;
}
