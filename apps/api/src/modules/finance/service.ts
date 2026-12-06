import { Prisma, prisma } from '@meg/database';
import { createFinancialEventSchema, updateFinancialEventSchema } from './schemas';
import { enteredAmountFromStored, financialAmountValues } from './amount-sign';
import { recordFinancialAudit } from './audit';
import { assertA17GenericMutationAllowed } from './suspected-duplicates-review';
import { OPENING_BALANCE_EVENT_PREFIX } from './opening-balance';
import { resolveWorkspaceContext } from '../workspaces/service';
import { writeBackNormalizedEventsToAppState } from '../app-state/normalized-primary-writeback';
import type { z } from 'zod';
import { isBenefitFinancialEvent, isBenefitPaymentMethod, summarizeMonetaryEvents } from './financial-policy';
import {filterHistoryEvents, type HistoryFilterRequest} from './history-filter';
import { serializableFinancialTransaction } from './monetary-protection';
import { assertEventMutationsPreserveMonetaryBalance } from './event-edit-balance';

type CreateFinancialEventInput = z.infer<typeof createFinancialEventSchema>;
type UpdateFinancialEventInput = z.infer<typeof updateFinancialEventSchema>;
type Tx = Prisma.TransactionClient;

function competenceFromDate(date: string) {
  return date.slice(0, 7);
}

function isPosted(status: string) {
  return status === 'paid' || status === 'reconciled' || status === 'confirmed';
}

function normalizeText(value: unknown) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
}

function isBenefitCard(event: { description: string; paymentMethod?: { name: string } | null }) {
  return normalizeText(event.paymentMethod?.name) === 'VEROCARD' || normalizeText(event.description).includes('VEROCARD');
}

function sourceDetails(rawData: unknown) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null;
  const values = new Map(Object.entries(rawData as Record<string, unknown>).map(([key, value]) => [normalizeText(key).replace(/[^A-Z0-9]/g, ''), value]));
  const read = (key: string) => String(values.get(key) ?? '').trim();
  return {
    weekday: read('DIASEMANA'),
    launchType: read('TPLANCAMENTO'),
    expenseClass: read('CLASSIFICAODADESPESA'),
    group: read('GRUPO'),
    paymentMethod: read('FORMADEPAGAMENTO'),
    situation: read('SITUACAO'),
    modality: read('MODADLIDADE'),
    observations: read('OBSERVACOES')
  };
}

async function validateActiveReferences(tx: Tx, userId: string, input: { accountId?: string; categoryId?: string; paymentMethodId?: string }) {
  if (input.accountId) {
    const account = await tx.account.findFirst({ where: { id: input.accountId, userId, isActive: true }, select: { id: true } });
    if (!account) throw new Error('INVALID_ACCOUNT');
  }
  if (input.categoryId) {
    const category = await tx.category.findFirst({ where: { id: input.categoryId, userId, isActive: true }, select: { id: true } });
    if (!category) throw new Error('INVALID_CATEGORY');
  }
  if (input.paymentMethodId) {
    const method = await tx.paymentMethod.findFirst({ where: { id: input.paymentMethodId, userId, isActive: true }, select: { id: true } });
    if (!method) throw new Error('INVALID_PAYMENT_METHOD');
  }
}

export async function syncLedger(tx: Tx, eventId: string) {
  const event = await tx.financialEvent.findUnique({ where: { id: eventId } });
  if (!event) return;

  await tx.ledgerEntry.deleteMany({ where: { eventId } });
  if (!event.accountId || !isPosted(event.status) || event.archivedAt) return;

  const value = Number(event.amount);
  await tx.ledgerEntry.create({
    data: {
      eventId: event.id,
      date: event.date,
      accountId: event.accountId,
      debit: Number(event.signedAmount) >= 0 ? value : 0,
      credit: Number(event.signedAmount) < 0 ? value : 0,
      memo: event.description
    }
  });
}

export async function listFinancialEvents(userId: string, input: { page: number; pageSize: number; search?: string }) {
  const where = {
    userId,
    archivedAt: null,
    ...(input.search ? {
      OR: [
        { description: { contains: input.search, mode: 'insensitive' as const } },
        { account: { name: { contains: input.search, mode: 'insensitive' as const } } },
        { category: { name: { contains: input.search, mode: 'insensitive' as const } } },
        { paymentMethod: { name: { contains: input.search, mode: 'insensitive' as const } } }
      ]
    } : {})
  };
  const [items, total] = await prisma.$transaction([
    prisma.financialEvent.findMany({
      where,
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      // Stable unique tie-break preserves pagination for imported events.
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      include: { account: true, category: true, paymentMethod: true, importedRow: { select: { rowNumber: true, rawData: true } } }
    }),
    prisma.financialEvent.count({ where })
  ]);
  return {
    items: items.map((item) => ({
      ...item,
      sourceRowNumber: item.importedRow?.rowNumber ?? null,
      sourceDetails: sourceDetails(item.importedRow?.rawData),
      importedRow: undefined
    })),
    total,
    page: input.page,
    pageSize: input.pageSize
  };
}

/**
 * Etapa 09 Web: um snapshot do histórico em UMA transação REPEATABLE READ.
 * As leituras existentes /events seguem sem alterações para Android/legado.
 *
 * Limite explícito evita respostas excessivas/timeout em contas grandes.
 * Acima do limite, o cliente segue com as duas passagens verificadas.
 * Sem cálculo monetário, writer, cache de dados privados ou alteração de schema.
 */
export const FINANCIAL_HISTORY_SNAPSHOT_LIMIT = 5000;
export async function getFinancialHistorySnapshot(userId: string) {
  return prisma.$transaction(async (tx) => {
    const where = { userId, archivedAt: null };
    const total = await tx.financialEvent.count({ where });
    if (total > FINANCIAL_HISTORY_SNAPSHOT_LIMIT) {
      return {
        kind: 'limit-exceeded' as const,
        protocol: 'financial-history-v1' as const,
        total,
        limit: FINANCIAL_HISTORY_SNAPSHOT_LIMIT,
      };
    }
    const items = await tx.financialEvent.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      include: {
        account: true, category: true, paymentMethod: true,
        importedRow: { select: { rowNumber: true, rawData: true } },
      },
    });
    if (items.length !== total) throw new Error('FINANCIAL_HISTORY_SNAPSHOT_INCONSISTENT');
    return {
      kind: 'complete' as const,
      protocol: 'financial-history-v1' as const,
      consistency: 'repeatable-read' as const,
      total,
      items: items.map(item => ({
        ...item,
        sourceRowNumber: item.importedRow?.rowNumber ?? null,
        sourceDetails: sourceDetails(item.importedRow?.rawData),
        importedRow: undefined,
      })),
    };
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    maxWait: 5_000,
    timeout: 20_000,
  });
}

/**
 * Agrega SOMENTE na API a mesma seleção estrutural vista no DataGrid.
 * O snapshot reaproveita a transação repeatable-read existente; nenhuma
 * operação de banco é executada além da leitura autorizada por titular.
 */
export async function getCanonicalFilteredHistorySummary(userId:string, filters:HistoryFilterRequest){
 const snapshot=await getFinancialHistorySnapshot(userId);
 if(snapshot.kind==='limit-exceeded'){
  return {kind:'limit-exceeded' as const,protocol:'financial-filter-summary-v1' as const,
   total:snapshot.total,limit:snapshot.limit};
 }
 const selected=filterHistoryEvents(snapshot.items,filters);
 const totals=summarizeMonetaryEvents(selected);
 return {kind:'complete' as const,protocol:'financial-filter-summary-v1' as const,
  consistency:'repeatable-read' as const,total:snapshot.total,filteredCount:selected.length,
  income:totals.income,expense:totals.expense,
  projectedResult:totals.projectedResult,realizedResult:totals.realizedResult};
}

export async function createFinancialEvent(userId: string, input: CreateFinancialEventInput) {
  const competence = input.competence || competenceFromDate(input.date);
  const values = financialAmountValues(input.type, input.amount);
  const workspace = await resolveWorkspaceContext(userId);
  const dataOwnerId = workspace.workspace.ownerId;

  return prisma.$transaction(async (tx) => {
    await validateActiveReferences(tx, dataOwnerId, input);
    const event = await tx.financialEvent.create({
      data: {
        userId: dataOwnerId,
        workspaceId: workspace.workspaceId,
        description: input.description.trim(),
        type: input.type,
        status: input.status,
        date: new Date(input.date),
        competence,
        amount: values.amount,
        signedAmount: values.signedAmount,
        accountId: input.accountId,
        categoryId: input.categoryId,
        paymentMethodId: input.paymentMethodId,
        notes: input.notes?.trim() || undefined
      }
    });
    await syncLedger(tx, event.id);
    const result = await tx.financialEvent.findUnique({
      where: { id: event.id },
      include: { account: true, category: true, paymentMethod: true, ledgerEntries: true }
    });
    if (!result) throw new Error('FINANCIAL_EVENT_NOT_FOUND');
    await recordFinancialAudit(tx, {
      actorId: userId,
      entity: 'FinancialEvent',
      entityId: result.id,
      action: 'FINANCIAL_EVENT_CREATED',
      after: result,
      context: { competence: result.competence, workspaceId: workspace.workspaceId, dataOwnerId }
    });
    return result;
  });
}

/**
 * Payment of a card statement is a composite mutation: installments + cash ledger
 * + audit receipt. Its event cannot be modified by the generic event writer.
 * The opening-balance event is likewise owned by the account catalog writer.
 */
export async function assertNoProtectedFinancialEventMutation(tx: Tx, event: {
  id: string;
  legacyTransactionId: string | null;
  sourcePayload: Prisma.JsonValue | null;
  description: string;
  account: { type: string } | null;
  paymentMethod: { name: string } | null;
}) {
  // Benefit top-ups and consumption have their own balance/timeline writer.
  // The generic writer must not bypass future-day solvency or Verocard linkage.
  if (isBenefitFinancialEvent(event)) {
    throw new Error('FINANCIAL_EVENT_LINKED_DOMAIN');
  }
  if (event.legacyTransactionId?.startsWith(OPENING_BALANCE_EVENT_PREFIX)) {
    throw new Error('FINANCIAL_EVENT_LINKED_DOMAIN');
  }
  const payload = event.sourcePayload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)
    && payload.systemGenerated === 'OPENING_BALANCE') {
    throw new Error('FINANCIAL_EVENT_LINKED_DOMAIN');
  }
  const linkedPayment = await tx.auditLog.findFirst({
    where: {
      entity: 'CreditCard',
      action: 'CARD_STATEMENT_PAID',
      metadata: { contains: `"eventId":"${event.id}"` },
    },
    select: { id: true },
  });
  if (linkedPayment) throw new Error('FINANCIAL_EVENT_LINKED_DOMAIN');
}

export async function updateFinancialEvent(userId: string, id: string, input: UpdateFinancialEventInput) {
  const workspace = await resolveWorkspaceContext(userId);
  const dataOwnerId = workspace.workspace.ownerId;
  return serializableFinancialTransaction(async (tx) => {
    const current = await tx.financialEvent.findFirst({
      where: { id, userId: dataOwnerId, archivedAt: null },
      include: { account: true, category: true, paymentMethod: true, ledgerEntries: true, receipt: { select: { id: true, receivableId: true, reversedAt: true } } }
    });
    if (!current) throw new Error('FINANCIAL_EVENT_NOT_FOUND');
    await assertA17GenericMutationAllowed(tx, current);
    await assertNoProtectedFinancialEventMutation(tx, current);
    if (current.receipt && !current.receipt.reversedAt) throw new Error('FINANCIAL_EVENT_LINKED_DOMAIN');
    // A direct paid -> planned/draft/archived PATCH would silently erase the
    // posted ledger. The existing client explicitly requires an original-
    // linked reversal flow; never manufacture one in the generic writer.
    if (current.type === 'expense'
      && current.ledgerEntries.length > 0
      && isPosted(current.status)
      && input.status !== undefined
      && !isPosted(input.status)) {
      throw new Error('FINANCIAL_EVENT_REVERSAL_REQUIRES_CANONICAL_WRITER');
    }
    await validateActiveReferences(tx, dataOwnerId, input);
    const [targetAccount, targetMethod] = await Promise.all([
      tx.account.findFirst({
        where: { id: input.accountId || current.accountId || '', userId: dataOwnerId },
        select: { type: true },
      }),
      tx.paymentMethod.findFirst({
        where: { id: input.paymentMethodId || current.paymentMethodId || '', userId: dataOwnerId },
        select: { name: true },
      }),
    ]);
    if (String(targetAccount?.type || '').toLowerCase() === 'benefit'
        || isBenefitPaymentMethod(targetMethod?.name)) {
      throw new Error('FINANCIAL_EVENT_LINKED_DOMAIN');
    }

    const nextType = input.type ?? current.type;
    const currentEnteredAmount = enteredAmountFromStored(current.type, Number(current.signedAmount));
    const nextEnteredAmount = input.amount === undefined ? currentEnteredAmount : input.amount;
    const nextValues = financialAmountValues(nextType, nextEnteredAmount);
    await assertEventMutationsPreserveMonetaryBalance(tx, dataOwnerId, [{
      before: current,
      after: {
        accountId: input.accountId ?? current.accountId,
        date: input.date ? new Date(input.date) : current.date,
        status: input.status ?? current.status,
        signedAmount: nextValues.signedAmount,
        archivedAt: current.archivedAt,
      },
    }]);

    await tx.financialEvent.update({
      where: { id },
      data: {
        ...input,
        description: input.description?.trim(),
        date: input.date ? new Date(input.date) : undefined,
        competence: input.competence || (input.date ? competenceFromDate(input.date) : undefined),
        amount: input.amount === undefined ? undefined : nextValues.amount,
        signedAmount: nextValues.signedAmount,
        notes: input.notes?.trim(),
        workspaceId: workspace.workspaceId
      }
    });

    await syncLedger(tx, id);
    const resultBeforeMirror = await tx.financialEvent.findUnique({
      where: { id },
      include: { account: true, category: true, paymentMethod: true, ledgerEntries: true }
    });
    if (!resultBeforeMirror) throw new Error('FINANCIAL_EVENT_NOT_FOUND');
    await writeBackNormalizedEventsToAppState(tx, workspace.workspaceId, [resultBeforeMirror]);
    const result = await tx.financialEvent.findUnique({
      where: { id },
      include: { account: true, category: true, paymentMethod: true, ledgerEntries: true }
    });
    if (!result) throw new Error('FINANCIAL_EVENT_NOT_FOUND');
    await recordFinancialAudit(tx, {
      actorId: userId,
      entity: 'FinancialEvent',
      entityId: id,
      action: 'FINANCIAL_EVENT_UPDATED',
      before: current,
      after: result,
      context: { changedFields: Object.keys(input), workspaceId: workspace.workspaceId, dataOwnerId }
    });
    return result;
  });
}

export async function deleteFinancialEvent(userId: string, id: string) {
  const workspace = await resolveWorkspaceContext(userId);
  const dataOwnerId = workspace.workspace.ownerId;
  return serializableFinancialTransaction(async (tx) => {
    const current = await tx.financialEvent.findFirst({
      where: { id, userId: dataOwnerId, archivedAt: null },
      include: { account: true, category: true, paymentMethod: true, ledgerEntries: true, receipt: { select: { id: true, receivableId: true, reversedAt: true } } }
    });
    if (!current) throw new Error('FINANCIAL_EVENT_NOT_FOUND');
    await assertA17GenericMutationAllowed(tx, current);
    await assertNoProtectedFinancialEventMutation(tx, current);
    if (current.receipt && !current.receipt.reversedAt) throw new Error('FINANCIAL_EVENT_LINKED_DOMAIN');
    await assertEventMutationsPreserveMonetaryBalance(tx, dataOwnerId, [{
      before: current,
      after: { accountId: current.accountId, date: current.date,
        status: 'archived', signedAmount: current.signedAmount, archivedAt: new Date() },
    }]);

    const archived = await tx.financialEvent.update({
      where: { id },
      data: { status: 'archived', archivedAt: new Date(), workspaceId: workspace.workspaceId },
      include: { account: true, category: true, paymentMethod: true, ledgerEntries: true }
    });
    await tx.ledgerEntry.deleteMany({ where: { eventId: id } });
    await writeBackNormalizedEventsToAppState(
      tx,
      workspace.workspaceId,
      [],
      current.legacyTransactionId ? [current.legacyTransactionId] : [],
    );
    await recordFinancialAudit(tx, {
      actorId: userId,
      entity: 'FinancialEvent',
      entityId: id,
      action: 'FINANCIAL_EVENT_ARCHIVED',
      before: current,
      after: { ...archived, ledgerEntries: [] },
      context: { workspaceId: workspace.workspaceId, dataOwnerId }
    });
    return { id, archived: true };
  });
}

export async function getFinancialSummary(userId: string, month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, monthNumber - 1, 1));
  const end = new Date(Date.UTC(year, monthNumber, 1));
  const now = new Date();
  const postedStatuses = ['paid', 'reconciled', 'confirmed'];

  const [monthEvents, historicalEvents, nextDue, pendingEvents] = await Promise.all([
    prisma.financialEvent.findMany({
      where: { userId, archivedAt: null, date: { gte: start, lt: end } },
      select: { description: true, type: true, status: true, date: true, amount: true, signedAmount: true, category: { select: { name: true } }, paymentMethod: { select: { name: true } } }
    }),
    prisma.financialEvent.findMany({
      where: { userId, archivedAt: null, date: { lt: start } },
      select: { description: true, type: true, status: true, signedAmount: true, paymentMethod: { select: { name: true } } }
    }),
    prisma.financialEvent.findFirst({
      where: { userId, archivedAt: null, status: 'planned', type: { notIn: ['income', 'redemption'] }, date: { gte: now } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, description: true, date: true, amount: true, type: true }
    }),
    prisma.financialEvent.findMany({
      where: { userId, archivedAt: null, status: 'planned', type: { notIn: ['income', 'redemption'] }, date: { gte: start, lt: end } },
      select: { signedAmount: true }
    })
  ]);

  let income = 0;
  let expense = 0;
  let realizedIncome = 0;
  let realizedExpense = 0;
  const categoryTotals = new Map<string, number>();

  for (const event of monthEvents) {
    const signed = Number(event.signedAmount);
    const posted = postedStatuses.includes(event.status) || (event.type === 'income' && event.date <= now);
    if (event.type === 'income' || event.type === 'redemption') {
      income += signed;
      if (posted) realizedIncome += signed;
    } else {
      const expenseEffect = -signed;
      expense += expenseEffect;
      if (posted) realizedExpense += expenseEffect;
      const category = event.category?.name || 'Sem categoria';
      categoryTotals.set(category, (categoryTotals.get(category) || 0) + expenseEffect);
    }
  }

  const topCategories = [...categoryTotals.entries()]
    .map(([name, amount]) => ({ name, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);

  const availableBalance = historicalEvents
    .filter((event) => !isBenefitCard(event) && (isPosted(event.status) || event.type === 'income' || event.type === 'redemption'))
    .reduce((sum, event) => sum + Number(event.signedAmount), 0);

  return {
    month,
    availableBalance,
    income,
    expense,
    projectedResult: income - expense,
    realizedIncome,
    realizedExpense,
    realizedResult: realizedIncome - realizedExpense,
    eventCount: monthEvents.length,
    pendingCount: pendingEvents.length,
    pendingAmount: pendingEvents.reduce((sum, event) => sum - Number(event.signedAmount), 0),
    nextDue,
    topCategories
  };
}

export async function getFinancialCashflow(userId: string, month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, monthNumber - 1, 1));
  const end = new Date(Date.UTC(year, monthNumber, 1));
  const postedStatuses = ['paid', 'reconciled', 'confirmed'];

  const [openingEvents, rawEvents] = await Promise.all([
    prisma.financialEvent.findMany({
      where: { userId, archivedAt: null, date: { lt: start } },
      select: { description: true, signedAmount: true, paymentMethod: { select: { name: true } } }
    }),
    prisma.financialEvent.findMany({
      where: { userId, archivedAt: null, date: { gte: start, lt: end } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        date: true,
        description: true,
        status: true,
        type: true,
        amount: true,
        signedAmount: true,
        category: { select: { name: true } },
        paymentMethod: { select: { name: true } }
      }
    })
  ]);

  const events = rawEvents.filter((event) => !isBenefitCard(event));
  const openingBalance = openingEvents
    .filter((event) => !isBenefitCard(event))
    .reduce((sum, event) => sum + Number(event.signedAmount), 0);
  let projectedBalance = openingBalance;
  let realizedBalance = openingBalance;
  const days = new Map<string, {
    date: string;
    income: number;
    expense: number;
    net: number;
    projectedBalance: number;
    realizedBalance: number;
    eventCount: number;
  }>();

  for (const event of events) {
    const date = event.date.toISOString().slice(0, 10);
    const signed = Number(event.signedAmount);
    const amount = Number(event.amount);
    projectedBalance += signed;
    if (postedStatuses.includes(event.status) || (event.type === 'income' && event.date <= new Date())) realizedBalance += signed;
    const day = days.get(date) || {
      date,
      income: 0,
      expense: 0,
      net: 0,
      projectedBalance,
      realizedBalance,
      eventCount: 0
    };
    if (signed >= 0) day.income += amount;
    else day.expense += amount;
    day.net += signed;
    day.projectedBalance = projectedBalance;
    day.realizedBalance = realizedBalance;
    day.eventCount += 1;
    days.set(date, day);
  }

  return {
    month,
    openingBalance,
    projectedClosing: projectedBalance,
    realizedClosing: realizedBalance,
    totalIncome: [...days.values()].reduce((sum, day) => sum + day.income, 0),
    totalExpense: [...days.values()].reduce((sum, day) => sum + day.expense, 0),
    days: [...days.values()]
  };
}

export async function listBudgetOverview(userId: string, month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, monthNumber - 1, 1));
  const end = new Date(Date.UTC(year, monthNumber, 1));
  const [budgets, expenses] = await Promise.all([
    prisma.budget.findMany({ where: { userId, month }, orderBy: { group: 'asc' } }),
    prisma.financialEvent.findMany({
      where: {
        userId,
        archivedAt: null,
        date: { gte: start, lt: end },
        type: { notIn: ['income', 'redemption'] }
      },
      select: { signedAmount: true, category: { select: { name: true, group: true } } }
    })
  ]);

  const usedByGroup = new Map<string, number>();
  for (const expense of expenses) {
    const group = expense.category?.group || expense.category?.name || 'Sem categoria';
    usedByGroup.set(group, (usedByGroup.get(group) || 0) - Number(expense.signedAmount));
  }

  return budgets.map((budget) => {
    const amount = Number(budget.amount);
    const used = usedByGroup.get(budget.group) || 0;
    const percent = amount > 0 ? (used / amount) * 100 : 0;
    return {
      id: budget.id,
      month: budget.month,
      group: budget.group,
      amount,
      used,
      available: amount - used,
      percent,
      status: percent >= 100 ? 'danger' : percent >= 80 ? 'warning' : 'good'
    };
  });
}

export async function upsertBudget(userId: string, input: { month: string; group: string; amount: number }) {
  return prisma.budget.upsert({
    where: { userId_month_group: { userId, month: input.month, group: input.group } },
    update: { amount: input.amount },
    create: { userId, month: input.month, group: input.group, amount: input.amount }
  });
}

export async function deleteBudget(userId: string, id: string) {
  const result = await prisma.budget.deleteMany({ where: { id, userId } });
  if (!result.count) throw new Error('BUDGET_NOT_FOUND');
  return { id, deleted: true };
}

export async function getFinancialAnalytics(userId: string, month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, monthNumber - 1, 1));
  const end = new Date(Date.UTC(year, monthNumber, 1));
  const previousDate = new Date(Date.UTC(year, monthNumber - 2, 1));
  const previousMonth = previousDate.toISOString().slice(0, 7);
  const trendStart = new Date(Date.UTC(year, monthNumber - 12, 1));

  const [current, previous, events, trendEvents] = await Promise.all([
    getFinancialSummary(userId, month),
    getFinancialSummary(userId, previousMonth),
    prisma.financialEvent.findMany({
      where: { userId, archivedAt: null, date: { gte: start, lt: end } },
      select: {
        type: true,
        signedAmount: true,
        date: true,
        category: { select: { name: true, group: true } },
        paymentMethod: { select: { name: true } }
      }
    }),
    prisma.financialEvent.findMany({
      where: { userId, archivedAt: null, date: { gte: trendStart, lt: end } },
      select: { date: true, type: true, signedAmount: true }
    })
  ]);

  const paymentTotals = new Map<string, number>();
  const categoryTotals = new Map<string, number>();
  const expenseDays = new Set<string>();
  for (const event of events) {
    if (event.type === 'income' || event.type === 'redemption') continue;
    const amount = -Number(event.signedAmount);
    const method = event.paymentMethod?.name || 'Não informada';
    paymentTotals.set(method, (paymentTotals.get(method) || 0) + amount);
    const category = event.category?.group || event.category?.name || 'Sem categoria';
    categoryTotals.set(category, (categoryTotals.get(category) || 0) + amount);
    expenseDays.add(event.date.toISOString().slice(0, 10));
  }

  const trend = new Map<string, { month: string; income: number; expense: number; result: number }>();
  for (let offset = 11; offset >= 0; offset -= 1) {
    const date = new Date(Date.UTC(year, monthNumber - 1 - offset, 1));
    const key = date.toISOString().slice(0, 7);
    trend.set(key, { month: key, income: 0, expense: 0, result: 0 });
  }
  for (const event of trendEvents) {
    const point = trend.get(event.date.toISOString().slice(0, 7));
    if (!point) continue;
    if (event.type === 'income' || event.type === 'redemption') point.income += Number(event.signedAmount);
    else point.expense -= Number(event.signedAmount);
    point.result = point.income - point.expense;
  }

  const categories = [...categoryTotals.entries()]
    .map(([name, amount]) => ({ name, amount }))
    .sort((a, b) => b.amount - a.amount);
  const totalCategoryExpense = categories.reduce((sum, item) => sum + item.amount, 0);

  return {
    month,
    summary: current,
    previous: {
      month: previousMonth,
      income: previous.income,
      expense: previous.expense,
      result: previous.projectedResult
    },
    delta: {
      income: current.income - previous.income,
      expense: current.expense - previous.expense,
      result: current.projectedResult - previous.projectedResult
    },
    dailyAverageExpense: expenseDays.size ? current.expense / expenseDays.size : 0,
    concentrationTop3: totalCategoryExpense > 0 ? categories.slice(0, 3).reduce((sum, item) => sum + item.amount, 0) / totalCategoryExpense * 100 : 0,
    categories: categories.slice(0, 10),
    monthlyTrend: [...trend.values()],
    paymentMethods: [...paymentTotals.entries()]
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 6)
  };
}
