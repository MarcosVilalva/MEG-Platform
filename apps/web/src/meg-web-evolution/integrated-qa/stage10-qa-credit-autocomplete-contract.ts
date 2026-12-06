import type {ExpenseCatalogs,ExpenseDraft} from '../stage10/ExpenseForm';
import type {AutocompleteSuggestion} from '../stage10/autocomplete-history';
export type CreditSuggestion=AutocompleteSuggestion&{source:'card-purchase';creditCardId:string;creditCardName:string};
const nonempty=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
function record(v:unknown):Record<string,unknown>|null{return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;}
const fold=(v:string)=>v.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR').trim();
export function validateCreditSuggestions(raw:unknown,workspaceId:string,query:string):CreditSuggestion[]{
 const r=record(raw);
 if(!r||r.kind!=='complete'||r.protocol!=='card-purchase-autocomplete-v1'||r.consistency!=='repeatable-read'||
    r.workspaceId!==workspaceId||r.query!==query||!Array.isArray(r.items)||r.total!==r.items.length||r.items.length>5)
  throw new Error('CREDIT_AUTOCOMPLETE_INCOMPLETE');
 const ids=new Set<string>(),signatures=new Set<string>();
 return r.items.map(item=>{
  const p=record(item);
  if(!p||Object.keys(p).length!==6||!nonempty(p.purchaseId)||!nonempty(p.description)||!nonempty(p.categoryId)||
     !nonempty(p.categoryName)||!nonempty(p.cardId)||!nonempty(p.cardName)||ids.has(p.purchaseId)||
     !fold(p.description).includes(fold(query)))throw new Error('CREDIT_AUTOCOMPLETE_INVALID_ROW');
  const sig=JSON.stringify([fold(p.description),p.categoryId,p.cardId]);
  if(signatures.has(sig))throw new Error('CREDIT_AUTOCOMPLETE_DUPLICATE');
  ids.add(p.purchaseId);signatures.add(sig);
  return {source:'card-purchase',sourceEventId:'purchase:'+p.purchaseId,description:p.description,categoryId:p.categoryId,
   categoryName:p.categoryName,creditCardId:p.cardId,creditCardName:p.cardName,
   accountId:null,accountName:null,paymentMethodId:null,paymentMethodName:null};
 });
}
/** Keep the old event suggestions; interleave the two domains instead of silently hiding one. */
export function mergeExpenseSuggestions(events:AutocompleteSuggestion[],credits:CreditSuggestion[],preferCredit:boolean){
 const first=preferCredit?credits:events,second=preferCredit?events:credits;
 const result:AutocompleteSuggestion[]=[];
 for(let i=0;i<Math.max(first.length,second.length)&&result.length<5;i++){
  if(first[i])result.push(first[i]);
  if(second[i]&&result.length<5)result.push(second[i]);
 }
 return result;
}
export function creditSuggestionPatch(s:AutocompleteSuggestion,catalogs:ExpenseCatalogs):Partial<ExpenseDraft>|null{
 if(s.source!=='card-purchase')return null;
 const card=catalogs.creditCards?.find(c=>c.active&&c.id===s.creditCardId);
 const category=catalogs.categories.find(c=>c.active&&c.id===s.categoryId);
 if(!card||!category)return null;
 return {description:s.description,categoryId:category.id,modality:'credit',requestedStatus:'planned',
  creditCardId:card.id,accountId:'',paymentMethodId:'',installmentsInput:'1',firstInstallmentDate:''};
}
