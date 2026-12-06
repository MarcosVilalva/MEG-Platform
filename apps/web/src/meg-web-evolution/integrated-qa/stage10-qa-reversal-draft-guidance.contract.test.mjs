import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {reversalDraftGuidance} from './stage10-qa-reversal-draft-guidance.ts';
const draft={date:'2026-12-03',amountInput:'10,01',reason:'Devolução'};
test('guidance for required explicit inputs without defaults or monetary calculation',()=>{
 assert.match(reversalDraftGuidance({...draft,date:''},null),/data efetiva/);
 assert.match(reversalDraftGuidance({...draft,statementMonth:''},null),/mês da fatura/);
 assert.match(reversalDraftGuidance({...draft,amountInput:''},null),/valor/);
 assert.match(reversalDraftGuidance({...draft,reason:'  '},null),/motivo/);
 for(const code of ['CREDIT_REVERSAL_DATE_INVALID','BENEFIT_REVERSAL_DATE_INVALID'])assert.match(reversalDraftGuidance(draft,new Error(code)),/não pode ser anterior/);
 assert.match(reversalDraftGuidance({...draft,amountInput:'1,001'},new Error('CREDIT_REVERSAL_INPUT_INVALID')),/duas casas decimais/);
});
test('both dialogs expose guidance only on invalid editable input; dispatch gate remains unchanged',()=>{
 for(const file of ['CreditReversalQa.tsx','BenefitReversalQa.tsx']){
  const ui=readFileSync(new URL(file,import.meta.url),'utf8');
  assert.ok(ui.includes('request=reversalFormRequest(snapshot,draft)'));
  assert.ok(ui.includes('validationMessage=reversalDraftGuidance(draft,error)'));
  assert.ok(ui.includes('{validationMessage&&<p role="status">{validationMessage}</p>}'));
  assert.ok(ui.includes('if(!request||disabled||busyRef.current||readSession()?.user?.id!==userId)return;'));
  assert.ok(ui.includes('disabled={!request||disabled}'));
  assert.ok(ui.includes('await onSave(request.target,request.fields)'));
 }
});
