import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { financialAmountValues } from './amount-sign';
import {
  cardStatementDueDate,
  canonicalCardStatementTotals,
} from './card-statement-canonical';
import {
  countsTowardMonetaryBalance,
  isBenefitFinancialEvent,
  paymentBalanceDecision,
} from './monetary-protection';
import { buildTransferLegs } from './transfer-core';
import { addMonthsClamped, moveWeekendToMonday } from '../payables/core';
import { cardPurchaseInstallmentRows, cardPurchaseStatementMonth } from '../cards/purchase-cycle-canonical';

const cardsRoutes = readFileSync(new URL('../cards/routes.ts', import.meta.url), 'utf8');
const cardsService = readFileSync(new URL('../cards/service.ts', import.meta.url), 'utf8');
const benefitMutation = readFileSync(new URL('./benefit-event-mutation.ts', import.meta.url), 'utf8');
const catalogMutation = readFileSync(new URL('./catalog-mutation.ts', import.meta.url), 'utf8');
const financeRoutes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const readModel = readFileSync(new URL('./read-model.ts', import.meta.url), 'utf8');
const openingBalance = readFileSync(new URL('./opening-balance.ts', import.meta.url), 'utf8');
const financialPolicy = readFileSync(new URL('./financial-policy.ts', import.meta.url), 'utf8');

// 1) Virada de mês e calendário civil.
assert.equal(addMonthsClamped('2026-12-31', 1, 31), '2027-01-31');
assert.equal(addMonthsClamped('2026-01-31', 1, 31), '2026-02-28');
assert.equal(addMonthsClamped('2026-04-30', 1, 30), '2026-05-30');

// 2) Saldo anterior / realizado: somente status postados compõem saldo disponível.
assert.equal(countsTowardMonetaryBalance({ type: 'income', status: 'planned', description: 'Prevista' }), false);
assert.equal(countsTowardMonetaryBalance({ type: 'income', status: 'confirmed', description: 'Confirmada' }), true);
assert.equal(countsTowardMonetaryBalance({ type: 'expense', status: 'paid', description: 'Paga' }), true);

// 3) Saldo insuficiente monetário preserva centavos.
assert.deepEqual(paymentBalanceDecision(100.01, 100.02), {
  allowed: false,
  available: 100.01,
  requested: 100.02,
  missing: 0.01,
});
assert.equal(paymentBalanceDecision(1500.009, 1500.004).allowed, true);

// 4) Compatibilidade de benefício: conta explícita e heurística legado VEROCARD coexistem.
assert.equal(isBenefitFinancialEvent({ description: 'Mercado', account: { type: 'benefit' } }), true);
assert.equal(isBenefitFinancialEvent({ description: 'Crédito Verocard' }), true);
assert.equal(isBenefitFinancialEvent({ description: 'Mercado', paymentMethod: { name: 'VEROCARD' } }), true);

// 5) Crédito/débito preservam o sinal atualmente aceito, inclusive estorno.
assert.deepEqual(financialAmountValues('income', 125.5), { amount: 125.5, signedAmount: 125.5 });
assert.deepEqual(financialAmountValues('expense', 89.9), { amount: 89.9, signedAmount: -89.9 });
assert.deepEqual(financialAmountValues('expense', -89.9), { amount: 89.9, signedAmount: 89.9 });

// 6) Benefício insuficiente é bloqueado antes da gravação.
assert.match(benefitMutation, /requestedCents > availableCents/);
assert.match(benefitMutation, /INSUFFICIENT_BENEFIT_BALANCE/);
assert.match(benefitMutation, /status:\s*'paid'/);

// 7) Parcelamento não exato distribui o resto de centavos nas primeiras parcelas.
assert.match(cardsService, /cardPurchaseInstallmentRows\(\{/);
assert.deepEqual(
  cardPurchaseInstallmentRows({
    purchaseDate: '2026-09-11', totalAmount: 100, installments: 3, closingDay: 15,
  }).map(({ amount }) => amount),
  [33.34, 33.33, 33.33],
);

// 8) Vencimento de fatura respeita fim de mês e fim de semana.
assert.equal(cardStatementDueDate('2026-01', 28, 31), '2026-02-02');
assert.equal(cardStatementDueDate('2026-09', 28, 3), '2026-10-05');
assert.equal(moveWeekendToMonday('2026-10-03'), '2026-10-05');
assert.equal(moveWeekendToMonday('2026-10-04'), '2026-10-05');

// 9) Fechamento: compra após o closingDay migra para a próxima competência.
assert.equal(cardPurchaseStatementMonth('2026-09-15', 15), '2026-09');
assert.equal(cardPurchaseStatementMonth('2026-09-16', 15), '2026-10');
assert.match(cardsRoutes, /statementMonth:\s*cardPurchaseStatementMonth\(nextPurchaseDate, card\.closingDay, entry\.number\)/);

// 10) Saldo credor de fatura não gera valor pagável negativo.
const credit = canonicalCardStatementTotals([
  { id: 'c1', source: 'financial-event', description: 'Compra', effect: 50, kind: 'charge', purchaseDate: '2026-09-01', dueDate: '2026-09-16', statementMonth: '2026-09', installmentNo: 1, installmentQty: 1, isOpen: true, sourceStatus: 'planned' },
  { id: 'c2', source: 'financial-event', description: 'Crédito', effect: -80, kind: 'credit', purchaseDate: '2026-09-02', dueDate: '2026-09-16', statementMonth: '2026-09', installmentNo: 1, installmentQty: 1, isOpen: true, sourceStatus: 'planned' },
]);
assert.equal(credit.payableAmount, 0);
assert.equal(credit.creditBalance, 30);

// 11) Limite comprometido considera o saldo REMANESCENTE de todas as parcelas abertas, inclusive futuras.
assert.match(cardsService, /const officialOpen = entries[\s\S]*cardInstallmentRemaining\(entry\)/);
assert.match(cardsService, /const officialOpen = entries[\s\S]*?Math\.round\(cardInstallmentRemaining\(entry\)\*100\)/);
assert.match(cardsService, /const legacyOpenEffect = legacyOpen\.reduce\([\s\S]*?Math\.round\(Number\(item\.totalAmount \|\| 0\)\*100\)/);
assert.match(cardsService, /const usedLimitCents = Math\.max\(0, officialOpen \+ legacyOpenEffect\)/);
assert.match(cardsService, /const usedLimit = usedLimitCents\/100/);
assert.match(cardsService, /availableLimit: Math\.min\(creditLimitCents,creditLimitCents-usedLimitCents\)\/100/);

// 12) Transferência interna é conservativa e não aceita a mesma conta.
const [source, destination] = buildTransferLegs({
  transferId: 'transfer-characterization-001',
  sourceAccountId: 'source-account',
  destinationAccountId: 'destination-account',
  amount: 1234.56,
  date: '2026-10-05',
  status: 'paid',
});
assert.equal(Math.round((source.signedAmount + destination.signedAmount) * 100), 0);
assert.throws(() => buildTransferLegs({
  transferId: 'transfer-characterization-002',
  sourceAccountId: 'same-account',
  destinationAccountId: 'same-account',
  amount: 10,
  date: '2026-10-05',
}), /TRANSFER_ACCOUNTS_MUST_DIFFER/);

// 13) Pagamento de fatura: total (amount omitido) ou parcial (amount explícito), sem ultrapassar o saldo aberto.
const statementSchemaBlock = cardsRoutes.match(/const statementPaymentSchema = z\.object\(\{[\s\S]*?\n\}\);/)?.[0] || '';
assert.ok(statementSchemaBlock);
assert.match(statementSchemaBlock, /amount:\s*z\.coerce\.number\(\)\.positive\(\)\.finite\(\)\.optional\(\)/);
assert.match(cardsService, /input\.amount === undefined \? openAmount/);
assert.match(cardsService, /AMOUNT_EXCEEDS_OPEN_STATEMENT/);
assert.match(cardsService, /partialPaidAmount/);
assert.match(cardsService, /remainingStatementAmount/);
assert.match(cardsService, /monetaryAccountBalanceAt/);

// 14) Edição de compra preserva as parcelas; edição unitária altera só a parcela escolhida.
const purchasePatchBlock = cardsRoutes.split("app.patch('/purchases/:id'")[1]?.split("app.patch('/installments/:id'")[0] || '';
assert.ok(purchasePatchBlock);
assert.doesNotMatch(purchasePatchBlock, /deleteMany:\s*\{\}/);
assert.match(purchasePatchBlock, /preservedInstallmentIds/);
assert.match(purchasePatchBlock, /recalculatedInstallments:\s*false/);
const installmentPatchBlock = cardsRoutes.split("app.patch('/installments/:id'")[1]?.split("app.delete('/purchases/:id'")[0] || '';
assert.ok(installmentPatchBlock);
assert.match(installmentPatchBlock, /singleInstallmentEdit:\s*true/);
assert.match(installmentPatchBlock, /reconciledPurchaseTotal/);
assert.match(installmentPatchBlock, /partialPaidAmount/);

// 15) Saldo inicial auditável: OPENING_BALANCE é a autoridade; Account.openingBalance fica como compatibilidade de migração.
assert.match(catalogMutation, /syncOpeningBalanceEvent/);
assert.match(financeRoutes, /openingBalance:\s*z\.coerce\.number\(\)\.finite\(\)\.optional\(\)/);
assert.match(openingBalance, /OPENING_BALANCE_EVENT_PREFIX = 'opening-balance:'/);
assert.match(openingBalance, /systemGenerated:\s*'OPENING_BALANCE'/);
assert.match(openingBalance, /legacyOpeningBalanceFallbackTotal/);

// 16) Rotas financeiras principais usam o read-model canônico centralizado na política monetária.
assert.match(financeRoutes, /getCanonicalFinancialSummary/);
assert.match(financeRoutes, /getCanonicalFinancialCashflow/);
assert.match(financeRoutes, /getCanonicalFinancialAnalytics/);
assert.match(readModel, /from '\.\/monetary-protection'/);
assert.match(readModel, /summarizeMonetaryEvents/);
assert.match(readModel, /countsTowardMonetaryBalance/);

// 17) Status canônico: Receita/Fixo realizados; crédito permanece planejado.
assert.match(financialPolicy, /type === 'INCOME' \|\| type === 'REDEMPTION'\) return 'paid'/);
assert.match(financialPolicy, /categoryName === 'FIXO' \|\| categoryGroup === 'FIXO'/);
assert.match(financialPolicy, /paymentType === 'CREDIT'\) return 'planned'/);

// 18) Crediário não pertence ao contrato canônico da nova Web; parcelamento canônico é cartão.
assert.doesNotMatch(cardsRoutes, /CREDIARIO/);
assert.doesNotMatch(cardsService, /CREDIARIO/);

/**
 * Etapa 09: os milhares de eventos importados podem compartilhar a mesma data
 * e o mesmo instante de criação. A API pública usa skip/take; o último
 * desempate precisa ser uma chave única para impedir paginação instável.
 * Este teste só caracteriza a ordenação; não altera qualquer writer.
 */
const financeServiceSource = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
const historyReaderBlock = financeServiceSource.split('export async function listFinancialEvents(')[1]
  ?.split('export async function createFinancialEvent(')[0] || '';
assert.ok(historyReaderBlock, 'Leitor oficial de histórico financeiro ausente.');
assert.match(historyReaderBlock, /const where = \{[\s\S]*?userId,[\s\S]*?archivedAt:\s*null/);
assert.match(historyReaderBlock, /prisma\.financialEvent\.findMany\(\{\s*where,/);
assert.match(historyReaderBlock, /skip:\s*\(input\.page - 1\) \* input\.pageSize/);
assert.match(historyReaderBlock, /take:\s*input\.pageSize/);
assert.match(historyReaderBlock, /orderBy:\s*\[\s*\{\s*date:\s*'desc'\s*\},\s*\{\s*createdAt:\s*'desc'\s*\},\s*\{\s*id:\s*'asc'\s*\}\s*\]/);
// A demonstração matemática da ordenação deve atravessar um limite de página
// em um lote importado com 117 registros rigorosamente empatados em datas.
const tiedLegacyEvents = Array.from({length:117},(_,index)=>({
 id:'import-'+String(index).padStart(3,'0'), date:'2026-11-01', createdAt:'2026-11-01T00:00:00.000Z'
}));
const stableLegacyEvents = [...tiedLegacyEvents].reverse()
  .sort((a,b)=>b.date.localeCompare(a.date)
    ||b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
const page1=stableLegacyEvents.slice(0,100);
const page2=stableLegacyEvents.slice(100,200);
assert.equal(page1.length,100);
assert.equal(page2.length,17);
assert.equal(new Set([...page1,...page2].map(item=>item.id)).size,117);

console.log('MEG Web Evolution — caracterização financeira da Etapa 1: OK');
