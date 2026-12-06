import type {ExpenseCatalogs,ExpenseDraft} from '../stage10/ExpenseForm';
import type {AutocompleteSuggestion} from '../stage10/autocomplete-history';
import type {BenefitCreateInput} from './stage10-qa-benefit-readback-contract';
import type {BenefitCreateResult} from './stage10-qa-benefit-durable-create';
export type BenefitBinding={workspaceId:string;accountId:string;paymentMethodId:string};
export const isVerocard=(name:unknown)=>typeof name==='string'&&name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase()==='VEROCARD';
export function validBenefitBinding(binding:BenefitBinding|null|undefined,catalogs:ExpenseCatalogs):binding is BenefitBinding{
 return Boolean(binding&&binding.workspaceId&&binding.accountId&&binding.paymentMethodId&&
  catalogs.accounts.some(a=>a.id===binding.accountId&&a.active&&a.kind==='benefit')&&
  catalogs.paymentMethods.some(m=>m.id===binding.paymentMethodId&&m.active&&m.kind==='benefit'&&isVerocard(m.name)));
}
export function benefitDraftPatch(binding:BenefitBinding):Partial<ExpenseDraft>{
 return {modality:'benefit',requestedStatus:'paid',accountId:binding.accountId,paymentMethodId:binding.paymentMethodId,
  creditCardId:'',installmentsInput:'1',firstInstallmentDate:''};
}
export function isBenefitSuggestion(s:AutocompleteSuggestion,catalogs:ExpenseCatalogs){
 return s.source==='benefit-event'||isVerocard(s.paymentMethodName)||
  catalogs.accounts.some(a=>a.id===s.accountId&&a.kind==='benefit')||
  catalogs.paymentMethods.some(m=>m.id===s.paymentMethodId&&isVerocard(m.name));
}
export function benefitSuggestionPatch(s:AutocompleteSuggestion,binding:BenefitBinding|null|undefined,catalogs:ExpenseCatalogs):Partial<ExpenseDraft>|null{
 if(!isBenefitSuggestion(s,catalogs)||s.benefitDirection!=='expense'||!validBenefitBinding(binding,catalogs)||s.accountId!==binding.accountId||
  s.paymentMethodId!==binding.paymentMethodId||!catalogs.categories.some(c=>c.active&&c.id===s.categoryId))return null;
 return {...benefitDraftPatch(binding),description:s.description,categoryId:s.categoryId!};
}
export function toQaBenefitConsumption(draft:ExpenseDraft,catalogs:ExpenseCatalogs,binding:BenefitBinding):BenefitCreateInput{
 if(!validBenefitBinding(binding,catalogs)||draft.modality!=='benefit'||draft.requestedStatus!=='paid'||
  draft.accountId!==binding.accountId||draft.paymentMethodId!==binding.paymentMethodId||
  draft.creditCardId||draft.installmentsInput!=='1'||draft.firstInstallmentDate)throw new Error('BENEFIT_FORM_SCOPE_INVALID');
 if(!catalogs.categories.some(c=>c.active&&c.id===draft.categoryId))throw new Error('BENEFIT_FORM_CATEGORY_INVALID');
 const date=new Date(draft.date+'T12:00:00Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==draft.date)
  throw new Error('BENEFIT_FORM_DATE_INVALID');
 const amount=Number(draft.amountInput),cents=Number(draft.amountInput.replace('.',''));
 if(!/^(0|[1-9]\d*)\.\d{2}$/.test(draft.amountInput)||!Number.isSafeInteger(cents)||cents<=0||Math.round(amount*100)!==cents)
  throw new Error('BENEFIT_FORM_AMOUNT_INVALID');
 const description=draft.description.trim(),notes=draft.notes.trim();
 if(description.length<2||description.length>160||notes.length>1000)throw new Error('BENEFIT_FORM_TEXT_INVALID');
 return {workspaceId:binding.workspaceId,type:'expense',description,notes,date:draft.date,amountDecimal:draft.amountInput,
  accountId:binding.accountId,paymentMethodId:binding.paymentMethodId,categoryId:draft.categoryId};
}
/** Only an explicit, pre-commit duplicate rejection may trigger one confirmed new identity. */
export async function submitBenefitWithConfirmation(input:BenefitCreateInput,submit:(payload:BenefitCreateInput)=>Promise<BenefitCreateResult>,
 confirm:(payload:Readonly<BenefitCreateInput>)=>boolean,stillCurrent:()=>boolean):Promise<BenefitCreateResult>{
 const payload={...input};delete payload.allowDuplicate;
 if(!stillCurrent())return {phase:'blocked',reason:'BENEFIT_FORM_CONTEXT_CHANGED'};
 const result=await submit(payload);
 if(result.phase!=='rejected'||result.code!=='POSSIBLE_DUPLICATE')return result;
 if(!stillCurrent()||!confirm(Object.freeze({...payload}))||!stillCurrent())return result;
 return submit({...payload,allowDuplicate:true});
}
