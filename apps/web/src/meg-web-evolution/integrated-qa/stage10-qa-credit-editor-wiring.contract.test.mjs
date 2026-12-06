import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const grid=read('../launches/LaunchesStage09.tsx'),operational=read('../launches/OperationalLaunches.tsx');
const prism=read('PrismOperationalLaunches.tsx'),editor=read('CreditEditQa.tsx'),client=read('stage10-qa-credit-edit-client.ts');
test('card action uses explicit purchase and installment IDs, never monetary target or batch',()=>{
 assert.match(grid,/row\.cardInstallment\?Boolean\(onQaCardEdit\)/);
 assert.match(grid,/onQaCardEdit\?\.\(\{purchaseId:row\.cardInstallment\.purchaseId,installmentId:row\.cardInstallment\.installmentId\}\)/);
 assert.match(grid,/canDuplicate=\{!row\.cardInstallment/);
 assert.match(grid,/chosen\.has\(row\.id\)&&!row\.cardInstallment/);
});
test('only gated QA action reaches the dedicated editor and bound adapter',()=>{
 assert.match(operational,/onQaCardEdit=\{cardEditEnabled\?prismReadOnlyCallbacks\?\.onCardEdit:undefined\}/);
 assert.match(prism,/const creditEditEnabled=qaWriteReady&&creditEditReady&&Boolean\(creditPreviewWorkspace\)&&stage10CreditEditQaEnabled\(\)/);
 assert.match(prism,/target\.purchaseId!==c\.selection\.purchaseId/);
 assert.match(prism,/submitStage10QaCardEdit\(userId,target,changes\)/);
 assert.match(client,/VITE_STAGE10_QA_CREDIT_EDIT==='true'/);
 assert.match(client,/expectedUserId:userId,retryUnauthorized:false/);
});
test('editor has no implicit scope and forbids action with unresolved or protected data',()=>{
 assert.match(editor,/useState<CardEditScope\|null>\(null\)/);
 assert.match(editor,/disabled=busy\|\|locked\|\|!enabled/);
 assert.match(editor,/disabled=\{disabled\|\|!p\.editable\}/);
 assert.match(editor,/disabled=\{disabled\|\|!e\.editable\}/);
 assert.match(editor,/disabled=\{!request\|\|disabled\}/);
 assert.match(editor,/submitCardEditWithConfirmation\(currentRequest,onSave/);
});
