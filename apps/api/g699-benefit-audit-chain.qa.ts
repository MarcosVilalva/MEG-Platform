/** G699 QA-only verifier for a complete historical benefit event audit chain.
 * Never infer a previous version from the present event state alone.
 */
import { prisma } from '@meg/database';

type FinancialAudit = {
  id:string;entityId:string;action:string;metadata:string|null;createdAt:Date;
};
type AuditPayload = {
  before?:unknown;after?:unknown;
  context?:{operationId?:unknown;workspaceId?:unknown;contract?:unknown;benefitDirection?:unknown};
};
const ACTIONS=new Set(['BENEFIT_EVENT_CREATED','BENEFIT_EVENT_UPDATED']);
const FIELDS=[
  'id','workspaceId','userId','description','type','status','date','competence',
  'amount','signedAmount','notes','accountId','categoryId','paymentMethodId',
  'archivedAt','createdAt','updatedAt',
] as const;

function asRecord(value:unknown):Record<string,any>|null {
  return value && typeof value==='object' && !Array.isArray(value)
    ? value as Record<string,any> : null;
}
function numericCents(value:unknown):number|null {
  const cents=Math.round(Number(value)*100);
  return Number.isSafeInteger(cents)?cents:null;
}
function normalizedText(value:unknown):string {
  return String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
}
function normalizedDate(value:unknown):string|null {
  if(value instanceof Date) return value.toISOString();
  if(typeof value==='string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return null;
}
/** A deterministic projection from Prisma and JSON audit snapshots.
 * Ledger entry IDs are checked: edits DELETE old ledger + INSERT new ledger.
 */
function snapshot(value:unknown):string|null {
  const v=asRecord(value);
  if(!v || !v.id || !v.workspaceId || !v.userId) return null;
  if(!Array.isArray(v.ledgerEntries) || v.ledgerEntries.length!==1) return null;
  const ledger=v.ledgerEntries.map((entry:unknown)=>{
    const e=asRecord(entry);if(!e)return null;
    const debit=numericCents(e.debit),credit=numericCents(e.credit);
    if(!e.id || !e.eventId || !e.accountId || debit===null || credit===null)return null;
    return {id:String(e.id),eventId:String(e.eventId),accountId:String(e.accountId),
      date:normalizedDate(e.date),debit,credit,memo:String(e.memo??'')};
  });
  if(ledger.some(x=>x===null))return null;
  const amount=numericCents(v.amount),signed=numericCents(v.signedAmount);
  if(amount===null || signed===null || amount<=0)return null;
  if(v.status!=='paid' || !['income','expense'].includes(v.type))return null;
  if(signed!==(v.type==='income'?amount:-amount))return null;
  const e=ledger[0]!;
  if(e.eventId!==v.id || e.accountId!==v.accountId || e.date!==normalizedDate(v.date) ||
     e.memo!==v.description ||
     e.debit!==(v.type==='income'?amount:0) || e.credit!==(v.type==='expense'?amount:0))
    return null;
  if(normalizedText(asRecord(v.account)?.type)!=='BENEFIT' ||
     normalizedText(asRecord(v.paymentMethod)?.name)!=='VEROCARD')return null;
  const fields=FIELDS.map((name)=>{
    let val=v[name];
    if(name==='amount'||name==='signedAmount')val=numericCents(val);
    if(['date','createdAt','updatedAt','archivedAt'].includes(name))val=val==null?null:normalizedDate(val);
    return val===undefined?null:val;
  });
  if(!fields[0]||!fields[1]||!fields[2]||!fields[fields.length-1])return null;
  return JSON.stringify({fields,ledger});
}

export async function verifiedBenefitUpdateAuditIds():Promise<{
  eventsWithUpdates:Set<string>;verified:Set<string>;invalid:Set<string>;
}>{
  const rows=await prisma.auditLog.findMany({
    where:{entity:'FinancialEvent',action:{in:[...ACTIONS]}},
    orderBy:[{createdAt:'asc'},{id:'asc'}],
    select:{id:true,entityId:true,action:true,metadata:true,createdAt:true},
  });
  const groups=new Map<string,FinancialAudit[]>();
  for(const row of rows){
    const existing=groups.get(row.entityId)||[];
    existing.push(row);
    groups.set(row.entityId,existing);
  }
  const eventsWithUpdates=new Set<string>(),verified=new Set<string>(),invalid=new Set<string>();
  for(const [eventId,group] of groups){
    if(!group.some(row=>row.action==='BENEFIT_EVENT_UPDATED'))continue;
    eventsWithUpdates.add(eventId);
    const all=await prisma.auditLog.findMany({
      where:{entity:'FinancialEvent',entityId:eventId},
      orderBy:[{createdAt:'asc'},{id:'asc'}],
      select:{id:true,action:true,metadata:true,entity:true},
    });
    const event=await prisma.financialEvent.findUnique({
      where:{id:eventId},include:{account:true,paymentMethod:true,ledgerEntries:true},
    });
    let safe=Boolean(event && !event.archivedAt && all.length===group.length &&
      all[0]?.action==='BENEFIT_EVENT_CREATED' &&
      all.slice(1).every(row=>row.action==='BENEFIT_EVENT_UPDATED'));
    let previousAfter:string|null=null;
    const seenOps=new Set<string>();
    for(let index=0; index<all.length && safe;index++){
      const row=all[index];
      let meta:AuditPayload;
      try{meta=JSON.parse(row.metadata||'{}') as AuditPayload;}
      catch{safe=false;break;}
      const after=asRecord(meta.after),before=meta.before;
      const op=meta.context?.operationId;
      const afterSnapshot=snapshot(after);
      if(!afterSnapshot || typeof op!=='string'||!op.trim()||seenOps.has(op)||
        meta.context?.contract!=='benefit' ||
        meta.context?.workspaceId!==event?.workspaceId ||
        after?.id!==eventId ||
        meta.context?.benefitDirection!==(after?.type==='income'?'credit':'debit')){
        safe=false;break;
      }
      seenOps.add(op);
      if(index===0){
        if(before!==null && before!==undefined){safe=false;break;}
      }else if(!previousAfter || snapshot(before)!==previousAfter){
        safe=false;break;
      }
      previousAfter=afterSnapshot;
    }
    if(!safe || !event || !previousAfter || previousAfter!==snapshot(event)){
      group.forEach(x=>invalid.add(x.id));continue;
    }
    group.forEach(x=>verified.add(x.id));
  }
  return {eventsWithUpdates,verified,invalid};
}
