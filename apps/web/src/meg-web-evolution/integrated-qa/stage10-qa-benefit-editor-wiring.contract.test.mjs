import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const grid=read('../launches/LaunchesStage09.tsx'),operational=read('../launches/OperationalLaunches.tsx'),prism=read('PrismOperationalLaunches.tsx'),form=read('../stage10/ExpenseForm.tsx');
test('grade uses a dedicated explicitly eligible action and no benefit duplication',()=>{
 assert.match(grid,/row\.accountKind==='benefit'&&Boolean\(onQaBenefitEdit\)&&qaBenefitEditIds\?\.has\(row.id\)===true/);
 assert.match(grid,/row\.accountKind==='benefit'\?onQaBenefitEdit\?\.\(toQaTarget\(row\)\):onQaEdit/);
 assert.match(grid,/canDuplicate=\{!row\.cardInstallment&&row\.type==='expense'&&row\.accountKind==='monetary'/);
 assert.match(operational,/onQaBenefitEdit=\{prismReadOnlyCallbacks\?\.onBenefitEdit\}/);
});
test('authorized snapshot is loaded before form and edit dispatch uses dedicated adapter',()=>{
 assert.match(prism,/stage10BenefitEditQaEnabled\(\)/);
 assert.match(prism,/await loadStage10QaBenefitEditSnapshot/);
 assert.match(prism,/controller\.signal\.aborted/);
 assert.match(prism,/mode="edit" qaBenefitRestricted/);
 assert.match(prism,/submitStage10QaBenefitEdit\(userId,target,changes\)/);
 assert.match(prism,/saveEnabled=\{benefitEditEnabled&&!qaSaving&&!pendingQaEditForUser\(userId\)&&!pendingQaCreateForUser\(userId\)\}/);
});
test('benefit recovery precedes fallback, no PATCH from receipt action',()=>{
 assert.match(prism,/const recovery=creditReversalReservation\s*\?recoverStage10QaCreditReversal/);
 assert.match(prism,/:reversalReservation\s*\?recoverStage10QaBenefitReversal/);
 assert.match(prism,/:benefitReservation\s*\?recoverStage10QaBenefitEdit/);
 assert.match(prism,/onClick=\{\(\)=>void retryBenefitEditReadback\(\)\}/);
 assert.match(prism,/recoverStage10QaBenefitEdit\(userId,benefitEditWorkspace\)/);
});
test('benefit modality protected while date stays editable',()=>{
 assert.match(form,/const modalityLocked=scopeLocked\|\|benefitScopeLocked/);
 assert.match(form,/if\(modalityLocked\)return/);
 assert.match(form,/disabled=\{modalityLocked\} onClick=\{\(\)=>chooseModality\('cash'\)\}/);
 assert.match(form,/disabled=\{scopeLocked\} aria-invalid=\{dateError\}/);
 assert.match(form,/if\(modalityLocked\)\{patch\('description'/);
});

test('cross-tab reservations update controls and protect other domains',()=>{
 assert.match(prism,/window\.addEventListener\('storage',onStorage\)/);
 assert.match(prism,/e\.key===qaEditReservationKey\(userId\)/);
 assert.match(prism,/saveEnabled=\{qaWriteReady&&!qaSaving&&!benefitMutationPending&&!pendingQaEditForUser\(userId\)\}/);
 assert.match(prism,/enabled=\{creditEditEnabled&&creditPreviewWorkspace===cardEditor\.workspaceId&&!benefitMutationPending\}/);
});
