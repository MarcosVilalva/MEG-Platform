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
 assert.ok(ui.includes('saveEnabled={!qaSaving&&!qaEditBlocked&&!benefitMutationPending&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)}'));
 assert.ok(ui.includes('saveEnabled={qaWriteReady&&!qaSaving&&!qaEditBlocked&&!benefitMutationPending&&!pendingQaEditForUser(userId)&&!pendingQaCreateForUser(userId)'));
 assert.match(notice,/Fechar ou recarregar o editor não libera a identidade/);
});
test('writer e formulário de Novo preservam fingerprint do baseline aprovado',()=>{
 const extractCreate=src=>src.slice(src.indexOf('const createQaExpense='),src.indexOf('// Full historical suggestions'));
 const extractNewForm=src=>src.slice(src.indexOf("{overlay==='expense'"),src.indexOf("{overlay==='income'"));
 // Baseline original remains immutable. Only reverse audited functional additions;
 // any other modification still fails the historical fingerprint.
 const changedCreate=extractCreate(ui);
 const guard='if(!qaWriteReady||!catalogs||qaSavingRef.current||pendingQaEditForUser(userId)||pendingQaBenefitForUser(userId))return;';
 assert.ok(changedCreate.includes(guard));
 const pendingScope="   const unassignedPending=payload.status==='planned'&&!payload.accountId;\n   if(unassignedPending&&!gate.workspaceId)throw new Error('STAGE10_QA_PENDING_WORKSPACE_REQUIRED');\n   const result=await createStage10QaExpenseWithDurableReadback(payload,userId,unassignedPending?gate.workspaceId:undefined);";
 assert.ok(changedCreate.includes(pendingScope));
 const baselineCreate=changedCreate.replace(guard,'if(!qaWriteReady||!catalogs||qaSavingRef.current)return;').replace('protocol:string;allowed:boolean;workspaceId?:string','protocol:string;allowed:boolean').replace(pendingScope,'   const result=await createStage10QaExpenseWithDurableReadback(payload,userId);');
 assert.equal(createHash('sha256').update(baselineCreate).digest('hex'),'dcb9265644f283c697e691408b9b17fd34a52cb5901e029f121afdf2e60beaef');
 const changedForm=extractNewForm(ui);
 const addition=[
  '   loadCreditSchedule={creditPreviewWorkspace?loadCreditSchedule:undefined}',
  '   creditSaveEnabled={stage10CreditFormQaEnabled()&&creditHistoryReady&&Boolean(creditPreviewWorkspace)}',
  '   benefitBinding={qaWriteReady&&stage10BenefitFormQaEnabled()?benefitBinding:null}',
  '   onDraftChange={captureCreditDraft}'
 ].join('\n')+'\n';
 const changes=[
  ['searchHistorySuggestions={expenseHistory}','searchHistorySuggestions={searchHistorySuggestions}'],
  [addition,''],
  // Normalize only the exact P1 scoped preference prop; keep the approved fingerprint unchanged.
  ['   recommendationScope={qaWriteReady&&recommendationWorkspace?.userId===userId?recommendationWorkspace:undefined}\n',''],
  ['saveEnabled={qaWriteReady&&!qaSaving&&!benefitMutationPending&&!pendingQaEditForUser(userId)}','saveEnabled={qaWriteReady&&!qaSaving}'],
  ["onRequestSave={draft=>draft.modality==='benefit'?void createQaBenefit(draft):draft.modality==='credit'?void createQaCredit(draft):void createQaExpense(draft)}","onRequestSave={createQaExpense}"],
  ["onBack={()=>{if(!qaSavingRef.current)setOverlay('choice');}}","onBack={()=>setOverlay('choice')}"]
 ];
 let normalized=changedForm;
 for(const [current,previous] of changes){assert.ok(normalized.includes(current));normalized=normalized.replace(current,previous);}
 assert.ok(normalized.includes('onRequestSave={createQaExpense}\n   onBack='));
 normalized=normalized.replace('onRequestSave={createQaExpense}\n   onBack=','onRequestSave={createQaExpense} onBack=');
 assert.equal(createHash('sha256').update(normalized).digest('hex'),'98300664216400054ff603de9c7b64e904229cfdcf6c1ea3e35742eef1d85d66');
});
