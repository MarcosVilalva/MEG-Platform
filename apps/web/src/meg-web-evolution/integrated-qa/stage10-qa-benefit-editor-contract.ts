import type {ExpenseCatalogs,ExpenseDraft} from '../stage10/ExpenseForm';
import type {FinancialEvent} from '../../app/finance-client';
import {validBenefitBinding,type BenefitBinding} from './stage10-qa-benefit-form-contract';
import {normalizeBenefitEdit,type BenefitEditSnapshot,type BenefitEditTarget,type BenefitEditFields} from './stage10-qa-benefit-edit-contract';
/** This is an eligibility hint only; the authenticated snapshot remains authoritative. */
export function eligibleBenefitEdit(event:FinancialEvent|undefined,binding:BenefitBinding|null,catalogs:ExpenseCatalogs|null):boolean{
 return Boolean(event&&binding&&catalogs&&validBenefitBinding(binding,catalogs)&&event.type==='expense'&&event.status==='paid'&&
  event.legacyTransactionId===null&&event.sourcePayload?.kind!=='meg-stage10-qa-benefit-reversal-v1'&&
  Number.isFinite(Number(event.amount))&&Number(event.amount)>0&&Number(event.signedAmount)===-Number(event.amount)&&event.accountId===binding.accountId&&event.paymentMethodId===binding.paymentMethodId&&
  event.categoryId&&catalogs.categories.some(c=>c.active&&c.id===event.categoryId));
}
export function benefitEditorDraft(s:BenefitEditSnapshot):ExpenseDraft{
 return {description:s.description,categoryId:s.categoryId,accountId:s.accountId,paymentMethodId:s.paymentMethodId,
  modality:'benefit',date:s.date,amountInput:s.amountDecimal,requestedStatus:'paid',creditCardId:'',notes:s.notes,installmentsInput:'1',firstInstallmentDate:''};
}
export function benefitEditorRequest(s:BenefitEditSnapshot,d:ExpenseDraft,catalogs:ExpenseCatalogs,binding:BenefitBinding):{target:BenefitEditTarget;changes:BenefitEditFields}{
 if(!validBenefitBinding(binding,catalogs)||binding.workspaceId!==s.workspaceId||binding.accountId!==s.accountId||binding.paymentMethodId!==s.paymentMethodId||
  d.modality!=='benefit'||d.requestedStatus!=='paid'||d.accountId!==s.accountId||d.paymentMethodId!==s.paymentMethodId||
  d.creditCardId||d.installmentsInput!=='1'||d.firstInstallmentDate||!catalogs.categories.some(c=>c.active&&c.id===d.categoryId))throw Error('BENEFIT_EDITOR_SCOPE_INVALID');
 const target={workspaceId:s.workspaceId,eventId:s.eventId,expectedUpdatedAt:s.expectedUpdatedAt,accountId:s.accountId,paymentMethodId:s.paymentMethodId};
 const {workspaceId,expectedUpdatedAt,accountId,paymentMethodId,...changes}=normalizeBenefitEdit(target,{description:d.description,date:d.date,amountDecimal:d.amountInput,categoryId:d.categoryId,notes:d.notes});
 if(changes.description===s.description&&changes.date===s.date&&changes.amountDecimal===s.amountDecimal&&changes.categoryId===s.categoryId&&changes.notes===s.notes)throw Error('BENEFIT_EDITOR_NO_CHANGES');
 return {target,changes};
}
