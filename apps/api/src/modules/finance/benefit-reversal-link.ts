import type {Prisma} from '@meg/database';
export const BENEFIT_REVERSAL_KIND='meg-stage10-qa-benefit-reversal-v1';
export function benefitReversalLink(value:unknown){
 const r=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
 return r.kind===BENEFIT_REVERSAL_KIND&&typeof r.sourceEventId==='string'?r.sourceEventId:null;
}
export function linkedBenefitReversals(workspaceId:string,sourceEventId:string):Prisma.FinancialEventWhereInput{
 return {workspaceId,AND:[{sourcePayload:{path:['kind'],equals:BENEFIT_REVERSAL_KIND}},{sourcePayload:{path:['sourceEventId'],equals:sourceEventId}}]};
}

/** Exact decimal cents, with no rounding or floating-point summation. */
function positiveCents(value:string):bigint|null{
 const m=/^(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(value);
 if(!m)return null;
 const n=BigInt(m[1])*100n+BigInt((m[2]??'').padEnd(2,'0'));
 return n>0n?n:null;
}
function decimal(cents:bigint){
 return (cents/100n).toString()+'.'+(cents%100n).toString().padStart(2,'0');
}
function balanceCents(original:string,previous:string[]){
 const initial=positiveCents(original);
 if(initial===null)return null;
 let total=0n;
 for(const value of previous){const n=positiveCents(value);if(n===null)return null;total+=n;}
 return total>initial?null:{initial,total,remaining:initial-total};
}
export function benefitReversalBalance(original:string,previous:string[]){
 const balance=balanceCents(original,previous);
 return balance?{originalDecimal:decimal(balance.initial),reversedDecimal:decimal(balance.total),remainingDecimal:decimal(balance.remaining)}:null;
}
export function benefitReversalBudget(original:string,previous:string[],requested:string){
 const balance=balanceCents(original,previous),amount=positiveCents(requested);
 if(!balance||amount===null)return {status:'invalid' as const};
 if(amount>balance.remaining)return {status:'exceeds' as const};
 return {status:'allowed' as const,previousReversed:decimal(balance.total),remaining:decimal(balance.remaining-amount)};
}
