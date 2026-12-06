import {validDay} from '../launches/period-scope';
import type {ExpenseCatalogs} from '../stage10/ExpenseForm';
import type {QaCardEditChanges,QaCardEditTarget,QaCardEditResult} from './stage10-qa-credit-durable-edit';
export type CardEditEntry={id:string;number:number;amountDecimal:string;partialPaidDecimal:string;statementMonth:string;dueDate:string;
 status:'open'|'paid';paidAt:string|null;createdAt:string;editable:boolean};
export type CardEditSnapshot={protocol:'card-edit-snapshot-v1';workspaceId:string;snapshot:string;
 purchase:{id:string;cardId:string;cardName:string;cardActive:boolean;categoryId:string|null;categoryActive:boolean;categoryType:string|null;
 description:string;notes:string;purchaseDate:string;totalDecimal:string;installments:number;updatedAt:string;
 closingDay:number;dueDay:number;editable:boolean;entries:CardEditEntry[]}};
export type CardEditSelection={purchaseId:string;installmentId:string};
export type CardEditScope='purchase'|'installment';
export type CardEditDraft={description:string;notes:string;categoryId:string;cardId:string;purchaseDate:string;amountInput:string;statementMonth:string};
const nonempty=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const decimal=(v:unknown):v is string=>typeof v==='string'&&/^-?(0|[1-9]\d*)\.\d{2}$/.test(v)&&Number.isSafeInteger(Number(v.replace('.','')));
const positiveDecimal=(v:unknown)=>decimal(v)&&!v.startsWith('-')&&v!=='0.00';
const day=(v:unknown):v is string=>typeof v==='string'&&validDay(v);
const timestamp=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const month=(v:unknown)=>typeof v==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const int=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max;
export function validateCardEditSnapshot(raw:unknown,workspaceId:string,selection:CardEditSelection):CardEditSnapshot{
 const r=object(raw),p=object(r.purchase);
 if(r.protocol!=='card-edit-snapshot-v1'||r.workspaceId!==workspaceId||typeof r.snapshot!=='string'||!/^([a-f0-9]{64})$/.test(r.snapshot)||
  p.id!==selection.purchaseId||!nonempty(p.cardId)||!nonempty(p.cardName)||typeof p.cardActive!=='boolean'||
  !(p.categoryId===null||nonempty(p.categoryId))||typeof p.categoryActive!=='boolean'||!(p.categoryType===null||typeof p.categoryType==='string')||
  typeof p.description!=='string'||typeof p.notes!=='string'||!day(p.purchaseDate)||!decimal(p.totalDecimal)||
  !int(p.installments,1,48)||!timestamp(p.updatedAt)||!int(p.closingDay,1,31)||!int(p.dueDay,1,31)||
  typeof p.editable!=='boolean'||!Array.isArray(p.entries)||p.entries.length!==p.installments)
  throw new Error('CARD_EDIT_SNAPSHOT_INVALID');
 const containsCredit=!positiveDecimal(p.totalDecimal)||p.entries.some(e=>!positiveDecimal(object(e).amountDecimal));
 const ids=new Set<string>();
 for(const [i,item] of p.entries.entries()){
  const e=object(item);
  if(!nonempty(e.id)||ids.has(e.id)||e.number!==i+1||!decimal(e.amountDecimal)||!decimal(e.partialPaidDecimal)||
   !month(e.statementMonth)||!day(e.dueDate)||!['open','paid'].includes(String(e.status))||
   !(e.paidAt===null||timestamp(e.paidAt))||!timestamp(e.createdAt)||typeof e.editable!=='boolean'||
   (e.editable&&(containsCredit||!p.cardActive||e.status!=='open'||e.partialPaidDecimal!=='0.00')))
   throw new Error('CARD_EDIT_SNAPSHOT_INVALID_ENTRY');
  ids.add(e.id);
 }
 if(!ids.has(selection.installmentId)||(p.editable&&(containsCredit||!p.cardActive||p.entries.some(e=>!object(e).editable))))
  throw new Error('CARD_EDIT_SNAPSHOT_TARGET_MISMATCH');
 return r as unknown as CardEditSnapshot;
}
export function cardEditDraft(snapshot:CardEditSnapshot,selection:CardEditSelection):CardEditDraft{
 const p=snapshot.purchase,e=p.entries.find(e=>e.id===selection.installmentId);
 if(p.id!==selection.purchaseId||!e)throw new Error('CARD_EDIT_SNAPSHOT_TARGET_MISMATCH');
 return {description:p.description,notes:p.notes,categoryId:p.categoryId??'',cardId:p.cardId,purchaseDate:p.purchaseDate,
  amountInput:e.amountDecimal.replace('.',','),statementMonth:e.statementMonth};
}
export function buildCardEditRequest(snapshot:CardEditSnapshot,selection:CardEditSelection,scope:CardEditScope,draft:CardEditDraft,catalogs:ExpenseCatalogs):
 {target:QaCardEditTarget;changes:QaCardEditChanges}|null{
 const p=snapshot.purchase,e=p.entries.find(e=>e.id===selection.installmentId);
 if(p.id!==selection.purchaseId||!e||!positiveDecimal(p.totalDecimal)||p.entries.some(x=>!positiveDecimal(x.amountDecimal))||!p.cardActive||!(scope==='purchase'?p.editable:scope==='installment'&&e.editable))
  throw new Error('CARD_EDIT_SCOPE_LOCKED');
 const original=cardEditDraft(snapshot,selection);
 const target:QaCardEditTarget={workspaceId:snapshot.workspaceId,purchaseId:p.id,targetId:scope==='purchase'?p.id:e.id,kind:scope,expectedSnapshot:snapshot.snapshot};
 const changes:QaCardEditChanges={};
 if(scope==='purchase'){
  if(draft.amountInput!==original.amountInput||draft.statementMonth!==original.statementMonth)throw new Error('CARD_EDIT_WRONG_SCOPE');
  const description=draft.description.trim(),notes=draft.notes.trim();
  if(description.length<2||description.length>160||notes.length>1000||!day(draft.purchaseDate))throw new Error('CARD_EDIT_INVALID_FIELDS');
  if(!catalogs.creditCards?.some(c=>c.active&&c.id===draft.cardId)||!catalogs.categories.some(c=>c.active&&c.id===draft.categoryId))
   throw new Error('CARD_EDIT_CATALOG_INVALID');
  if(description!==original.description.trim())changes.description=description;
  if(notes!==original.notes.trim())changes.notes=notes;
  if(draft.cardId!==original.cardId)changes.cardId=draft.cardId;
  if(draft.categoryId!==original.categoryId)changes.categoryId=draft.categoryId;
  if(draft.purchaseDate!==original.purchaseDate)changes.purchaseDate=draft.purchaseDate;
 }else{
  for(const k of ['description','notes','cardId','categoryId','purchaseDate'] as const){
   if(draft[k]!==original[k])throw new Error('CARD_EDIT_WRONG_SCOPE');
  }
  const value=draft.amountInput.trim().replace(',','.');
  if(!decimal(value)||value.startsWith('-')||value==='0.00'||!month(draft.statementMonth))throw new Error('CARD_EDIT_INVALID_FIELDS');
  if(value!==e.amountDecimal)changes.amountDecimal=value;
  if(draft.statementMonth!==e.statementMonth)changes.statementMonth=draft.statementMonth;
 }
 return Object.keys(changes).length?{target,changes}:null;
}
/** Only a confirmed precommit limit rejection permits an explicit new operation. */
export async function submitCardEditWithConfirmation(
 request:{target:QaCardEditTarget;changes:QaCardEditChanges},
 submit:(target:QaCardEditTarget,changes:QaCardEditChanges)=>Promise<QaCardEditResult>,
 confirm:()=>boolean,stillCurrent:()=>boolean,
):Promise<QaCardEditResult>{
 const target={...request.target},changes={...request.changes};
 delete changes.allowOverLimit;
 if(!stillCurrent())return {phase:'blocked',reason:'CARD_EDIT_CONTEXT_CHANGED'};
 const result=await submit(target,changes);
 if(result.phase!=='rejected'||result.code!=='CARD_LIMIT_CONFIRMATION_REQUIRED')return result;
 if(!stillCurrent()||!confirm()||!stillCurrent())return result;
 return submit(target,{...changes,allowOverLimit:true});
}
