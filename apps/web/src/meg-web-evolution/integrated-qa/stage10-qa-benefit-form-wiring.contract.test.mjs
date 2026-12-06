import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const form=readFileSync(new URL('../stage10/ExpenseForm.tsx',import.meta.url),'utf8');
const prism=readFileSync(new URL('./PrismOperationalLaunches.tsx',import.meta.url),'utf8');
test('benefit gate, locked fields, and no ordinary account autofill',()=>{
 assert.match(form,/benefitAvailable=!isIncome&&\(!isEdit\|\|benefitScopeLocked\)&&validBenefitBinding/);
 assert.match(form,/disabled=\{historicalRestricted\|\|isBenefit\} onChange=\{e=>patch\('paymentMethodId'/);
 assert.match(form,/disabled=\{scopeLocked\|\|isBenefit\} onChange=\{e=>patch\('accountId'/);
 assert.match(form,/if\(scopeLocked\|\|isBenefit\|\|!showSettlementAccount\)return/);
 assert.match(form,/if\(isCredit\|\|isBenefit\)return/);
 assert.match(form,/isBenefit\?<div[^>]+><strong>Status:<\/strong> Pago/);
});
test('explicit benefit routing never falls through to monetary submit or recovery',()=>{
 assert.match(prism,/benefitBinding=\{qaWriteReady&&stage10BenefitFormQaEnabled\(\)\?benefitBinding:null\}/);
 assert.match(prism,/onRequestSave=\{draft=>draft.modality==='benefit'\?void createQaBenefit\(draft\):draft.modality==='credit'/);
 assert.match(prism,/const recovery=benefitReservation\s*\? recoverStage10QaBenefitWithoutPayload/);
 assert.match(prism,/const benefitMutationPending=pendingQaBenefitForUser\(userId\)\|\|pendingQaBenefitEditForUser\(userId\)\|\|pendingQaBenefitReversalForUser\(userId\);/);
 assert.match(prism,/saveEnabled=\{qaWriteReady&&!qaSaving&&!benefitMutationPending&&!pendingQaEditForUser\(userId\)\}/);
 assert.match(prism,/saveEnabled=\{benefitEditEnabled&&!qaSaving&&!pendingQaEditForUser\(userId\)&&!pendingQaCreateForUser\(userId\)\}/);
 assert.match(prism,/Consultar recibo/);
});
