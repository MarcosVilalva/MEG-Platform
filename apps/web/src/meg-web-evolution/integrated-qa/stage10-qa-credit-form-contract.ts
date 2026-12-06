import type {ExpenseDraft,ExpenseCatalogs} from '../stage10/ExpenseForm';
import type {CreditCreateInput,CreditCreateResult} from './stage10-qa-credit-durable-create';

export type CreditConfirmationCode='POSSIBLE_DUPLICATE'|'CARD_LIMIT_CONFIRMATION_REQUIRED';
export function toQaCreditPurchase(draft:ExpenseDraft,catalogs:ExpenseCatalogs,workspaceId:string):CreditCreateInput{
 if(!workspaceId||draft.modality!=='credit'||draft.requestedStatus!=='planned'||
    draft.accountId||draft.paymentMethodId||draft.firstInstallmentDate)throw new Error('CREDIT_FORM_SCOPE_INVALID');
 const category=catalogs.categories.find(c=>c.active&&c.id===draft.categoryId);
 const card=catalogs.creditCards?.find(c=>c.active&&c.id===draft.creditCardId);
 if(!category||!card)throw new Error('CREDIT_FORM_CATALOG_INVALID');
 const date=new Date(draft.date+'T12:00:00Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)||!Number.isFinite(date.getTime())||
    date.toISOString().slice(0,10)!==draft.date)throw new Error('CREDIT_FORM_DATE_INVALID');
 if(!/^(0|[1-9]\d*)\.\d{2}$/.test(draft.amountInput)||
    !Number.isSafeInteger(Number(draft.amountInput.replace('.','')))||Number(draft.amountInput)<=0)
  throw new Error('CREDIT_FORM_AMOUNT_INVALID');
 if(!/^[1-9]\d*$/.test(draft.installmentsInput)||Number(draft.installmentsInput)>48)
  throw new Error('CREDIT_FORM_INSTALLMENTS_INVALID');
 const description=draft.description.trim(),notes=draft.notes.trim();
 if(description.length<2||description.length>160||notes.length>1000)throw new Error('CREDIT_FORM_TEXT_INVALID');
 return {workspaceId,cardId:card.id,categoryId:category.id,description,notes,purchaseDate:draft.date,
  amountDecimal:draft.amountInput,installments:Number(draft.installmentsInput)};
}
export function creditConfirmationCode(result:CreditCreateResult):CreditConfirmationCode|null{
 return result.phase==='rejected'&&(result.code==='POSSIBLE_DUPLICATE'||result.code==='CARD_LIMIT_CONFIRMATION_REQUIRED')?result.code:null;
}
/** The controller can prompt once per explicit rejection, never after an ambiguous result.
 * The immutable input stays in memory; there is no automatic replay or persisted override. */
export async function submitCreditWithConfirmation(
 input:CreditCreateInput,submit:(payload:CreditCreateInput)=>Promise<CreditCreateResult>,
 confirm:(code:CreditConfirmationCode,payload:Readonly<CreditCreateInput>)=>boolean,
 stillCurrent:()=>boolean,
):Promise<CreditCreateResult>{
 let payload={...input};
 // Do not accept pre-authorized exceptions from form conversion or callers.
 delete payload.allowDuplicate;delete payload.allowOverLimit;
 for(let attempt=0;attempt<3;attempt++){
  if(!stillCurrent())return {phase:'blocked',reason:'CREDIT_FORM_CONTEXT_CHANGED'};
  const result=await submit({...payload});
  const code=creditConfirmationCode(result);
  if(!code)return result;
  if((code==='POSSIBLE_DUPLICATE'&&payload.allowDuplicate)||(code==='CARD_LIMIT_CONFIRMATION_REQUIRED'&&payload.allowOverLimit))return result;
  if(!stillCurrent()||!confirm(code,Object.freeze({...payload}))||!stillCurrent())return result;
  payload={...payload,...(code==='POSSIBLE_DUPLICATE'?{allowDuplicate:true}:{allowOverLimit:true})};
 }
 return {phase:'blocked',reason:'CREDIT_CONFIRMATION_SEQUENCE_EXHAUSTED'};
}
