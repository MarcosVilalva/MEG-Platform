import {validDay} from './period-scope';

export type CardHistoryRow={
 id:string;source:'card-installment';purchaseId:string;installmentId:string;cardId:string;cardName:string;
 cardActive:boolean;categoryId:string|null;categoryName:string|null;description:string;notes:string;
 purchaseDate:string;dueDate:string;statementMonth:string;competence:string;
 installmentNo:number;installmentQty:number;amountDecimal:string;signedAmountDecimal:string;remainingDecimal:string;
 sourceStatus:'open'|'paid';displayStatus:'pending'|'partial'|'paid';monetaryMovement:false;
};
const money=/^-?(0|[1-9]\d*)\.\d{2}$/;
const month=/^\d{4}-(0[1-9]|1[0-2])$/;
const nonempty=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
function object(v:unknown):Record<string,unknown>|null{
 return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
}
function isMoney(v:unknown):v is string{
 return typeof v==='string'&&money.test(v)&&Number.isSafeInteger(Math.round(Number(v)*100));
}
export function validateCardHistory(raw:unknown,workspaceId:string,bounds:{start:string;end:string}|null):CardHistoryRow[]{
 const response=object(raw),period=object(response?.period);
 if(!response||response.kind!=='complete'||response.protocol!=='card-installment-history-v1'||
  response.consistency!=='repeatable-read'||response.workspaceId!==workspaceId||response.basis!=='due-date'||
  response.monetarySummaryScope!=='financial-events-only'||!period||
  period.start!==(bounds?.start??null)||period.end!==(bounds?.end??null)||
  !Array.isArray(response.items)||!Number.isSafeInteger(response.total)||response.total!==response.items.length||
  response.items.length>5000)throw new Error('CARD_HISTORY_INCOMPLETE_OR_BLOCKED');
 const seen=new Set<string>();
 for(const item of response.items){
  const r=object(item);
  if(!r||r.source!=='card-installment'||r.monetaryMovement!==false||!nonempty(r.installmentId)||
   r.id!=='installment:'+r.installmentId||seen.has(r.id as string)||!nonempty(r.purchaseId)||!nonempty(r.cardId)||
   !nonempty(r.cardName)||typeof r.cardActive!=='boolean'||
   !(r.categoryId===null||nonempty(r.categoryId))||!(r.categoryName===null||typeof r.categoryName==='string')||
   typeof r.description!=='string'||typeof r.notes!=='string'||
   typeof r.purchaseDate!=='string'||!validDay(r.purchaseDate)||typeof r.dueDate!=='string'||!validDay(r.dueDate)||
   (bounds&&(r.dueDate<bounds.start||r.dueDate>bounds.end))||
   typeof r.statementMonth!=='string'||!month.test(r.statementMonth)||r.competence!==r.dueDate.slice(0,7)||
   !Number.isSafeInteger(r.installmentNo)||!Number.isSafeInteger(r.installmentQty)||
   Number(r.installmentNo)<1||Number(r.installmentNo)>Number(r.installmentQty)||
   !isMoney(r.amountDecimal)||!isMoney(r.signedAmountDecimal)||!isMoney(r.remainingDecimal)||
   !['open','paid'].includes(String(r.sourceStatus))||!['pending','partial','paid'].includes(String(r.displayStatus)))
   throw new Error('CARD_HISTORY_INVALID_ROW');
  seen.add(r.id as string);
 }
 return response.items as CardHistoryRow[];
}
