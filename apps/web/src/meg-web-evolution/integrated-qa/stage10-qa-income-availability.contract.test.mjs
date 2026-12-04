import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// QA-only structural safety contract. Browser/runtime behavior has a separate Chrome test.
// Once the canonical Receita writer is characterized and integrated, update this guard
// alongside the explicit financial approval; do not silently re-enable the chooser.
const here=dirname(fileURLToPath(import.meta.url));
const chooser=readFileSync(resolve(here,'PrismLaunchChoice.tsx'),'utf8');
const finance=readFileSync(resolve(here,'../../../../../apps/api/src/modules/finance/event-mutation.ts'),'utf8');
const operational=readFileSync(resolve(here,'PrismOperationalLaunches.tsx'),'utf8');

function optionBlock(id){
 const match=chooser.match(new RegExp("id: '"+id+"', title: '[^']+'[\\s\\S]*?enabled: (true|false),"));
 assert.ok(match,'option missing: '+id);
 return match[1];
}

test('Receita bloqueada por padrão, habilitação exige catálogo canônico e autorização QA',()=>{
 assert.match(finance,/if\s*\(\s*qaMirror\s*&&\s*input\.type\s*!==\s*'expense'\s*\)/);
 assert.ok(finance.includes('STAGE10_QA_ONLY_MONETARY_EXPENSE_SUPPORTED'));
 assert.equal(optionBlock('income'),'false');
 assert.ok(finance.includes('input.type===\'income\'&&stage10QaIncomeEnabled()'));
 assert.ok(chooser.includes('incomeEnabled=false'));
 assert.ok(operational.includes('incomeEnabled={Boolean(qaWriteReady&&incomeCatalogs)}'));
 assert.ok(operational.includes('gate.workspaceId!==incomeGate.workspaceId'));
});
test('Despesa aprovada continua selecionável',()=>{
 assert.equal(optionBlock('expense'),'true');
 assert.match(operational,/if\s*\(\s*type\s*===\s*'expense'\s*\)\s*setOverlay\('expense'\)/);
});
test('Seletor usa disabled e não tenta enviar lançamento ao clicar numa opção bloqueada',()=>{
 assert.match(chooser,/disabled=\{!option\.enabled\}/);
 assert.match(chooser,/if \(option\.id === 'expense' \|\| option\.id === 'income'\) onChoose\(option\.id\)/);
});
