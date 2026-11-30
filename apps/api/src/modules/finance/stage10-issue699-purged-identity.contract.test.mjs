/**
 * Stage10 #699, contrato estático e isolado. NÃO é prova HTTP/JWT/PG17.
 * A identidade permanente deve impedir operação duplicada após expurgo.
 * Não usa HMAC, banco, rede ou credenciais; teste integrado segue pendente.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('./', import.meta.url);
const mutation = readFileSync(new URL('./event-mutation.ts', root), 'utf8');
const routes = readFileSync(new URL('./routes.ts', root), 'utf8');
const receipt = readFileSync(new URL('../app-state/mutation-receipt.ts', root), 'utf8');
const sql = readFileSync(new URL('../../../../../packages/database/prisma/stage10-issue699-operation-identity-v1.activation.qa.sql', root), 'utf8');

function assertGuardBeforeAnyFinancialWrite(source) {
  const entry = source.indexOf('export async function createFinancialEventProtected(');
  const check = source.indexOf('if (await isConsumedOperationIdentity(tx, workspace.workspaceId, input.operationId))', entry);
  const receiptRead = source.indexOf('tx.cloudMutationReceipt.findUnique(', entry);
  const eventWrite = source.indexOf('tx.financialEvent.create(', entry);
  const ledgerWrite = source.indexOf('tx.ledgerEntry.create(', entry);
  assert.ok(entry >= 0 && receiptRead > entry && check > receiptRead, 'lookup of consumed operation must follow receipt lookup');
  assert.ok(eventWrite > check && ledgerWrite > check, 'persistent-ID guard must precede event and ledger writes');
  const checkWindow = source.slice(check, eventWrite);
  assert.match(checkWindow, /throw new FinancialEventMutationError\('OPERATION_ID_REUSED'\)/,
    'consumed identity must fail closed, never silently allocate a new operation');
}

test('Financeiro: chave consumida é verificada antes de inserir evento ou ledger', () => {
  assert.match(mutation, /import \{[^}]*isConsumedOperationIdentity[^}]*\} from '..\/app-state\/mutation-receipt';/);
  assertGuardBeforeAnyFinancialWrite(mutation);
});

test('Financeiro: prova negativa rejeita remover a consulta permanente', () => {
  const without = mutation.replace('if (await isConsumedOperationIdentity(tx, workspace.workspaceId, input.operationId))',
    'if (false /* mutated unsafe operation identity */)');
  assert.throws(() => assertGuardBeforeAnyFinancialWrite(without), /lookup of consumed operation/);
});

test('Financeiro: erro de concorrência pós-expurgo consulta recibo OU identidade e mantém 409', () => {
  const catchBlock = mutation.slice(mutation.lastIndexOf('} catch (error) {'));
  assert.match(catchBlock, /isUniqueConflict\(error\)/);
  assert.match(catchBlock, /findMutationReceipt\(workspace\.workspaceId, input\.operationId, requestHash\)/);
  assert.match(catchBlock, /if \(prior\?\.conflict\) throw new FinancialEventMutationError\('OPERATION_ID_REUSED'\)/);
  assert.match(catchBlock, /if \(prior\?\.response\) return replayResponse\(prior\.response\)/);
  const routeError = routes.slice(routes.indexOf('function eventError('), routes.indexOf('function settlementError('));
  assert.match(routeError, /'OPERATION_ID_REUSED'[^\n]*409/);
  assert.match(routeError, /error\.code === 'OPERATION_ID_REUSED' \? \{ retryable: false \}/);
});

test('Registro vitalício: helper e triggers preservam identidade após expurgo físico', () => {
  assert.match(receipt, /export async function isConsumedOperationIdentity\(/);
  assert.match(receipt, /tx\.consumedOperationIdentity\.findUnique\(/);
  assert.match(receipt, /if \(consumed\) return \{ conflict: true as const, response: null \}/);
  assert.match(sql, /CREATE TRIGGER meg_operation_identity_claim_v1[\s\S]*?AFTER INSERT ON "CloudMutationReceipt"/);
  assert.match(sql, /CREATE TRIGGER meg_operation_receipt_delete_v1[\s\S]*?BEFORE DELETE ON "CloudMutationReceipt"/);
  assert.match(sql, /CREATE TRIGGER meg_operation_identity_immutable_v1[\s\S]*?BEFORE UPDATE OR DELETE ON "ConsumedOperationIdentity"/);
  assert.match(sql, /ON CONFLICT \("workspaceId", "keyVersion", "identityDigest"\) DO NOTHING/);
  assert.match(sql, /RAISE EXCEPTION 'OPERATION_ID_REUSED'/);
});
