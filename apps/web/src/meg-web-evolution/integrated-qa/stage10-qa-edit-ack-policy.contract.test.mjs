import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stage10QaEditNeedsReadback,STAGE10_QA_EDIT_READBACK_NOTICE} from './stage10-qa-edit-ack-policy.ts';

test('erro antes de qualquer escrita nunca trava correção do formulário',()=>{
 for(const error of [new Error('VALIDATION'),{status:409},null])
  assert.equal(stage10QaEditNeedsReadback(error,false),false);
});
test('HTTP409 operação reutilizada ou revisão concorrente bloqueia o botão',()=>{
 for(const code of ['OPERATION_ID_REUSED','CATALOG_STALE_VERSION','WORKSPACE_CONTEXT_CHANGED'])
  assert.equal(stage10QaEditNeedsReadback({status:409,code},true),true);
});
test('resposta perdida, timeout, 500 ou confirmação incoerente bloqueiam novo PATCH',()=>{
 for(const value of [new Error('Failed to fetch'),{status:408},{status:500},{status:503},
   {status:200,code:'STAGE10_QA_EDICAO_SEM_CONFIRMACAO'},null]) {
  assert.equal(stage10QaEditNeedsReadback(value,true),true);
 }
});
test('4xx determinísticos não prendem o usuário após correção do dado',()=>{
 for(const status of [400,401,403,404,422,429])
  assert.equal(stage10QaEditNeedsReadback({status},true),false);
});
test('aviso exige readback humano por identidade sem prometer salvamento',()=>{
 assert.match(STAGE10_QA_EDIT_READBACK_NOTICE,/identificador/);
 assert.match(STAGE10_QA_EDIT_READBACK_NOTICE,/bloqueado/);
 assert.match(STAGE10_QA_EDIT_READBACK_NOTICE,/reenvio automático/);
});

test('Ambos os editores QA desabilitam Salvar quando a operação requer conferência',()=>{
 const ui=readFileSync(new URL('./PrismOperationalLaunches.tsx',import.meta.url),'utf8');
 assert.match(ui,/const \[qaEditBlocked,setQaEditBlocked\]=useState\(false\)/);
 assert.match(ui,/if\(stage10QaEditNeedsReadback\(error,requestIssued\)\)/);
 assert.ok(ui.includes('saveEnabled={!qaSaving&&!qaEditBlocked&&!benefitMutationPending&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)}'));
 assert.ok(ui.includes('saveEnabled={qaWriteReady&&!qaSaving&&!qaEditBlocked&&!benefitMutationPending&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)'));
 assert.ok(ui.includes('if(!historicalWorkbenchReady||!editId||qaSavingRef.current||qaEditBlocked||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))'));
 assert.ok(ui.includes('if(!qaWriteReady||!catalogs||!editId||qaSavingRef.current||qaEditBlocked||pendingQaBenefitEditForUser(userId)||pendingQaBenefitForUser(userId)||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId))'));
 assert.ok(ui.includes('setNotice(STAGE10_QA_EDIT_READBACK_NOTICE)'));
});
