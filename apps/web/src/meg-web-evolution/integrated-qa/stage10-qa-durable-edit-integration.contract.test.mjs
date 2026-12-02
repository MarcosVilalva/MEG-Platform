import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const ui=read('PrismOperationalLaunches.tsx');

const notice=read('stage10-qa-edit-ack-policy.ts');
test('dois writers PATCH usam a reserva antes da chamada e verificam ACK',()=>{
 const monetary=ui.slice(ui.indexOf('const editQaExpense='),ui.indexOf('const saveHistoricalWorkbenchExpense='));
 const historic=ui.slice(ui.indexOf('const saveHistoricalWorkbenchExpense='),ui.indexOf('const createQaExpense='));
 for(const [part,writer] of [[monetary,'financeClient.updateStage10QaMonetaryExpense'],[historic,"'/stage10-historical-edit'"]]){
  assert.ok(part.indexOf('await withQaDurableEdit(')>=0);
  assert.ok(part.indexOf('await withQaDurableEdit(')<part.indexOf('requestIssued=true;'));
  assert.ok(part.indexOf('requestIssued=true;')<part.indexOf(writer));
  assert.match(part,/readSession\(\)\?\.user\?\.id===userId/);
  assert.match(part,/saved\.revision!==/);
  assert.match(part,/Date\.parse\(saved\.updatedAt\)/);
  assert.match(part,/pendingQaEditForUser\(userId\)/);
 }
});
test('reabertura consulta armazenamento e ambos os botões respeitam bloqueio',()=>{
 const reopen=ui.slice(ui.indexOf('const startEdit='),ui.indexOf('const receive='));
 assert.match(reopen,/const blocked=pendingQaEditForUser\(userId\)/);
 assert.match(reopen,/setQaEditBlocked\(blocked\)/);
 assert.ok(ui.includes('saveEnabled={!qaSaving&&!qaEditBlocked}'));
 assert.ok(ui.includes('saveEnabled={qaWriteReady&&!qaSaving&&!qaEditBlocked'));
 assert.match(notice,/Fechar ou recarregar o editor não libera a identidade/);
});
test('writer e formulário de Novo preservam fingerprint do baseline aprovado',()=>{
 const extractCreate=src=>src.slice(src.indexOf('const createQaExpense='),src.indexOf('// Full historical suggestions'));
 const extractNewForm=src=>src.slice(src.indexOf("{overlay==='choice'"),src.indexOf("{overlay==='edit'&&historicalWorkbenchReady"));
 assert.equal(createHash('sha256').update(extractCreate(ui)).digest('hex'),'dcb9265644f283c697e691408b9b17fd34a52cb5901e029f121afdf2e60beaef');
 assert.equal(createHash('sha256').update(extractNewForm(ui)).digest('hex'),'4bdc8ac680e9081ffa8c312fc74afdb8ecd67f065ab5cf5c2552ea723d9d14f9');
});
