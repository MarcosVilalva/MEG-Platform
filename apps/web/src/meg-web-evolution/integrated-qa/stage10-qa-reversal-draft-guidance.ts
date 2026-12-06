/** Presentation only. The existing form parser controls dispatch; the API authorizes the value.
 * No amount, balance, or statement calculation; never infer a date/month. */
export function reversalDraftGuidance(draft:{date:string;statementMonth?:string;amountInput:string;reason:string},error:unknown):string{
 if(!draft.date)return 'Informe a data efetiva da devolução.';
 if(draft.statementMonth!==undefined&&!draft.statementMonth)return 'Informe o mês da fatura que recebeu o crédito.';
 if(!draft.amountInput.trim())return 'Informe o valor da devolução.';
 if(!draft.reason.trim())return 'Informe o motivo da devolução.';
 const code=error instanceof Error?error.message:'';
 if(code==='CREDIT_REVERSAL_DATE_INVALID'||code==='BENEFIT_REVERSAL_DATE_INVALID')return 'A data da devolução não pode ser anterior à data original.';
 return 'Confira a data, o valor positivo com até duas casas decimais e o motivo (mínimo de dois caracteres).';
}
